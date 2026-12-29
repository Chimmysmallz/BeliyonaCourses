'use strict';
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const envFile = path.join(root, '.env');
if (fs.existsSync(envFile)) {
  try { process.loadEnvFile(envFile); } catch (e) { console.warn('Could not load .env:', e.message); }
}

const env = process.env;
const isProd = env.NODE_ENV === 'production';
const port = Number(env.PORT || 3000);

const config = {
  root,
  isProd,
  port,
  baseUrl: (env.BASE_URL || `http://localhost:${port}`).replace(/\/+$/, ''),
  dataDir: path.resolve(root, env.DATA_DIR || 'data'),
  adminEmail: (env.ADMIN_EMAIL || '').trim().toLowerCase(),
  adminSetupToken: (env.ADMIN_SETUP_TOKEN || '').trim(),
  paystackSecret: (env.PAYSTACK_SECRET_KEY || '').trim(),
  currency: (env.CURRENCY || 'NGN').toUpperCase(),
  resendKey: (env.RESEND_API_KEY || '').trim(),
  mailFrom: env.MAIL_FROM || 'Beliyona Learn <hello@beliyona.com>',
  maxUploadBytes: Number(env.MAX_UPLOAD_MB || 200) * 1024 * 1024,
  graceMs: Number(env.GRACE_DAYS || 3) * 24 * 60 * 60 * 1000,
  trustProxy: env.TRUST_PROXY !== '0',
};

// Dev billing lets you click through the subscribe flow locally with no Paystack key.
config.devBilling = !config.paystackSecret && !isProd;
config.secureCookies = config.baseUrl.startsWith('https://');

module.exports = config;
