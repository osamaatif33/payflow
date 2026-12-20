const path = require('path');
const express = require('express');
const config = require('./config');
const { connect } = require('./db');
const orders = require('./services/orders');
const provider = require('./payments');

const storeRoutes = require('./routes/store');
const checkoutRoutes = require('./routes/checkout');
const sandboxRoutes = require('./routes/sandbox');
const webhookRoutes = require('./routes/webhooks');
const adminRoutes = require('./routes/admin');

const app = express();

app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, '..', 'views'));
app.set('trust proxy', 1);
app.disable('x-powered-by');

// View helpers and globals available in every template.
app.locals.money = (cents, currency = config.currency) =>
  new Intl.NumberFormat('en-US', { style: 'currency', currency: String(currency).toUpperCase() }).format((Number(cents) || 0) / 100);
app.locals.fmtDate = (value) =>
  new Date(value).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC' }) + ' UTC';
app.locals.currency = config.currency;
app.locals.provider = provider.name;

// Webhooks first: they need the untouched request body for signature checks.
app.use(['/api/webhooks/stripe', '/api/webhooks/sandbox'], express.raw({ type: '*/*' }));

app.use(express.json({ limit: '64kb' }));
app.use(express.urlencoded({ extended: false, limit: '64kb' }));

// Tiny cookie helper so the app needs no session middleware.
app.use((req, res, next) => {
  req.cookies = Object.fromEntries(
    String(req.headers.cookie || '')
      .split(';')
      .map((c) => c.trim().split('='))
      .filter((pair) => pair[0])
      .map(([k, v]) => [k, decodeURIComponent(v || '')])
  );
  res.cookie = (name, value, opts = {}) => {
    const parts = [`${name}=${encodeURIComponent(value)}`, 'Path=/'];
    if (opts.maxAge) parts.push(`Max-Age=${Math.floor(opts.maxAge / 1000)}`);
    if (opts.httpOnly) parts.push('HttpOnly');
    if (opts.sameSite) parts.push(`SameSite=${opts.sameSite}`);
    res.append('Set-Cookie', parts.join('; '));
  };
  next();
});

app.use(express.static(path.join(__dirname, '..', 'public'), { maxAge: '1h' }));

app.use('/', storeRoutes);
app.use('/', checkoutRoutes);
app.use('/', sandboxRoutes);
app.use('/', webhookRoutes);
app.use('/', adminRoutes);

app.use((req, res) => res.status(404).render('404', { title: 'Not found' }));

// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  console.error('[error]', err);
  if (req.path.startsWith('/api/')) return res.status(500).json({ error: 'internal error' });
  return res.status(500).render('error', { title: 'Something went wrong', message: err.message });
});

async function main() {
  await connect();
  await orders.seedCatalog();
  console.log(`[payflow] payment provider: ${provider.name}`);
  const server = app.listen(config.port, () => {
    console.log(`[payflow] listening on http://localhost:${config.port}`);
  });
  server.on('error', (err) => {
    console.error('[payflow] server error', err);
    process.exit(1);
  });
}

if (require.main === module) {
  main().catch((err) => {
    console.error('[payflow] failed to start', err);
    process.exit(1);
  });
}

module.exports = app;
