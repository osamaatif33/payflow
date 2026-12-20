const Stripe = require('stripe');
const config = require('../config');

/**
 * Stripe Checkout provider.
 *
 * Used when STRIPE_SECRET_KEY is set. Everything below is the real API: a
 * Checkout Session, an idempotency key per order, a refund against the payment
 * intent, and signature verification with the endpoint's signing secret.
 */

function sdkOptions() {
  const opts = {};
  if (config.stripe.apiBase) {
    // Only used by the integration test that points the SDK at a local stub.
    const url = new URL(config.stripe.apiBase);
    opts.host = url.hostname;
    opts.port = url.port || (url.protocol === 'https:' ? 443 : 80);
    opts.protocol = url.protocol.replace(':', '');
  }
  return opts;
}

let client;
function stripe() {
  if (!client) client = new Stripe(config.stripe.secretKey, sdkOptions());
  return client;
}

async function createCheckoutSession({ order, baseUrl }) {
  const session = await stripe().checkout.sessions.create(
    {
      mode: 'payment',
      line_items: order.items.map((item) => ({
        quantity: item.quantity,
        price_data: {
          currency: order.currency,
          unit_amount: item.priceCents,
          product_data: { name: item.name },
        },
      })),
      customer_email: order.customer.email,
      client_reference_id: order.orderNumber,
      metadata: { orderNumber: order.orderNumber, orderId: String(order._id) },
      payment_intent_data: {
        metadata: { orderNumber: order.orderNumber, orderId: String(order._id) },
      },
      success_url: `${baseUrl}/success?order=${encodeURIComponent(order.orderNumber)}&session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${baseUrl}/cancel?order=${encodeURIComponent(order.orderNumber)}`,
      expires_at: Math.floor(Date.now() / 1000) + 30 * 60,
    },
    // One session per order: a double click cannot create two charges.
    { idempotencyKey: `checkout-${order.orderNumber}` }
  );

  return {
    id: session.id,
    url: session.url,
    paymentIntentId: typeof session.payment_intent === 'string' ? session.payment_intent : session.payment_intent?.id,
  };
}

async function retrieveSession(sessionId) {
  const session = await stripe().checkout.sessions.retrieve(sessionId);
  return {
    id: session.id,
    status: session.status,
    payment_status: session.payment_status,
    payment_intent: typeof session.payment_intent === 'string' ? session.payment_intent : session.payment_intent?.id,
    amount_total: session.amount_total,
    currency: session.currency,
    customer_email: session.customer_details?.email,
  };
}

async function refund({ order, amountCents }) {
  if (!order.providerPaymentIntentId) {
    const error = new Error('Order has no payment intent to refund.');
    error.status = 409;
    throw error;
  }
  const result = await stripe().refunds.create(
    {
      payment_intent: order.providerPaymentIntentId,
      amount: amountCents,
      reason: 'requested_by_customer',
      metadata: { orderNumber: order.orderNumber },
    },
    { idempotencyKey: `refund-${order.orderNumber}-${amountCents}` }
  );
  return { id: result.id, amountCents: result.amount, status: result.status };
}

function verifyWebhook(rawBody, headers) {
  const signature = headers['stripe-signature'];
  if (!config.stripe.webhookSecret) return { valid: false, reason: 'STRIPE_WEBHOOK_SECRET is not set' };
  try {
    stripe().webhooks.constructEvent(rawBody, signature, config.stripe.webhookSecret);
    return { valid: true };
  } catch (err) {
    return { valid: false, reason: err.message };
  }
}

module.exports = {
  name: 'stripe',
  createCheckoutSession,
  retrieveSession,
  refund,
  verifyWebhook,
};
