#!/usr/bin/env node
/**
 * Proves the Stripe code path actually runs, without a Stripe account.
 *
 * A tiny stub stands in for api.stripe.com: it answers the three endpoints the
 * app calls (create a Checkout Session, retrieve it, create a refund) and
 * records what it was asked. The app is started in Stripe mode against that
 * stub, so the SDK, the request bodies, the idempotency keys and the real
 * signature verification all execute - only the network destination changes.
 *
 *   node tests/stripe-mode.js
 *
 * This is a test harness. Production traffic never points at it.
 */
const http = require('http');
const crypto = require('crypto');
const { spawn } = require('child_process');
const path = require('path');

const STUB_PORT = 4242;
const APP_PORT = 4100;
const APP = `http://127.0.0.1:${APP_PORT}`;
const WEBHOOK_SECRET = 'whsec_local_test';

const seen = { sessions: [], retrieves: 0, refunds: [] };
let sessionCounter = 0;
let failures = 0;

function check(label, condition, detail) {
  const ok = Boolean(condition);
  console.log(`${ok ? '  PASS' : '  FAIL'}  ${label}${detail ? ` - ${detail}` : ''}`);
  if (!ok) failures += 1;
  return ok;
}

function readBody(req) {
  return new Promise((resolve) => {
    let data = '';
    req.on('data', (chunk) => {
      data += chunk;
    });
    req.on('end', () => resolve(data));
  });
}

function startStub() {
  const server = http.createServer(async (req, res) => {
    const body = await readBody(req);
    const form = Object.fromEntries(new URLSearchParams(body));
    res.setHeader('content-type', 'application/json');

    if (req.method === 'POST' && req.url === '/v1/checkout/sessions') {
      sessionCounter += 1;
      const id = `cs_test_stub_${sessionCounter}`;
      seen.sessions.push({ id, form, idempotencyKey: req.headers['idempotency-key'], auth: req.headers.authorization });
      res.end(
        JSON.stringify({
          id,
          object: 'checkout.session',
          mode: form.mode,
          status: 'open',
          payment_status: 'unpaid',
          url: `https://checkout.stripe.test/pay/${id}`,
          amount_total: Number(form['line_items[0][price_data][unit_amount]'] || 0),
          currency: form['line_items[0][price_data][currency]'] || 'usd',
          client_reference_id: form.client_reference_id,
          metadata: { orderNumber: form['metadata[orderNumber]'] },
          payment_intent: null,
          livemode: false,
        })
      );
      return;
    }

    const sessionMatch = req.url.match(/^\/v1\/checkout\/sessions\/(.+)$/);
    if (req.method === 'GET' && sessionMatch) {
      seen.retrieves += 1;
      const id = sessionMatch[1];
      const created = seen.sessions.find((s) => s.id === id);
      res.end(
        JSON.stringify({
          id,
          object: 'checkout.session',
          status: 'complete',
          payment_status: 'paid',
          payment_intent: `pi_test_${id}`,
          amount_total: Number(created?.form['line_items[0][price_data][unit_amount]'] || 0),
          currency: 'usd',
          customer_details: { email: 'stripe-test@example.com' },
          livemode: false,
        })
      );
      return;
    }

    if (req.method === 'POST' && req.url === '/v1/refunds') {
      seen.refunds.push({ form, idempotencyKey: req.headers['idempotency-key'] });
      res.end(
        JSON.stringify({
          id: 're_test_stub_1',
          object: 'refund',
          amount: Number(form.amount || 0),
          currency: 'usd',
          status: 'succeeded',
          payment_intent: form.payment_intent,
        })
      );
      return;
    }

    res.statusCode = 404;
    res.end(JSON.stringify({ error: { message: `stub has no route for ${req.method} ${req.url}` } }));
  });

  return new Promise((resolve) => server.listen(STUB_PORT, '127.0.0.1', () => resolve(server)));
}

function stripeSignature(payload, secret = WEBHOOK_SECRET) {
  const t = Math.floor(Date.now() / 1000);
  const v1 = crypto.createHmac('sha256', secret).update(`${t}.${payload}`).digest('hex');
  return `t=${t},v1=${v1}`;
}

