const express = require('express');
const stripeProvider = require('../payments/stripe');
const sandboxProvider = require('../payments/sandbox');
const { handleEvent } = require('../services/webhooks');

const router = express.Router();

/**
 * Webhook endpoints.
 *
 * `express.raw` is mounted on these paths in index.js: signature verification
 * needs the exact bytes Stripe signed, so the body must not be parsed first.
 *
 * Response contract: 200 means "recorded, stop retrying". Anything else makes
 * the provider retry, which is what we want for a transient database error.
 */
function webhookHandler(name, verifier) {
  return async (req, res) => {
    const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.from(req.body || '');
    const verification = verifier.verifyWebhook(raw, req.headers);

    if (!verification.valid) {
      console.warn(`[webhook:${name}] rejected: ${verification.reason}`);
      return res.status(400).json({ error: 'invalid signature', reason: verification.reason });
    }

    let event;
    try {
      event = JSON.parse(raw.toString('utf8'));
    } catch (err) {
      return res.status(400).json({ error: 'invalid json' });
    }
    if (!event?.id || !event?.type) return res.status(400).json({ error: 'event id and type are required' });

    try {
      const result = await handleEvent(name, event, { signatureValid: true });
      return res.status(200).json({ received: true, ...result });
    } catch (err) {
      console.error(`[webhook:${name}] processing failed`, err);
      return res.status(500).json({ error: 'processing failed' });
    }
  };
}

router.post('/api/webhooks/stripe', webhookHandler('stripe', stripeProvider));
router.post('/api/webhooks/sandbox', webhookHandler('sandbox', sandboxProvider));

module.exports = router;
