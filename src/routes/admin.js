const express = require('express');
const config = require('../config');
const provider = require('../payments');
const orders = require('../services/orders');
const Order = require('../models/Order');
const WebhookEvent = require('../models/WebhookEvent');
const { baseUrl } = require('../lib/url');

const router = express.Router();

function authorized(req) {
  const key = req.query.key || req.body?.key || req.cookies?.pf_admin;
  return key && key === config.adminKey;
}

router.get('/admin', async (req, res, next) => {
  try {
    if (!authorized(req)) {
      return res.status(401).render('admin-login', { title: 'Admin', error: req.query.key ? 'Wrong key.' : null });
    }
    res.cookie('pf_admin', config.adminKey, { httpOnly: true, sameSite: 'lax', maxAge: 8 * 60 * 60 * 1000 });
    const [list, events, counts] = await Promise.all([
      Order.find().sort({ createdAt: -1 }).limit(40).lean(),
      WebhookEvent.find().sort({ receivedAt: -1 }).limit(40).lean(),
      Order.aggregate([{ $group: { _id: '$status', count: { $sum: 1 } } }]),
    ]);
    return res.render('admin', {
      title: 'Admin',
      orders: list,
      events,
      counts,
      provider: provider.name,
      adminKey: config.adminKey,
    });
  } catch (err) {
    return next(err);
  }
});

router.post('/admin/orders/:orderNumber/refund', async (req, res, next) => {
  try {
    if (!authorized(req)) return res.status(401).send('unauthorized');
    const order = await orders.findOrder(req.params.orderNumber);
    if (!order) return res.status(404).send('order not found');
    if (!['paid', 'refunded'].includes(order.status)) {
      return res.status(409).send(`cannot refund an order in status ${order.status}`);
    }

    const amount = order.amountCents - order.refunds.reduce((s, r) => s + r.amountCents, 0);
    if (amount <= 0) return res.redirect('/admin');

    try {
      const refund = await provider.refund({ order, amountCents: amount, baseUrl: baseUrl(req) });
      await orders.applyRefund(order, {
        source: 'admin',
        providerRefundId: refund.id,
        amountCents: amount,
        reason: 'Refunded from the admin dashboard',
      });
    } catch (err) {
      order.addTimeline('refund.failed', err.message, 'admin');
      await order.save();
    }
    return res.redirect('/admin');
  } catch (err) {
    return next(err);
  }
});

module.exports = router;
