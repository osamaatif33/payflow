# PayFlow

A small storefront wired to a payment gateway **end to end**: hosted checkout, signature-verified
webhooks, an order state machine that survives duplicate and out-of-order events, refunds, and a
reconciliation path for the case where the browser comes back before the webhook does.

It runs two ways from the same code:

| Mode | When | What happens |
| --- | --- | --- |
| **Stripe** | `STRIPE_SECRET_KEY` is set | Real Checkout Sessions on Stripe, real `Stripe-Signature` verification, real refunds |
| **Sandbox gateway** | no Stripe keys (the default) | A built-in gateway that mirrors the Stripe Checkout API, accepts the Stripe test card numbers and posts its own signed webhooks, so the deployed demo works for any visitor with no account |

**Live demo:** https://payflow-8785.onrender.com (free instance: the first load after idle can take ~40 s)

**Test the checkout:** https://payflow-8785.onrender.com/test-cards - add an item, pay with the test card
`4242 4242 4242 4242`, any future expiry, any CVC, then watch the order and its verified webhook on the
success page.

## Screenshots

| Shop | Hosted payment page |
| --- | --- |
| ![The demo shop](screenshots/home.png) | ![The sandbox payment page](screenshots/checkout.png) |

| Order confirmed, webhook verified | Admin: orders, webhook log, refunds |
| --- | --- |
| ![Success page with the verified webhook](screenshots/success.png) | ![Admin dashboard](screenshots/admin.png) |

---

## What it demonstrates

- **Server-authoritative pricing.** The browser sends SKUs and quantities. The server rebuilds the
  cart from MongoDB, so editing `priceCents` in the request changes nothing.
- **Order first, charge second.** The order is written as `pending` before the gateway session
  exists. A crash between the two leaves a visible order, not an invisible charge.
- **Idempotency where it matters.** One Checkout Session per order (`idempotencyKey: checkout-<order>`),
  one refund per amount (`refund-<order>-<amount>`), and one row per webhook event id.
- **Raw-body signature verification.** The webhook routes mount `express.raw()` before the JSON
  parser, because a signature covers the exact bytes the provider signed.
- **A state machine, not a status field.** Transitions are declared (`pending → paid → refunded`,
  `pending → failed/expired/canceled`, `failed → paid`). Anything else is ignored and logged with
  its source, which is what stops a replayed or late event from rewinding an order.
- **Reconciliation.** The success page re-reads the session from the provider. If the customer
  arrives before the webhook, the order is marked paid from the session; when the webhook lands a
  moment later the second "paid" move is a no-op.
- **Refunds through the same pipe.** Refund → provider call → signed `charge.refunded` event →
  order becomes `refunded`, with the refund id stored so a duplicate event cannot count twice.
- **Failure that can be retried.** A declined card records `payment_intent.payment_failed`, keeps
  the session open and leaves the order in `failed`, which the state machine still allows to become
  `paid` when the customer tries another card.

## Architecture

```
Browser ──POST /api/checkout──────────► Express
   │                                     │ 1. rebuild cart from MongoDB
   │                                     │ 2. create Order (pending)
   │                                     │ 3. provider.createCheckoutSession()
   │◄──── { checkoutUrl } ───────────────┘
   │
   ├──► hosted payment page (Stripe Checkout, or /sandbox/checkout/:id)
   │            │
   │            └── provider ──POST /api/webhooks/{stripe|sandbox}──► verify signature
   │                                                                  │ dedupe by event id
   │                                                                  │ apply to order
   │◄── redirect /success?order=… ────────────────────────────────────┘
                                                    reconcile if still pending
```

```
src/
  index.js              app wiring: raw body for webhooks, locals, error handler
  config.js             env → config, provider selection
  db.js                 MongoDB (Atlas URI, or in-memory for the free demo)
  payments/
    index.js            provider interface used by the rest of the app
    stripe.js           Checkout Sessions, retrieve, refunds, constructEvent
    sandbox.js          hosted page, test cards, signed webhook delivery
  services/
    orders.js           create/validate orders, state machine, refunds
    webhooks.js         sign/verify, dedupe, event → order mapping
  models/               Order, Product, WebhookEvent, SandboxSession
  routes/               store, checkout, sandbox, webhooks, admin
views/                  EJS pages
tests/
  verify-flow.js        full lifecycle over HTTP (25 assertions)
  stripe-mode.js        Stripe SDK path against a local API stub
```

