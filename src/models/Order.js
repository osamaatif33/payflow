const mongoose = require('mongoose');

const ItemSchema = new mongoose.Schema(
  {
    sku: { type: String, required: true },
    name: { type: String, required: true },
    priceCents: { type: Number, required: true },
    quantity: { type: Number, required: true, min: 1 },
  },
  { _id: false }
);

const TimelineSchema = new mongoose.Schema(
  {
    at: { type: Date, default: Date.now },
    type: { type: String, required: true },
    message: String,
    source: { type: String, enum: ['api', 'webhook', 'reconciliation', 'admin', 'system'], default: 'api' },
  },
  { _id: false }
);

const RefundSchema = new mongoose.Schema(
  {
    providerRefundId: String,
    amountCents: Number,
    reason: String,
    at: { type: Date, default: Date.now },
  },
  { _id: false }
);

const OrderSchema = new mongoose.Schema(
  {
    orderNumber: { type: String, required: true, unique: true, index: true },
    items: { type: [ItemSchema], required: true },
    amountCents: { type: Number, required: true },
    currency: { type: String, default: 'usd' },
    customer: {
      name: { type: String, default: 'Guest' },
      email: { type: String, required: true },
    },
    status: {
      type: String,
      enum: ['pending', 'paid', 'failed', 'canceled', 'expired', 'refunded'],
      default: 'pending',
      index: true,
    },
    provider: { type: String, enum: ['stripe', 'sandbox'], required: true },
    providerSessionId: { type: String, index: true },
    providerPaymentIntentId: String,
    failureReason: String,
    refunds: { type: [RefundSchema], default: [] },
    timeline: { type: [TimelineSchema], default: [] },
    paidAt: Date,
  },
  { timestamps: true }
);

// Allowed moves. Anything else is ignored and logged, which is what keeps a
// duplicate or out-of-order webhook from rewinding an order.
const TRANSITIONS = {
  pending: ['paid', 'failed', 'canceled', 'expired', 'refunded'],
  paid: ['refunded'],
  failed: ['paid'],
  canceled: ['paid'],
  expired: ['paid'],
  refunded: [],
};

OrderSchema.methods.addTimeline = function addTimeline(type, message, source = 'api') {
  this.timeline.push({ type, message, source });
};

OrderSchema.methods.canTransition = function canTransition(next) {
  if (this.status === next) return false;
  return (TRANSITIONS[this.status] || []).includes(next);
};

OrderSchema.methods.transition = function transition(next, { message, source = 'webhook' } = {}) {
  if (!this.canTransition(next)) {
    this.addTimeline('status.ignored', `Ignored move ${this.status} -> ${next}${message ? `: ${message}` : ''}`, source);
    return false;
  }
  const previous = this.status;
  this.status = next;
  if (next === 'paid' && !this.paidAt) this.paidAt = new Date();
  this.addTimeline(`status.${next}`, message || `${previous} -> ${next}`, source);
  return true;
};

OrderSchema.statics.nextOrderNumber = function nextOrderNumber() {
  const now = new Date();
  const stamp = now.toISOString().slice(2, 10).replace(/-/g, '');
  const rand = Math.random().toString(36).slice(2, 6).toUpperCase();
  return `PF-${stamp}-${rand}`;
};

module.exports = mongoose.model('Order', OrderSchema);
