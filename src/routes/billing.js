'use strict';
const config = require('../config');
const { one, run } = require('../db');
const paystack = require('../paystack');
const billing = require('../billing');
const { token } = require('../security');
const { html, money, csrfField } = require('../views');

module.exports = (r) => {
  r.post('/billing/subscribe', async (ctx) => {
    const user = ctx.requireUser();
    const s = ctx.settings;
    const current = billing.activeSubscription(user.id);
    if (user.role !== 'admin' && billing.hasAccess(user) && current?.status === 'active' && current.source === 'paystack') {
      ctx.redirect('/account', ['ok', 'You already have an active subscription.']);
    }
    if (!Number(s.price_kobo) || !s.plan_code) ctx.redirect('/pricing', ['error', 'Subscriptions aren’t open yet — please check back shortly.']);
    if (config.devBilling) ctx.redirect('/billing/dev-checkout');
    if (!config.paystackSecret) ctx.redirect('/pricing', ['error', 'Payments are temporarily unavailable. Please try again later.']);

    let data;
    try {
      data = await paystack.initialize({
        email: user.email,
        amount: Number(s.price_kobo),
        plan: s.plan_code,
        reference: `BL-${user.id}-${Date.now().toString(36)}-${token(4)}`,
        callback_url: `${config.baseUrl}/billing/callback`,
        metadata: { user_id: user.id, cancel_action: `${config.baseUrl}/pricing` },
      });
    } catch (e) {
      console.error('[billing] initialize failed', e.message);
      ctx.redirect('/pricing', ['error', 'We couldn’t start checkout. Please try again in a moment.']);
    }
    ctx.redirect(data.authorization_url);
  });

  r.get('/billing/callback', async (ctx) => {
    const ref = String(ctx.query.reference || ctx.query.trxref || '');
    if (!ref) ctx.redirect('/pricing');
    let tx;
    try { tx = await paystack.verify(ref); } catch (e) {
      console.error('[billing] verify failed', e.message);
      ctx.redirect(ctx.user ? '/account' : '/login', ['error', 'We couldn’t confirm that payment yet. If you were charged, access will appear within a few minutes.']);
    }
    if (tx.status !== 'success') ctx.redirect('/pricing', ['error', 'Payment was not completed. You have not been charged.']);
    const user = billing.findUserForTx(tx);
    if (user) {
      billing.rememberCustomer(user, tx.customer);
      if (billing.recordPayment(user.id, tx)) billing.grantFromCharge(user, tx);
      await billing.syncFromPaystack(one('SELECT * FROM users WHERE id = ?', user.id), { force: true });
    }
    ctx.redirect(ctx.user ? '/dashboard' : '/login', ['ok', 'Payment confirmed — welcome aboard! Everything is unlocked.']);
  });

  // ---- Local development: simulated checkout when no Paystack key is set ----
  r.get('/billing/dev-checkout', (ctx) => {
    if (!config.devBilling) ctx.redirect('/pricing');
    ctx.requireUser();
    return ctx.page('Test checkout', html`<section class="wrap auth"><div class="auth-card">
      <p class="eyebrow">Development mode</p>
      <h1>Test checkout</h1>
      <p class="muted">No <code>PAYSTACK_SECRET_KEY</code> is set, so this simulates a successful Paystack payment of <b>${money(ctx.settings.price_kobo)}</b>. In production, members go to Paystack instead.</p>
      <form method="post" action="/billing/dev-complete" class="form">${csrfField(ctx)}<button class="btn block">Simulate successful payment</button></form>
      <p class="center"><a href="/pricing">Cancel</a></p></div></section>`);
  });

  r.post('/billing/dev-complete', (ctx) => {
    if (!config.devBilling) ctx.redirect('/pricing');
    const user = ctx.requireUser();
    const tx = { reference: `DEV-${token(8)}`, amount: Number(ctx.settings.price_kobo), currency: config.currency, status: 'success', channel: 'test', paid_at: new Date().toISOString(), plan: ctx.settings.plan_code };
    if (billing.recordPayment(user.id, tx)) billing.grantFromCharge(user, tx);
    ctx.redirect('/dashboard', ['ok', 'Test payment succeeded — everything is unlocked.']);
  });

  r.get('/billing/manage', async (ctx) => {
    const user = ctx.requireUser();
    const sub = one(`SELECT * FROM subscriptions WHERE user_id = ? AND subscription_code IS NOT NULL ORDER BY id DESC LIMIT 1`, user.id);
    if (!sub || !config.paystackSecret) ctx.redirect('/account', ['error', 'There’s no card subscription to manage yet.']);
    let link;
    try { link = (await paystack.manageLink(sub.subscription_code)).link; } catch (e) {
      console.error('[billing] manage link failed', e.message);
      ctx.redirect('/account', ['error', 'Couldn’t open the billing page. Please try again.']);
    }
    ctx.redirect(link);
  });

  r.post('/billing/cancel', async (ctx) => {
    const user = ctx.requireUser();
    const sub = one(`SELECT * FROM subscriptions WHERE user_id = ? AND source = 'paystack' AND status IN ('active','attention','non-renewing') ORDER BY id DESC LIMIT 1`, user.id);
    if (!sub) ctx.redirect('/account', ['error', 'No active subscription to cancel.']);
    if (sub.subscription_code && config.paystackSecret) {
      try { await paystack.disable(sub.subscription_code, sub.email_token); } catch (e) {
        console.error('[billing] disable failed', e.message);
        ctx.redirect('/account', ['error', 'We couldn’t cancel right now. Please try again or contact support.']);
      }
    }
    run(`UPDATE subscriptions SET status = 'cancelled', updated_at = ? WHERE id = ?`, Date.now(), sub.id);
    ctx.redirect('/account', ['ok', 'Your subscription is cancelled. You keep access until your paid month ends.']);
  });

  r.post('/paystack/webhook', async (ctx) => {
    const { res } = ctx;
    if (!paystack.verifySignature(ctx.rawBody, ctx.req.headers['x-paystack-signature'])) {
      res.writeHead(401, { 'Content-Type': 'text/plain' }); res.end('bad signature'); return null;
    }
    res.writeHead(200, { 'Content-Type': 'text/plain' }); res.end('ok'); // acknowledge fast
    try {
      const evt = JSON.parse(ctx.rawBody.toString('utf8'));
      await billing.handleWebhook(evt.event, evt.data || {});
    } catch (e) { console.error('[webhook] failed', e); }
    return null;
  }, { noCsrf: true });
};