### Data model

```
Order
  orderNumber        PF-YYMMDD-XXXX (unique)
  items[]            { sku, name, priceCents, quantity }   ← snapshot at purchase time
  amountCents        recomputed on the server
  customer           { name, email }
  status             pending | paid | failed | canceled | expired | refunded
  provider           stripe | sandbox
  providerSessionId, providerPaymentIntentId
  refunds[]          { providerRefundId, amountCents, reason, at }
  timeline[]         { at, type, message, source }          ← audit trail of every move
  paidAt

WebhookEvent (unique index on provider + eventId)
  eventId, type, signatureValid, status, detail, deliveries, receivedAt, processedAt
```

## The payment flow, step by step

1. **Cart → checkout.** `POST /api/checkout` with `{ items: [{ sku, quantity }], customer }`.
2. **Validation.** Unknown SKUs, quantities outside 1–10, an empty cart, a total below 0.50 or a
   malformed email are rejected with `400` and a readable message.
3. **Order created** with a snapshot of names and prices and `status: pending`, plus a timeline
   entry `order.created`.
4. **Session created.** Stripe: `checkout.sessions.create` with line items, `client_reference_id`,
   `metadata.orderNumber`, a 30-minute `expires_at` and an idempotency key. Sandbox: a session row
   plus a URL to `/sandbox/checkout/:id`.
5. **Customer pays** on the hosted page. Stripe returns `checkout.session.completed`; the sandbox
   gateway posts the same event to its own endpoint over HTTP with an HMAC signature.
6. **Webhook verified.** The raw body is checked against the signature header with a 5-minute
   timestamp tolerance. A bad signature is a `400` and the event is not recorded.
7. **Webhook deduplicated.** `WebhookEvent` is inserted first; a duplicate key means "already
   handled" and the response is `200 { duplicate: true }` without touching the order.
8. **Order moves.** `checkout.session.completed` → `paid`; `payment_intent.payment_failed` →
   `failed` + reason; `checkout.session.expired` → `expired`; `charge.refunded` → `refunded`.
9. **Success page.** Re-reads the session (reconciliation), then shows the order, its timeline and
   the webhook deliveries with their signature status.

## Error handling and edge cases

| Case | What happens |
| --- | --- |
| Duplicate webhook delivery | Unique `(provider, eventId)` index; the second delivery returns `200` with `duplicate: true` and the `deliveries` counter increments. Verified in `tests/verify-flow.js`. |
| Webhook arrives twice with different ids | The order state machine refuses the second `paid` move and logs `status.ignored` instead of appending a second success. |
| Out-of-order events (refund before paid) | `pending → refunded` is allowed and logged; a later `paid` event cannot rewind it. |
| Forged / replayed signature | Rejected with `400`, not recorded. Timestamps outside 5 minutes fail the same way. |
| Webhook processing throws | The `WebhookEvent` row is deleted before the `500` goes out, so the provider's retry can process the event again instead of being deduped against a failed attempt. |
| Customer returns before the webhook | Success page reconciles from the session; the later webhook is a no-op. |
| Declined card | Order goes `failed` with the provider's message; the session stays open; a retry with another card moves `failed → paid`. |
| Abandoned checkout | `/cancel` marks the order `canceled`. Sessions expire after 30 minutes and `checkout.session.expired` moves a still-pending order to `expired`. |
| Double click on pay | One session per order thanks to the idempotency key. |
| Price tampering | Ignored: the server prices the cart from the database. |
| Refund twice | The refund id is stored on the order; a repeat event is logged as `refund.duplicate` and not counted. |
| Refund on an unpaid order | `409`, and the admin route only offers the button for paid orders. |
| Gateway down during checkout | The order stays `pending` and the API returns `500`; nothing was charged. |

