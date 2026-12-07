const crypto = require('node:crypto');

const configuredSecret = process.env.JWT_SECRET?.trim();

if (configuredSecret && configuredSecret.length < 32) {
  throw new Error('JWT_SECRET must be at least 32 characters long.');
}

if (process.env.NODE_ENV === 'production' && !configuredSecret) {
  throw new Error('JWT_SECRET must be configured in production.');
}

module.exports = configuredSecret || crypto.randomBytes(64).toString('hex');
