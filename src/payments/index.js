const config = require('../config');

/**
 * Provider selection. The rest of the app talks to this interface only, so
 * switching from the built-in sandbox gateway to real Stripe is one env var.
 */
const provider = config.provider === 'stripe' ? require('./stripe') : require('./sandbox');

module.exports = provider;