## Run it locally

```bash
git clone https://github.com/osamaatif33/payflow.git
cd payflow
npm install
cp .env.example .env      # optional: everything has a working default
npm start                 # http://localhost:4000
```

Without `MONGODB_URI` the app starts an in-memory MongoDB, so it works with no database account
and the data resets on restart. Set `MONGODB_URI` (a free MongoDB Atlas cluster is enough) to keep
orders.

```bash
npm run verify            # full lifecycle over HTTP, 25 assertions
node tests/stripe-mode.js # the Stripe SDK path, against a local API stub
```

### Switching to real Stripe (test mode)

1. Create a Stripe account in a supported country and stay in **test mode**.
2. Copy the test keys into `.env`:

```bash
STRIPE_SECRET_KEY=sk_test_...
STRIPE_PUBLISHABLE_KEY=pk_test_...
STRIPE_WEBHOOK_SECRET=whsec_...   # from the endpoint you create in step 3
```

3. Add a webhook endpoint pointing at `https://your-domain/api/webhooks/stripe` for
   `checkout.session.completed`, `checkout.session.expired`, `payment_intent.payment_failed` and
   `charge.refunded`. Locally: `stripe listen --forward-to localhost:4000/api/webhooks/stripe`.
4. Restart. The header badge switches to **Stripe test mode** and the app uses
   `checkout.stripe.com`; nothing else in the code changes.

> **Note on availability.** Stripe only opens accounts for businesses in its
> [supported countries](https://stripe.com/global), and Egypt is not one of them. That is why the
> deployed demo runs the sandbox gateway instead of shipping someone else's keys: the Stripe code
> path is complete and tested, and it turns on the moment the project has an account in a supported
> country. For an Egyptian merchant the realistic alternatives are Paymob or Kashier, whose
> checkout APIs map onto the same `payments/` interface.

## Deploy on Render

`render.yaml` describes the whole service:

```yaml
services:
  - type: web
    name: payflow
    runtime: node
    plan: free
    buildCommand: npm install
    startCommand: npm start
    healthCheckPath: /healthz
```

`ADMIN_KEY` and `SANDBOX_WEBHOOK_SECRET` are generated by Render. Add `MONGODB_URI`,
`STRIPE_SECRET_KEY`, `STRIPE_PUBLISHABLE_KEY` and `STRIPE_WEBHOOK_SECRET` as environment variables
when you have them.

Free instances sleep after inactivity and the in-memory database resets on restart; that is fine for
a demo and documented on the 404 page.

## API

| Method | Path | Purpose |
| --- | --- | --- |
| `POST` | `/api/checkout` | Create an order and a payment session |
| `GET` | `/api/orders/:orderNumber` | Order + its webhook events |
| `GET` | `/api/stats` | Counts by status |
| `POST` | `/api/webhooks/stripe` | Stripe deliveries (raw body, signature checked) |
| `POST` | `/api/webhooks/sandbox` | Sandbox gateway deliveries (HMAC checked) |
| `GET` | `/success`, `/cancel` | Return pages, with reconciliation |
| `GET` | `/orders`, `/orders/:orderNumber` | Order history and detail |
| `GET` | `/admin` | Orders, webhook log, refund action |
| `POST` | `/admin/orders/:orderNumber/refund` | Full refund |
| `GET` | `/healthz` | Health check |

## Security notes and limits

- Secrets come from environment variables only; nothing sensitive is committed. `.env` is ignored.
- Webhook signatures are checked against the raw request body with a timestamp tolerance, and a
  failed check never reaches the order code.
- The admin dashboard is protected by a single key (`ADMIN_KEY`) so a visitor cannot refund orders.
  That is a demo control, not authentication: a real deployment needs a login and roles.
- Card data never touches this server in Stripe mode (the hosted page handles it). The sandbox page
  accepts only the published test numbers and stores nothing but brand and last four digits.
- The demo database is in memory on the free instance, so orders disappear on restart by design.

## License

MIT. Built by [Osama Atif](https://github.com/osamaatif33) as a portfolio project.
