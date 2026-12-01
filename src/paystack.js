'use strict';
const crypto = require('node:crypto');
const config = require('./config');

const BASE = 'https://api.paystack.co';

async function call(method, path, body) {
  if (!config.paystackSecret) throw new Error('Paystack is not configured (PAYSTACK_SECRET_KEY missing).');
  const res = await fetch(BASE + path, {
    method,
    headers: { Authorization: `Bearer ${config.paystackSecret}`, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(20_000),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok || json.status === false) throw new Error(json.message || `Paystack error ${res.status}`);
  return json.data;
}

module.exports = {
  createPlan: ({ name, amount, interval = 'monthly', currency = config.currency }) =>
    call('POST', '/plan', { name, amount, interval, currency }),
  initialize: ({ email, amount, plan, callback_url, metadata, reference }) =>
    call('POST', '/transaction/initialize', { email, amount, plan, callback_url, metadata, reference, currency: config.currency }),
  verify: (reference) => call('GET', `/transaction/verify/${encodeURIComponent(reference)}`),
  listSubscriptions: (customerId) => call('GET', `/subscription?customer=${encodeURIComponent(customerId)}&perPage=50`),
  fetchSubscription: (code) => call('GET', `/subscription/${encodeURIComponent(code)}`),
  manageLink: (code) => call('GET', `/subscription/${encodeURIComponent(code)}/manage/link`),
  disable: (code, token) => call('POST', '/subscription/disable', { code, token }),
  verifySignature(rawBody, signature) {
    if (!config.paystackSecret || !signature || !rawBody) return false;
    const expected = crypto.createHmac('sha512', config.paystackSecret).update(rawBody).digest('hex');
    const a = Buffer.from(expected);
    const b = Buffer.from(String(signature));
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  },
};
