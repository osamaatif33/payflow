const crypto = require('crypto');
const WebhookEvent = require('../models/WebhookEvent');
const orders = require('./orders');

/**
 * Webhook plumbing shared by both providers.
 *
 * Stripe signs with the `Stripe-Signature` header (t=timestamp,v1=hex). The
 * sandbox gateway uses the same scheme so the verification code path is
 * identical in both modes.
 */

function signPayload(payload, secret, timestamp = Math.floor(Date.now() / 1000)) {
  const signed = `${timestamp}.${payload}`;
  const v1 = crypto.createHmac('sha256', secret).update(signed, 'utf8').digest('hex');
  return `t=${timestamp},v1=${v1}`;
}

function timingSafeEqual(a, b) {
  const bufA = Buffer.from(String(a));
  const bufB = Buffer.from(String(b));
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

/** Returns { valid, reason }. Rejects stale timestamps like Stripe does. */
function verifySignature(payload, header, secret, toleranceSeconds = 300) {
  if (!header) return { valid: false, reason: 'missing signature header' };
  const parts = Object.fromEntries(
    String(header)
      .split(',')
      .map((piece) => {
        const idx = piece.indexOf('=');
        return [piece.slice(0, idx).trim(), piece.slice(idx + 1).trim()];
      })
  );
  if (!parts.t || !parts.v1) return { valid: false, reason: 'malformed signature header' };
  const age = Math.abs(Math.floor(Date.now() / 1000) - Number(parts.t));
  if (Number.isFinite(age) && age > toleranceSeconds) return { valid: false, reason: 'timestamp outside tolerance' };
  const expected = crypto.createHmac('sha256', secret).update(`${parts.t}.${payload}`, 'utf8').digest('hex');
  return timingSafeEqual(expected, parts.v1) ? { valid: true } : { valid: false, reason: 'signature mismatch' };
}

/** Map a provider event onto the order state machine. */
async function applyEvent(event) {
  const object = event.data?.object || {};
  const orderNumber =
    object.metadata?.orderNumber || object.client_reference_id || object.orderNumber || undefined;

  const findOrder = async () => {
    if (orderNumber) {
      const byNumber = await orders.findOrder(orderNumber);
      if (byNumber) return byNumber;
    }
    const Order = require('../models/Order');
    if (object.payment_intent) {
      const intentId = typeof object.payment_intent === 'string' ? object.payment_intent : object.payment_intent.id;
      const byIntent = await Order.findOne({ providerPaymentIntentId: intentId });
      if (byIntent) return byIntent;
    }
    if (object.id) return Order.findOne({ providerSessionId: object.id });
    return null;
  };

  switch (event.type) {
    case 'checkout.session.completed': {
      const order = await findOrder();
      if (!order) return { ignored: true, detail: 'no order for session' };
      if (object.payment_status && object.payment_status !== 'paid') {
        return { ignored: true, detail: `session completed with payment_status=${object.payment_status}`, orderNumber: order.orderNumber };
      }
      const changed = await orders.markPaid(order, {
        source: 'webhook',
        paymentIntentId: typeof object.payment_intent === 'string' ? object.payment_intent : object.payment_intent?.id,
        amountCents: object.amount_total,
        note: 'checkout.session.completed',
      });
      return { orderNumber: order.orderNumber, detail: changed ? 'order marked paid' : 'order already paid' };
    }
    case 'checkout.session.expired': {
      const order = await findOrder();
      if (!order) return { ignored: true, detail: 'no order for session' };
      await orders.markExpired(order, { source: 'webhook' });
      return { orderNumber: order.orderNumber, detail: 'order expired' };
    }
    case 'payment_intent.payment_failed': {
      const order = await findOrder();
      if (!order) return { ignored: true, detail: 'no order for payment intent' };
      const reason = object.last_payment_error?.message || 'Payment failed';
      await orders.markFailure(order, { source: 'webhook', reason });
      return { orderNumber: order.orderNumber, detail: `failure recorded: ${reason}` };
    }
    case 'charge.refunded': {
      const order = await findOrder();
      if (!order) return { ignored: true, detail: 'no order for charge' };
      // Stripe puts the refund id on `refund` (or in the refunds list); the
      // sandbox gateway mirrors that. Falling back to the charge id keeps a
      // bare event from being dropped.
      const refundId = object.refund || object.refunds?.data?.[0]?.id || object.id;
      await orders.applyRefund(order, {
        source: 'webhook',
        providerRefundId: refundId,
        amountCents: object.amount_refunded,
        reason: 'provider refund',
      });
      return { orderNumber: order.orderNumber, detail: 'refund recorded' };
    }
    default:
      return { ignored: true, detail: `unhandled event type ${event.type}` };
  }
}

/**
 * Record and process one event. The unique (provider, eventId) index makes a
 * repeat delivery a cheap 200 instead of a second state change.
 */
async function handleEvent(provider, event, { signatureValid = false } = {}) {
  const payloadHash = crypto.createHash('sha256').update(JSON.stringify(event)).digest('hex').slice(0, 16);
  let record;
  try {
    record = await WebhookEvent.create({
      provider,
      eventId: event.id,
      type: event.type,
      signatureValid,
      payloadHash,
      status: 'processed',
    });
  } catch (err) {
    if (err.code === 11000) {
      await WebhookEvent.updateOne({ provider, eventId: event.id }, { $inc: { deliveries: 1 } });
      return { duplicate: true, eventId: event.id };
    }
    throw err;
  }

  try {
    const result = await applyEvent(event);
    record.status = result.ignored ? 'ignored' : 'processed';
    record.detail = result.detail;
    record.orderNumber = result.orderNumber;
    record.processedAt = new Date();
    await record.save();
    return { duplicate: false, ...result };
  } catch (err) {
    // Drop the record so the provider's retry can process the event again.
    await WebhookEvent.deleteOne({ _id: record._id });
    throw err;
  }
}

/**
 * Sandbox gateway: deliver an event to our own webhook endpoint over real HTTP
 * with a real signature, so the demo exercises the same code a Stripe delivery
 * would. Retries with backoff, like a payment provider does.
 */
async function deliverSandboxEvent(event, baseUrl, secret, { attempts = 3 } = {}) {
  const body = JSON.stringify(event);
  const signature = signPayload(body, secret);
  const url = `${baseUrl}/api/webhooks/sandbox`;
  let lastError;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-payflow-signature': signature },
        body,
      });
      if (res.ok) return { delivered: true, attempt, status: res.status };
      lastError = new Error(`webhook responded ${res.status}`);
    } catch (err) {
      lastError = err;
    }
    await new Promise((r) => setTimeout(r, 250 * attempt));
  }
  console.warn('[sandbox] webhook delivery failed', event.id, lastError?.message);
  return { delivered: false, error: lastError?.message };
}

module.exports = { signPayload, verifySignature, handleEvent, deliverSandboxEvent, applyEvent };