async function waitForHealth(timeoutMs = 60000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    try {
      const res = await fetch(`${APP}/healthz`);
      if (res.ok) return true;
    } catch (e) {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  return false;
}

async function main() {
  const stub = await startStub();
  const app = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'index.js')], {
    env: {
      ...process.env,
      PORT: String(APP_PORT),
      STRIPE_SECRET_KEY: 'sk_test_local_stub',
      STRIPE_PUBLISHABLE_KEY: 'pk_test_local_stub',
      STRIPE_WEBHOOK_SECRET: WEBHOOK_SECRET,
      STRIPE_API_BASE: `http://127.0.0.1:${STUB_PORT}`,
      ADMIN_KEY: 'payflow-admin',
      MONGODB_URI: '',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  app.stdout.on('data', (d) => process.stdout.write(`    [app] ${d}`));
  app.stderr.on('data', (d) => process.stderr.write(`    [app:err] ${d}`));

  try {
    const healthy = await waitForHealth();
    check('app boots in Stripe mode', healthy);
    const health = await (await fetch(`${APP}/healthz`)).json();
    check('provider is stripe', health.provider === 'stripe', JSON.stringify(health));

    console.log('\n1. Checkout Session through the Stripe SDK');
    const res = await fetch(`${APP}/api/checkout`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        items: [{ sku: 'pf-checkout-kit', quantity: 1 }],
        customer: { name: 'Stripe Test', email: 'stripe-test@example.com' },
      }),
    });
    const created = await res.json();
    check('checkout returns the session URL from Stripe', res.ok && created.checkoutUrl?.includes('checkout.stripe.test'), created.checkoutUrl);
    check('SDK sent the secret key', seen.sessions[0]?.auth === 'Bearer sk_test_local_stub');
    check('idempotency key is set per order', seen.sessions[0]?.idempotencyKey === `checkout-${created.orderNumber}`, seen.sessions[0]?.idempotencyKey);
    check('line item amount matches the catalog', seen.sessions[0]?.form['line_items[0][price_data][unit_amount]'] === '2900');
    check('order metadata is attached', seen.sessions[0]?.form['metadata[orderNumber]'] === created.orderNumber);
    check('success_url carries the session placeholder', String(seen.sessions[0]?.form.success_url || '').includes('{CHECKOUT_SESSION_ID}'));

    console.log('\n2. Signed Stripe webhook');
    const orderNumber = created.orderNumber;
    const sessionId = created.checkoutUrl.split('/').pop();
    const event = {
      id: 'evt_stripe_stub_1',
      object: 'event',
      type: 'checkout.session.completed',
      livemode: false,
      data: {
        object: {
          id: sessionId,
          object: 'checkout.session',
          payment_status: 'paid',
          payment_intent: `pi_test_${sessionId}`,
          amount_total: 2900,
          client_reference_id: orderNumber,
          metadata: { orderNumber },
        },
      },
    };
    const payload = JSON.stringify(event);
    const hook = await fetch(`${APP}/api/webhooks/stripe`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'stripe-signature': stripeSignature(payload) },
      body: payload,
    });
    const hookBody = await hook.json();
    check('Stripe signature verified and event accepted', hook.status === 200, JSON.stringify(hookBody));

    const orderAfter = await (await fetch(`${APP}/api/orders/${orderNumber}`)).json();
    check('order is paid from the Stripe event', orderAfter.order.status === 'paid');
    check('payment intent stored', orderAfter.order.providerPaymentIntentId === `pi_test_${sessionId}`, orderAfter.order.providerPaymentIntentId);

    const badHook = await fetch(`${APP}/api/webhooks/stripe`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'stripe-signature': 't=1,v1=00' },
      body: payload,
    });
    check('bad Stripe signature rejected', badHook.status === 400);

    console.log('\n3. Refund through the Stripe SDK');
    const refund = await fetch(`${APP}/admin/orders/${orderNumber}/refund`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: 'key=payflow-admin',
      redirect: 'manual',
    });
    check('refund call accepted', refund.status === 302);
    check('SDK posted to /v1/refunds', seen.refunds.length === 1, JSON.stringify(seen.refunds[0]?.form));
    check('refund used the payment intent', seen.refunds[0]?.form.payment_intent === `pi_test_${sessionId}`);
    check('refund has an idempotency key', seen.refunds[0]?.idempotencyKey?.startsWith('refund-'), seen.refunds[0]?.idempotencyKey);

    const chargeEvent = {
      id: 'evt_stripe_stub_refund',
      object: 'event',
      type: 'charge.refunded',
      data: {
        object: {
          id: `ch_test_${sessionId}`,
          object: 'charge',
          amount_refunded: 2900,
          refund: 're_test_stub_1',
          metadata: { orderNumber },
        },
      },
    };
    const chargePayload = JSON.stringify(chargeEvent);
    const chargeHook = await fetch(`${APP}/api/webhooks/stripe`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'stripe-signature': stripeSignature(chargePayload) },
      body: chargePayload,
    });
    check('charge.refunded accepted', chargeHook.status === 200);

    const finalOrder = await (await fetch(`${APP}/api/orders/${orderNumber}`)).json();
    check('order ends refunded', finalOrder.order.status === 'refunded');
    check('refund recorded once', finalOrder.order.refunds.length === 1, JSON.stringify(finalOrder.order.refunds.map((r) => r.providerRefundId)));

    console.log('\nStripe SDK path exercised: session create, retrieve, refund, signature verification.');
    if (failures === 0) console.log('All Stripe-mode checks passed.');
  } finally {
    app.kill('SIGKILL');
    stub.close();
  }

  process.exit(failures === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error('stripe-mode test crashed:', err);
  process.exit(1);
});
