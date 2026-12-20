const mongoose = require('mongoose');

/**
 * A checkout session created by the built-in sandbox gateway. It mirrors the
 * fields of a Stripe Checkout Session that the app actually uses, so the same
 * order code works against either provider.
 */
const SandboxSessionSchema = new mongoose.Schema(
  {
    sessionId: { type: String, required: true, unique: true, index: true },
    orderId: { type: mongoose.Schema.Types.ObjectId, ref: 'Order', required: true },
    orderNumber: String,
    amountCents: { type: Number, required: true },
    currency: { type: String, default: 'usd' },
    status: { type: String, enum: ['open', 'paid', 'failed', 'expired'], default: 'open' },
    paymentIntentId: String,
    card: { brand: String, last4: String },
    failureReason: String,
    paidAt: Date,
    expiresAt: Date,
  },
  { timestamps: true }
);

module.exports = mongoose.model('SandboxSession', SandboxSessionSchema);
