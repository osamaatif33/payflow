require('dotenv').config();

const config = {
  port: Number(process.env.PORT || 4000),
  nodeEnv: process.env.NODE_ENV || 'development',
  mongoUri: process.env.MONGODB_URI || process.env.MONGO_URI || '',
  publicBaseUrl: (process.env.PUBLIC_BASE_URL || '').replace(/\/+$/, ''),
  currency: (process.env.CURRENCY || 'usd').toLowerCase(),
  adminKey: process.env.ADMIN_KEY || 'payflow-admin',
  stripe: {
    secretKey: process.env.STRIPE_SECRET_KEY || '',
    publishableKey: process.env.STRIPE_PUBLISHABLE_KEY || '',
    webhookSecret: process.env.STRIPE_WEBHOOK_SECRET || '',
    apiBase: process.env.STRIPE_API_BASE || '',
  },
  sandbox: {
    webhookSecret: process.env.SANDBOX_WEBHOOK_SECRET || 'whsec_sandbox_local_dev',
  },
};

// The provider is chosen once, from the environment: real Stripe when a secret
// key is present, otherwise the built-in sandbox gateway.
config.provider = config.stripe.secretKey ? 'stripe' : 'sandbox';

module.exports = config;
