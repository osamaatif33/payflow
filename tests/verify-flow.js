#!/usr/bin/env node
/**
 * End-to-end check of the whole payment lifecycle against a running instance.
 *
 *   npm start            # in one terminal
 *   npm run verify       # in another
 *
 * It drives the public HTTP surface only: create an order, pay on the sandbox
 * payment page, read the order back, replay a webhook (duplicate), send a bad
 * signature, decline a card and retry, then refund. Exits non-zero on the first
 * failed assertion so it can run in CI.
 */
const BASE = process.env.BASE_URL || 'http://localhost:4000';
const ADMIN_KEY = process.env.ADMIN_KEY || 'payflow-admin';
const WEBHOOK_SECRET = process.env.SANDBOX_WEBHOOK_SECRET || 'whsec_sandbox_local_dev';

const crypto = require('crypto');
let failures = 0;

function check(label, condition, detail) {
  const ok = Boolean(condition);
  console.log(`${ok ? '  PASS' : '  FAIL'}  ${label}${detail ? ` - ${detail}` : ''}`);
  if (!ok) failures += 1;
  return ok;
}

function sign(payload, secret = WEBHOOK_SECRET) {
  const t = Math.floor(Date.now() / 1000);
  const v1 = crypto.createHmac('sha256', secret).update(`${t}.${payload}`).digest('hex');
  return `t=${t},v1=${v1}`;
}

async function get(path) {
  const res = await fetch(`${BASE}${path}`, { redirect: 'follow' });
  return { status: res.status, text: await res.text(), url: res.url };
}

async function postJson(path, body) {
  const res = await fetch(`${BASE}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch (e) {
    json = null;
  }
  return { status: res.status, json, text };
}

async function postForm(path, fields) {
  const res = await fetch(`${BASE}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(fields).toString(),
    redirect: 'manual',
  });
  return { status: res.status, location: res.headers.get('location'), text: await res.text() };
}

async function orderState(orderNumber) {
  const res = await get(`/api/orders/${orderNumber}`);
  return JSON.parse(res.text);
}

