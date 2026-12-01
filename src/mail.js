'use strict';
// Optional transactional email through Resend (https://resend.com). Without a key,
// emails are printed to the server log so you can still test locally.
const config = require('./config');

async function sendMail({ to, subject, text }) {
  if (!config.resendKey) {
    console.log(`\n[mail] (not sent — RESEND_API_KEY not set)\nTo: ${to}\nSubject: ${subject}\n\n${text}\n`);
    return false;
  }
  try {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${config.resendKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: config.mailFrom, to, subject, text }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) console.error('[mail] Resend error', res.status, await res.text());
    return res.ok;
  } catch (e) {
    console.error('[mail] failed', e.message);
    return false;
  }
}

module.exports = { sendMail, enabled: () => !!config.resendKey };
