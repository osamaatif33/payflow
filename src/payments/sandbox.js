const crypto = require('crypto');
const SandboxSession = require('../models/SandboxSession');
const { signPayload, verifySignature, deliverSandboxEvent } = require('../services/webhooks');
const config = require('../config');

/**
 * Sandbox gateway.
 *
 * It exists because a public demo cannot ship someone else's live Stripe keys,
 * and because a visitor should be able to complete the whole flow without an
 * account. It mirrors the parts of the Stripe Checkout API this app uses:
 * create a session, send the browser to a hosted payment page, then deliver a
 * signed webhook. The card numbers are the Stripe test numbers, so the test
 * page and the real integration teach the same thing.
 */

const TEST_CARDS = {
  '4242424242424242': { outcome: 'success', brand: 'visa' },
  '5555555555554444': { outcome: 'success', brand: 'mastercard' },
  '378282246310005': { outcome: 'success', brand: 'amex' },
  '4000000000000002': { outcome: 'declined', message: 'Your card was declined.', code: 'card_declined' },
  '4000000000009995': { outcome: 'declined', message: 'Your card has insufficient funds.', code: 'insufficient_funds' },
  '4000000000000069': { outcome: 'declined', message: 'Your card has expired.', code: 'expired_card' },
  '4000000000000127': { outcome: 'declined', message: "Your card's security code is incorrect.", code: 'incorrect_cvc' },
  '4242424242424241': { outcome: 'declined', message: 'Your card number is incorrect.', code: 'incorrect_number' },
};

function newId(prefix) {
  return `${prefix}_${crypto.randomBytes(12).toString('hex')}`;
}

function digits(value) {
  return String(value || '').replace(/\D/g, '');
}

function looksLikeTestCard(number) {
  return Boolean(TEST_CARDS[digits(number)]);
}

function describeCard(number) {
  const d = digits(number);
  const entry = TEST_CARDS[d];
  if (!entry) return { outcome: 'declined', message: 'Your card number is incorrect.', code: 'incorrect_number' };
  return { ...entry, last4: d.slice(-4) };
}

async function createCheckoutSession({ order, baseUrl }) {
  const session = await SandboxSession.create({
    sessionId: newId('cs_sandbox'),
    orderId: order._id,
    orderNumber: order.orderNumber,
    amountCents: order.amountCents,
    currency: order.currency,
    status: 'open',
    expiresAt: new Date(Date.now() + 30 * 60 * 1000),
  });
  return {
    id: session.sessionId,
    url: `${baseUrl}/sandbox/checkout/${session.sessionId}`,
    paymentIntentId: null,
  };
}

async function retrieveSession(sessionId) {
  const session = await SandboxSession.findOne({ sessionId });
  if (!session) return null;
  return {
    id: session.sessionId,
    status: session.status === 'paid' ? 'paid' : session.status,
    payment_status: session.status === 'paid' ? 'paid' : 'unpaid',
    payment_intent: session.paymentIntentId,
    amount_total: session.amountCents,
    currency: session.currency,
    orderNumber: session.orderNumber,
    card: session.card,
    failureReason: session.failureReason,
  };
}

async function getSession(sessionId) {
  return SandboxSession.findOne({ sessionId });
}

function buildEvent(type, object) {
  return {
    id: newId('evt_sandbox'),
    object: 'event',
    type,
    created: Math.floor(Date.now() / 1000),
    livemode: false,
    data: { object },
  };
}

/**
 * Process a payment attempt. Returns { ok, session, message }.
 * A decline fires payment_intent.payment_failed and leaves the session open so
 * the customer can try another card - the same shape as Stripe.
 */
async function processPayment({ sessionId, card, baseUrl }) {
  const session = await SandboxSession.findOne({ sessionId });
  if (!session) return { ok: false, notFound: true, message: 'This payment page has expired.' };
  if (session.status === 'paid') return { ok: true, alreadyPaid: true, session, message: 'This order is already paid.' };

  if (session.expiresAt && session.expiresAt.getTime() < Date.now()) {
    session.status = 'expired';
    await session.save();
    await deliverSandboxEvent(
      buildEvent('checkout.session.expired', { id: session.sessionId, object: 'checkout.session', metadata: { orderNumber: session.orderNumber } }),
      baseUrl,
      config.sandbox.webhookSecret
    );
    return { ok: false, message: 'This payment page has expired. Start a new checkout.' };
  }

  const number = digits(card.number);
  const result = describeCard(number);

  if (result.outcome !== 'success') {
    session.failureReason = result.message;
    await session.save();
    await deliverSandboxEvent(
      buildEvent('payment_intent.payment_failed', {
        id: newId('pi_sandbox'),
        object: 'payment_intent',
        amount: session.amountCents,
        metadata: { orderNumber: session.orderNumber },
        last_payment_error: { code: result.code, message: result.message },
      }),
      baseUrl,
      config.sandbox.webhookSecret
    );
    return { ok: false, session, message: result.message, code: result.code };
  }

  const paymentIntentId = newId('pi_sandbox');
  session.status = 'paid';
  session.paymentIntentId = paymentIntentId;
  session.card = { brand: result.brand, last4: result.last4 };
  session.paidAt = new Date();
  session.failureReason = undefined;
  await session.save();

  await deliverSandboxEvent(
    buildEvent('checkout.session.completed', {
      id: session.sessionId,
      object: 'checkout.session',
      payment_status: 'paid',
      payment_intent: paymentIntentId,
      amount_total: session.amountCents,
      currency: session.currency,
      client_reference_id: session.orderNumber,
      metadata: { orderNumber: session.orderNumber },
    }),
    baseUrl,
    config.sandbox.webhookSecret
  );

  return { ok: true, session, message: 'Payment approved' };
}

async function refund({ order, amountCents, baseUrl }) {
  const refundId = newId('re_sandbox');
  await deliverSandboxEvent(
    buildEvent('charge.refunded', {
      id: newId('ch_sandbox'),
      object: 'charge',
      amount_refunded: amountCents,
      metadata: { orderNumber: order.orderNumber },
      refund: refundId,
      refunds: { data: [{ id: refundId, amount: amountCents, status: 'succeeded' }] },
    }),
    baseUrl,
    config.sandbox.webhookSecret
  );
  return { id: refundId, amountCents, status: 'succeeded' };
}

function verifyWebhook(rawBody, headers) {
  const header = headers['x-payflow-signature'];
  return verifySignature(rawBody.toString('utf8'), header, config.sandbox.webhookSecret);
}

module.exports = {
  name: 'sandbox',
  testCards: TEST_CARDS,
  looksLikeTestCard,
  createCheckoutSession,
  retrieveSession,
  getSession,
  processPayment,
  refund,
  verifyWebhook,
  signPayload,
  buildEvent,
};
