const express = require('express');
const provider = require('../payments');
const orders = require('../services/orders');
const { baseUrl } = require('../lib/url');

const router = express.Router();

/** The sandbox gateway's hosted payment page (stands in for checkout.stripe.com). */
router.get('/sandbox/checkout/:sessionId', async (req, res, next) => {
  try {
    if (provider.name !== 'sandbox') return res.status(404).render('404', { title: 'Not found' });
    const session = await provider.getSession(req.params.sessionId);
    if (!session) return res.status(404).render('404', { title: 'Payment page expired' });
    const order = await orders.findOrder(session.orderNumber);
    if (!order) return res.status(404).render('404', { title: 'Order not found' });
    if (session.status === 'paid') return res.redirect(`/success?order=${order.orderNumber}&session_id=${session.sessionId}`);
    return res.render('sandbox-checkout', {
      title: 'Sandbox checkout',
      session,
      order,
      error: null,
      testCards: provider.testCards,
      hideCart: true,
    });
  } catch (err) {
    return next(err);
  }
});

router.post('/sandbox/pay/:sessionId', async (req, res, next) => {
  try {
    if (provider.name !== 'sandbox') return res.status(404).render('404', { title: 'Not found' });
    const result = await provider.processPayment({
      sessionId: req.params.sessionId,
      card: {
        number: req.body.card_number,
        expiry: req.body.card_expiry,
        cvc: req.body.card_cvc,
        name: req.body.card_name,
      },
      baseUrl: baseUrl(req),
    });

    if (result.notFound) return res.status(404).render('404', { title: 'Payment page expired' });
    if (!result.ok) {
      const session = await provider.getSession(req.params.sessionId);
      const order = session ? await orders.findOrder(session.orderNumber) : null;
      if (!session || !order) return res.status(404).render('404', { title: 'Payment page expired' });
      return res.status(402).render('sandbox-checkout', {
        title: 'Sandbox checkout',
        session,
        order,
        error: result.message,
        testCards: provider.testCards,
        hideCart: true,
      });
    }

    const session = await provider.getSession(req.params.sessionId);
    return res.redirect(`/success?order=${session.orderNumber}&session_id=${session.sessionId}`);
  } catch (err) {
    return next(err);
  }
});

module.exports = router;
