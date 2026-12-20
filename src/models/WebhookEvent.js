const mongoose = require('mongoose');

/**
 * One row per webhook delivery we accepted. The unique index on
 * (provider, eventId) is the whole duplicate-delivery defence: the second
 * delivery hits a duplicate key and is answered with 200 without touching the
 * order again.
 */
const WebhookEventSchema = new mongoose.Schema(
  {
    provider: { type: String, required: true },
    eventId: { type: String, required: true },
    type: { type: String, required: true },
    signatureValid: { type: Boolean, default: false },
    payloadHash: String,
    orderNumber: String,
    status: {
      type: String,
      enum: ['processed', 'ignored', 'failed'],
      default: 'processed',
    },
    detail: String,
    receivedAt: { type: Date, default: Date.now },
    processedAt: Date,
    deliveries: { type: Number, default: 1 },
  },
  { timestamps: true }
);

WebhookEventSchema.index({ provider: 1, eventId: 1 }, { unique: true });

module.exports = mongoose.model('WebhookEvent', WebhookEventSchema);
