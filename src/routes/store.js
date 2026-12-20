const express = require('express');
const Product = require('../models/Product');
const Order = require('../models/Order');
const WebhookEvent = require('../models/WebhookEvent');
const provider = require('../payments');
const config = require('../config');

const router = express.Router();

router.get('/', async (req, res, next) => {
  try {
    const [products, orderCount, paidCount, webhookCount] = await Promise.all([
      Product.find({ active: true }).sort({ sortOrder: 1 }).lean(),
      Order.countDocuments(),
      Order.countDocuments({ status: { $in: ['paid', 'refunded'] } }),
      WebhookEvent.countDocuments(),
    ]);
    res.render('index', {
      title: 'PayFlow - payment integration demo',
      products,
      provider: provider.name,
      stats: { orderCount, paidCount, webhookCount },
      stripeConfigured: Boolean(config.stripe.secretKey),
    });
  } catch (err) {
    next(err);
  }
});

router.get('/product/:sku', async (req, res, next) => {
  try {
    const product = await Product.findOne({ sku: req.params.sku, active: true }).lean();
    if (!product) return res.status(404).render('404', { title: 'Not found' });
    return res.render('product', { title: product.name, product, provider: provider.name });
  } catch (err) {
    return next(err);
  }
});

router.get('/test-cards', (req, res) => {
  const cards = provider.name === 'sandbox' ? provider.testCards : null;
  res.render('test-cards', { title: 'Test the checkout', cards, provider: provider.name });
});

router.get('/healthz', (req, res) => {
  res.json({ ok: true, provider: provider.name, uptime: Math.round(process.uptime()) });
});

module.exports = router;
