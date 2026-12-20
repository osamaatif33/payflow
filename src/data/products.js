/**
 * Demo catalog. Prices live on the server only - the client sends SKUs and
 * quantities, never amounts, so a tampered request cannot change what is
 * charged.
 */
module.exports = [
  {
    sku: 'pf-starter',
    name: 'Starter Template',
    tagline: 'A clean Express + MongoDB starter you can fork.',
    description:
      'The project skeleton behind this demo: Express 4, Mongoose models, EJS views, a small provider layer and an order state machine. Comes with the webhook pipeline already wired.',
    priceCents: 900,
    icon: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="7.5" height="7.5" rx="2"/><rect x="13.5" y="3" width="7.5" height="7.5" rx="2"/><rect x="3" y="13.5" width="7.5" height="7.5" rx="2"/><rect x="13.5" y="13.5" width="7.5" height="7.5" rx="2"/></svg>`,
    badge: 'Digital',
  },
  {
    sku: 'pf-checkout-kit',
    name: 'Checkout Kit',
    tagline: 'Drop-in checkout, webhooks and refunds.',
    description:
      'Everything in this repository packaged as a reusable module: provider abstraction, idempotent webhook handling, order timeline and a refund endpoint. The part every freelance payment project needs.',
    priceCents: 2900,
    icon: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="5" width="20" height="14" rx="3"/><path d="M2 10h20"/><path d="M6 15h4"/></svg>`,
    badge: 'Popular',
  },
  {
    sku: 'pf-audit',
    name: 'Payment Flow Audit',
    tagline: 'A written review of one checkout flow.',
    description:
      'A structured review of a live checkout: signature verification, idempotency, retries, failure states and the gaps a real card network would find. Delivered as a short report.',
    priceCents: 4900,
    icon: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="6.5"/><path d="M20 20l-4.2-4.2"/></svg>`,
    badge: 'Service',
  },
  {
    sku: 'pf-support',
    name: 'Integration Support',
    tagline: 'Two hours of pairing on your integration.',
    description:
      'Live session on your own codebase: getting from a test-mode charge to a webhook that survives duplicate deliveries, out-of-order events and refunds.',
    priceCents: 9900,
    icon: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M4 5.5h16v10.5H9.5L4 20z"/><path d="M8 9.5h8"/><path d="M8 12.5h5"/></svg>`,
    badge: 'Service',
  },
];
