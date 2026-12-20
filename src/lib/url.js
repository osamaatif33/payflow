const config = require('../config');

/** Absolute base URL for redirects and webhook self-delivery. */
function baseUrl(req) {
  if (config.publicBaseUrl) return config.publicBaseUrl;
  const host = req.get('host');
  const proto = req.protocol || 'http';
  return `${proto}://${host}`;
}

module.exports = { baseUrl };
