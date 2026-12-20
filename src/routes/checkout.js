const express = require('express');
const provider = require('../payments');
const orders = require('../services/orders');
const WebhookEvent = require('../models/WebhookEvent');
const Order = require('../models/Order');
const { baseUrl } = require('../lib/url');

const router = express.Router();

/**
 * Create the order, then the provider session, then hand the browser the
 * hosted payment URL. The order exists before the session so a crash between
 * the two leaves a pending order we can see, not a charge with no record.
 */
router.post('/api/checkout', async (req, res, next) => {
  try {
    const order = await orders.createOrder({ items: req.body.items, customer: req.body.customer });
    const session = await provider.createCheckoutSession({ order, baseUrl: baseUrl(req) });

    order.providerSessionId = session.id;
    if (session.paymentIntentId) order.providerPaymentIntentId = session.paymentIntentId;
    order.addTimeline('checkout.session.created', `${provider.name} session ${session.id}`, 'api');
    await order.save();

    res.json({ orderNumber: order.orderNumber, checkoutUrl: session.url, provider: provider.name });
  } catch (err) {
    if (err.status === 400) return res.status(400).json({ error: err.message });
    return next(err);
  }
});

/** Wait a moment for the webhook so the page can show it arriving. */
async function waitForWebhook(orderNumber, timeoutMs = 2500) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const count = await WebhookEvent.countDocuments({ orderNumber });
    if (count > 0) return true;
    await new Promise((r) => setTimeout(r, 150));
  }
  return false;
}

router.get('/success', async (req, res, next) => {
  try {
    const orderNumber = String(req.query.order || '');
    const order = await orders.findOrder(orderNumber);
    if (!order) return res.status(404).render('404', { title: 'Order not found' });

    // The webhook is the source of truth, but a customer can land here first.
    // Reconciling from the session closes that window without double-charging:
    // the state machine ignores the second "paid" move.
    if (order.status === 'pending') {
      const sessionId = req.query.session_id || order.providerSessionId;
      if (sessionId) {
        try {
          const session = await provider.retrieveSession(sessionId);
          if (session && (session.payment_status === 'paid' || session.status === 'paid')) {
            await orders.markPaid(order, {
              source: 'reconciliation',
              paymentIntentId: session.payment_intent,
              amountCents: session.amount_total,
              note: 'Reconciled from the checkout session on the success page',
            });
          }
        } catch (err) {
          console.warn('[success] could not reconcile session', err.message);
        }
      }
    }

    const webhookArrived = await waitForWebhook(order.orderNumber);
    const fresh = await orders.findOrder(orderNumber);
    const events = await WebhookEvent.find({ orderNumber }).sort({ receivedAt: -1 }).lean();

    res.render('success', {
      title: `Order ${fresh.orderNumber}`,
      order: fresh,
      events,
      webhookArrived,
      provider: provider.name,
    });
  } catch (err) {
    next(err);
  }
});

router.get('/cancel', async (req, res, next) => {
  try {
    const order = await orders.findOrder(String(req.query.order || ''));
    if (!order) return res.status(404).render('404', { title: 'Order not found' });
    await orders.markCanceled(order, { source: 'api', reason: 'Customer returned to the shop from checkout' });
    res.render('cancel', { title: 'Checkout cancelled', order });
  } catch (err) {
    next(err);
  }
});

router.get('/orders', async (req, res, next) => {
  try {
    const list = await orders.recentOrders(25);
    res.render('orders', { title: 'Orders', orders: list, provider: provider.name });
  } catch (err) {
    next(err);
  }
});

router.get('/orders/:orderNumber', async (req, res, next) => {
  try {
    const order = await orders.findOrder(req.params.orderNumber);
    if (!order) return res.status(404).render('404', { title: 'Order not found' });
    const events = await WebhookEvent.find({ orderNumber: order.orderNumber }).sort({ receivedAt: -1 }).lean();
    res.render('order', { title: `Order ${order.orderNumber}`, order, events, provider: provider.name });
  } catch (err) {
    next(err);
  }
});

router.get('/api/orders/:orderNumber', async (req, res, next) => {
  try {
    const order = await orders.findOrder(req.params.orderNumber);
    if (!order) return res.status(404).json({ error: 'not found' });
    const events = await WebhookEvent.find({ orderNumber: order.orderNumber }).sort({ receivedAt: -1 }).lean();
    res.json({ order, events });
  } catch (err) {
    next(err);
  }
});

router.get('/api/stats', async (req, res, next) => {
  try {
    const [total, byStatus, events] = await Promise.all([
      Order.countDocuments(),
      Order.aggregate([{ $group: { _id: '$status', count: { $sum: 1 } } }]),
      WebhookEvent.countDocuments(),
    ]);
    res.json({ provider: provider.name, total, byStatus, webhookEvents: events });
  } catch (err) {
    next(err);
  }
});

module.exports = router;
