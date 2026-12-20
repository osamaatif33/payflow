const Product = require('../models/Product');
const Order = require('../models/Order');
const catalog = require('../data/products');
const config = require('../config');

const MAX_QTY_PER_ITEM = 10;
const MAX_ITEMS = 10;

class OrderError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

/** Seed / refresh the demo catalog on boot. */
async function seedCatalog() {
  for (let i = 0; i < catalog.length; i += 1) {
    const p = catalog[i];
    await Product.updateOne(
      { sku: p.sku },
      { $set: { ...p, currency: config.currency, sortOrder: i, active: true } },
      { upsert: true }
    );
  }
  return catalog.length;
}

/**
 * Build an order from a client cart. The client sends SKUs and quantities; the
 * prices come from the database, so a modified request cannot lower the total.
 */
async function createOrder({ items, customer }) {
  if (!Array.isArray(items) || items.length === 0) throw new OrderError('Cart is empty.');
  if (items.length > MAX_ITEMS) throw new OrderError('Too many different items in one order.');

  const clean = items.map((item) => ({
    sku: String(item.sku || '').trim(),
    quantity: Number(item.quantity || 1),
  }));

  for (const item of clean) {
    if (!item.sku) throw new OrderError('Cart item is missing its SKU.');
    if (!Number.isInteger(item.quantity) || item.quantity < 1) throw new OrderError('Quantity must be a whole number of at least 1.');
    if (item.quantity > MAX_QTY_PER_ITEM) throw new OrderError(`Maximum ${MAX_QTY_PER_ITEM} of one item per order.`);
  }

  const products = await Product.find({ sku: { $in: clean.map((i) => i.sku) }, active: true }).lean();
  const bySku = new Map(products.map((p) => [p.sku, p]));

  const orderItems = clean.map((item) => {
    const product = bySku.get(item.sku);
    if (!product) throw new OrderError(`Unknown item: ${item.sku}`);
    return {
      sku: product.sku,
      name: product.name,
      priceCents: product.priceCents,
      quantity: item.quantity,
    };
  });

  const amountCents = orderItems.reduce((sum, i) => sum + i.priceCents * i.quantity, 0);
  if (amountCents < 50) throw new OrderError('Order total is below the 0.50 minimum charge.');

  const email = String(customer?.email || '').trim();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new OrderError('A valid email is required for the receipt.');

  const order = await Order.create({
    orderNumber: Order.nextOrderNumber(),
    items: orderItems,
    amountCents,
    currency: config.currency,
    customer: { name: String(customer?.name || 'Guest').slice(0, 80), email },
    provider: config.provider,
    status: 'pending',
    timeline: [{ type: 'order.created', message: `Order created with ${orderItems.length} item(s)`, source: 'api' }],
  });

  return order;
}

async function findOrder(orderNumber) {
  return Order.findOne({ orderNumber });
}

async function recentOrders(limit = 20) {
  return Order.find().sort({ createdAt: -1 }).limit(limit).lean();
}

/** Re-read before a write: a webhook may have moved the order since we loaded it. */
async function reload(order) {
  if (!order?._id) return order;
  return (await Order.findById(order._id)) || order;
}

/** Mark an order paid, tolerating duplicate and out-of-order events. */
async function markPaid(orderRef, { source = 'webhook', paymentIntentId, amountCents, note } = {}) {
  const order = await reload(orderRef);
  if (paymentIntentId && !order.providerPaymentIntentId) order.providerPaymentIntentId = paymentIntentId;
  if (amountCents && amountCents !== order.amountCents) {
    order.addTimeline(
      'payment.amount_mismatch',
      `Provider reported ${amountCents} but the order total is ${order.amountCents}`,
      source
    );
  }
  const changed = order.transition('paid', { source, message: note || 'Payment confirmed' });
  if (changed && !order.timeline.some((t) => t.type === 'payment.succeeded')) {
    order.addTimeline('payment.succeeded', `Paid ${(order.amountCents / 100).toFixed(2)} ${order.currency.toUpperCase()}`, source);
  }
  await order.save();
  return changed;
}

async function markFailure(orderRef, { source = 'webhook', reason = 'Payment failed' } = {}) {
  const order = await reload(orderRef);
  order.failureReason = reason;
  if (order.status === 'pending') order.transition('failed', { source, message: reason });
  else order.addTimeline('payment.failed_after_status', `${reason} (order already ${order.status})`, source);
  await order.save();
  return order;
}

async function markCanceled(orderRef, { source = 'api', reason = 'Customer left checkout' } = {}) {
  const order = await reload(orderRef);
  if (order.status === 'pending') order.transition('canceled', { source, message: reason });
  await order.save();
  return order;
}

async function markExpired(orderRef, { source = 'webhook', reason = 'Checkout session expired' } = {}) {
  const order = await reload(orderRef);
  if (order.status === 'pending') order.transition('expired', { source, message: reason });
  await order.save();
  return order;
}

/** Apply a refund (full or partial). Repeated refund events do not double count. */
async function applyRefund(orderRef, { source = 'webhook', providerRefundId, amountCents, reason } = {}) {
  const order = await reload(orderRef);
  const amount = Number(amountCents || order.amountCents);
  const already = providerRefundId && order.refunds.some((r) => r.providerRefundId === providerRefundId);
  if (already) {
    order.addTimeline('refund.duplicate', `Refund ${providerRefundId} already recorded`, source);
    await order.save();
    return order;
  }
  order.refunds.push({ providerRefundId, amountCents: amount, reason: reason || 'requested' });
  const refundedTotal = order.refunds.reduce((s, r) => s + r.amountCents, 0);
  order.addTimeline('refund.succeeded', `Refunded ${(amount / 100).toFixed(2)} ${order.currency.toUpperCase()}`, source);
  if (refundedTotal >= order.amountCents && order.status !== 'refunded') {
    order.transition('refunded', { source, message: 'Fully refunded' });
  }
  await order.save();
  return order;
}

module.exports = {
  OrderError,
  seedCatalog,
  createOrder,
  findOrder,
  recentOrders,
  markPaid,
  markFailure,
  markCanceled,
  markExpired,
  applyRefund,
  MAX_QTY_PER_ITEM,
};