async function main() {
  console.log(`PayFlow verification against ${BASE}\n`);

  const health = await get('/healthz');
  check('health endpoint responds', health.status === 200, health.text.trim());
  const provider = JSON.parse(health.text).provider;

  console.log('\n1. Cart integrity');
  const tampered = await postJson('/api/checkout', {
    items: [{ sku: 'pf-checkout-kit', quantity: 1, priceCents: 1 }],
    customer: { name: 'Tamper Test', email: 'tamper@example.com' },
  });
  check('checkout accepted with a tampered price field', tampered.status === 200);
  const tamperedOrder = await orderState(tampered.json.orderNumber);
  check(
    'server ignored the client price and used the catalog price',
    tamperedOrder.order.amountCents === 2900,
    `amount=${tamperedOrder.order.amountCents}`
  );
  const emptyCart = await postJson('/api/checkout', { items: [], customer: { email: 'x@example.com' } });
  check('empty cart rejected with 400', emptyCart.status === 400);

  console.log('\n2. Successful payment');
  const created = await postJson('/api/checkout', {
    items: [
      { sku: 'pf-checkout-kit', quantity: 1 },
      { sku: 'pf-starter', quantity: 2 },
    ],
    customer: { name: 'Osama Test', email: 'test@example.com' },
  });
  check('checkout returns a payment URL', created.status === 200 && Boolean(created.json.checkoutUrl), created.json?.checkoutUrl);
  const orderNumber = created.json.orderNumber;
  check('order starts as pending', (await orderState(orderNumber)).order.status === 'pending');

  const sessionId = created.json.checkoutUrl.split('/').pop();
  const paid = await postForm(`/sandbox/pay/${sessionId}`, {
    card_number: '4242424242424242',
    card_expiry: '12/34',
    card_cvc: '123',
    card_name: 'Osama Test',
  });
  check('payment redirects to the success page', paid.status === 302 && String(paid.location).includes('/success'), paid.location);

  const successPage = await get(`/success?order=${orderNumber}&session_id=${sessionId}`);
  check('success page renders', successPage.status === 200 && successPage.text.includes('Payment confirmed'));

  const afterPay = await orderState(orderNumber);
  check('order is paid', afterPay.order.status === 'paid');
  check('payment intent recorded', Boolean(afterPay.order.providerPaymentIntentId), afterPay.order.providerPaymentIntentId);
  const completed = afterPay.events.find((e) => e.type === 'checkout.session.completed');
  check('webhook recorded', Boolean(completed), completed ? `${completed.eventId} (${completed.deliveries} delivery)` : 'missing');
  check('webhook signature verified', completed?.signatureValid === true);

  console.log('\n3. Duplicate and forged webhooks');
  const event = {
    id: `evt_test_duplicate_${Date.now()}`,
    type: 'checkout.session.completed',
    data: {
      object: {
        id: sessionId,
        payment_status: 'paid',
        payment_intent: afterPay.order.providerPaymentIntentId,
        amount_total: afterPay.order.amountCents,
        metadata: { orderNumber },
      },
    },
  };
  const payload = JSON.stringify(event);
  const first = await fetch(`${BASE}/api/webhooks/sandbox`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-payflow-signature': sign(payload) },
    body: payload,
  });
  const firstBody = await first.json();
  check('signed duplicate delivery accepted with 200', first.status === 200, JSON.stringify(firstBody));
  const second = await fetch(`${BASE}/api/webhooks/sandbox`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-payflow-signature': sign(payload) },
    body: payload,
  });
  const secondBody = await second.json();
  check('replayed event is answered as a duplicate', second.status === 200 && secondBody.duplicate === true, JSON.stringify(secondBody));
  const afterDuplicate = await orderState(orderNumber);
  check('order still paid exactly once', afterDuplicate.order.status === 'paid' && afterDuplicate.order.timeline.filter((t) => t.type === 'payment.succeeded').length === 1);

  const forged = await fetch(`${BASE}/api/webhooks/sandbox`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-payflow-signature': 't=1,v1=deadbeef' },
    body: payload,
  });
  check('forged signature rejected with 400', forged.status === 400);

  console.log('\n4. Declined card, then retry');
  const declinedOrder = await postJson('/api/checkout', {
    items: [{ sku: 'pf-audit', quantity: 1 }],
    customer: { name: 'Decline Test', email: 'decline@example.com' },
  });
  const declineSession = declinedOrder.json.checkoutUrl.split('/').pop();
  const declined = await postForm(`/sandbox/pay/${declineSession}`, {
    card_number: '4000000000000002',
    card_expiry: '12/34',
    card_cvc: '123',
    card_name: 'Decline Test',
  });
  check('declined card returns the payment page with 402', declined.status === 402 && declined.text.includes('declined'));
  const afterDecline = await orderState(declinedOrder.json.orderNumber);
  check('order recorded the failure', afterDecline.order.status === 'failed', afterDecline.order.failureReason);
  check('failure webhook recorded', afterDecline.events.some((e) => e.type === 'payment_intent.payment_failed'));

  const retried = await postForm(`/sandbox/pay/${declineSession}`, {
    card_number: '4242424242424242',
    card_expiry: '12/34',
    card_cvc: '123',
    card_name: 'Decline Test',
  });
  check('retry with a good card succeeds', retried.status === 302);
  const afterRetry = await orderState(declinedOrder.json.orderNumber);
  check('failed order can still be paid', afterRetry.order.status === 'paid');

  console.log('\n5. Refund');
  const refund = await postForm(`/admin/orders/${orderNumber}/refund`, { key: ADMIN_KEY });
  check('refund request accepted', refund.status === 302);
  const afterRefund = await orderState(orderNumber);
  check('order is refunded', afterRefund.order.status === 'refunded', afterRefund.order.status);
  check('refund recorded once', afterRefund.order.refunds.length === 1);
  check('refund webhook recorded', afterRefund.events.some((e) => e.type === 'charge.refunded'));

  const unauthorized = await postForm(`/admin/orders/${declinedOrder.json.orderNumber}/refund`, { key: 'wrong-key' });
  check('refund refused without the admin key', unauthorized.status === 401);

  console.log(`\nProvider under test: ${provider}`);
  if (failures === 0) {
    console.log('\nAll checks passed.');
    process.exit(0);
  }
  console.error(`\n${failures} check(s) failed.`);
  process.exit(1);
}

main().catch((err) => {
  console.error('verification crashed:', err);
  process.exit(1);
});
