const mongoose = require('mongoose');

const ProductSchema = new mongoose.Schema(
  {
    sku: { type: String, required: true, unique: true, index: true },
    name: String,
    tagline: String,
    description: String,
    priceCents: Number,
    currency: { type: String, default: 'usd' },
    emoji: String,
    icon: String,
    badge: String,
    active: { type: Boolean, default: true },
    sortOrder: { type: Number, default: 0 },
  },
  { timestamps: true }
);

module.exports = mongoose.model('Product', ProductSchema);
