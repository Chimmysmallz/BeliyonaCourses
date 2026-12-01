'use strict';
// Subscription state + access rules. "current_period_end" is the paid-through date;
// a member has access while it (plus a short grace period) is in the future.
const config = require('./config');
const { one, all, run } = require('./db');
const paystack = require('./paystack');

const DAY = 24 * 60 * 60 * 1000;

function activeSubscription(userId) {
  return one(`SELECT * FROM subscriptions WHERE user_id = ? AND status != 'revoked'
              ORDER BY current_period_end DESC LIMIT 1`, userId);
}

function hasAccess(user) {
  if (!user) return false;
  if (user.role === 'admin') return true;
  const s = activeSubscription(user.id);
  return !!s && s.current_period_end + config.graceMs > Date.now();
}

// Returns true when this reference is new (so duplicate webhooks/callbacks are ignored).
function recordPayment(userId, tx) {
  const seen = one('SELECT id FROM payments WHERE reference = ?', tx.reference);
  run(`INSERT INTO payments(user_id, reference, amount, currency, status, channel, paid_at)
       VALUES(?,?,?,?,?,?,?) ON CONFLICT(reference) DO UPDATE SET status = excluded.status`,
  userId, tx.reference, Number(tx.amount || 0), tx.currency || config.currency, tx.status || 'success',
  tx.channel || null, Date.parse(tx.paid_at || tx.paidAt || '') || Date.now());
  return !seen;
}

function planCodeOf(tx) {
  if (!tx) return null;
  if (typeof tx.plan === 'string' && tx.plan) return tx.plan;
  return tx.plan?.plan_code || tx.plan_object?.plan_code || null;
}

function findUserForTx(tx) {
  const id = Number(tx?.metadata?.user_id || 0);
  if (id) { const u = one('SELECT * FROM users WHERE id = ?', id); if (u) return u; }
  const email = tx?.customer?.email;
  return email ? one('SELECT * FROM users WHERE email = ?', email) : null;
}

function rememberCustomer(user, customer) {
  if (!customer) return;
  run('UPDATE users SET paystack_customer_code = COALESCE(?, paystack_customer_code), paystack_customer_id = COALESCE(?, paystack_customer_id) WHERE id = ?',
    customer.customer_code || null, customer.id || null, user.id);
}

// A successful (first or renewal) charge on the plan: give access for a month
// straight away, then reconcile with Paystack's subscription record.
function grantFromCharge(user, tx) {
  const now = Date.now();
  const paidAt = Date.parse(tx.paid_at || tx.paidAt || '') || now;
  const provisionalEnd = paidAt + 31 * DAY;
  // Renewals extend the current subscription; a payment after cancelling starts a fresh one.
  const existing = one(`SELECT * FROM subscriptions WHERE user_id = ? AND source = 'paystack' ORDER BY id DESC LIMIT 1`, user.id);
  if (existing && ['active', 'attention'].includes(existing.status)) {
    run(`UPDATE subscriptions SET status = 'active', plan_code = COALESCE(?, plan_code),
         current_period_end = MAX(current_period_end, ?), updated_at = ? WHERE id = ?`,
    planCodeOf(tx), provisionalEnd, now, existing.id);
  } else {
    run(`INSERT INTO subscriptions(user_id, source, status, plan_code, current_period_end, created_at, updated_at)
         VALUES(?, 'paystack', 'active', ?, ?, ?, ?)`, user.id, planCodeOf(tx), provisionalEnd, now, now);
  }
}

// Upsert from a Paystack subscription object (webhook or API).
function applySubscription(user, sub) {
  if (!sub?.subscription_code) return;
  const now = Date.now();
  const next = Date.parse(sub.next_payment_date || '') || 0;
  const status = sub.status || 'active';
  const byCode = one('SELECT * FROM subscriptions WHERE subscription_code = ?', sub.subscription_code);
  const target = byCode || one(`SELECT * FROM subscriptions WHERE user_id = ? AND source = 'paystack' AND subscription_code IS NULL ORDER BY id DESC LIMIT 1`, user.id);
  if (target) {
    run(`UPDATE subscriptions SET subscription_code = ?, email_token = COALESCE(?, email_token), status = ?,
         plan_code = COALESCE(?, plan_code), current_period_end = MAX(current_period_end, ?), updated_at = ? WHERE id = ?`,
    sub.subscription_code, sub.email_token || null, status, sub.plan?.plan_code || null, next, now, target.id);
  } else {
    // A subscription we have not seen a charge for yet; only trust a future renewal date.
    run(`INSERT INTO subscriptions(user_id, source, status, plan_code, subscription_code, email_token, current_period_end, created_at, updated_at)
         VALUES(?, 'paystack', ?, ?, ?, ?, ?, ?, ?)`,
    user.id, status, sub.plan?.plan_code || null, sub.subscription_code, sub.email_token || null, next || now, now, now);
  }
}

async function syncFromPaystack(user, { force = false } = {}) {
  if (!config.paystackSecret || !user.paystack_customer_id) return;
  if (!force && Date.now() - (user.last_sync_at || 0) < 60 * 60 * 1000) return;
  run('UPDATE users SET last_sync_at = ? WHERE id = ?', Date.now(), user.id);
  try {
    const subs = await paystack.listSubscriptions(user.paystack_customer_id);
    for (const s of subs || []) applySubscription(user, s);
  } catch (e) { console.error('[billing] sync failed for user', user.id, e.message); }
}

// Called on page loads for logged-in members whose access looks expired,
// in case a renewal webhook was missed.
async function refreshIfStale(user) {
  if (!user || user.role === 'admin' || hasAccess(user)) return;
  const s = activeSubscription(user.id);
  if (s && s.source === 'paystack' && ['active', 'attention'].includes(s.status)) await syncFromPaystack(user);
}

async function handleWebhook(event, data) {
  run('INSERT INTO webhook_events(event, payload, received_at) VALUES(?,?,?)', event, JSON.stringify(data).slice(0, 20000), Date.now());
  const user = findUserForTx(data);
  if (!user) { console.warn('[webhook] no matching user for', event, data?.customer?.email); return; }
  rememberCustomer(user, data.customer);
  switch (event) {
    case 'charge.success':
      if (recordPayment(user.id, data) && planCodeOf(data)) grantFromCharge(user, data);
      await syncFromPaystack({ ...user, paystack_customer_id: data.customer?.id || user.paystack_customer_id }, { force: true });
      break;
    case 'subscription.create':
    case 'subscription.not_renew':
    case 'subscription.disable':
    case 'subscription.expiring_cards':
      applySubscription(user, {
        ...data,
        status: event === 'subscription.not_renew' ? 'non-renewing' : event === 'subscription.disable' ? (data.status || 'cancelled') : data.status,
      });
      break;
    case 'invoice.create':
    case 'invoice.update':
      if (data.subscription) applySubscription(user, data.subscription);
      break;
    case 'invoice.payment_failed':
      if (data.subscription?.subscription_code) {
        run(`UPDATE subscriptions SET status = 'attention', updated_at = ? WHERE subscription_code = ?`, Date.now(), data.subscription.subscription_code);
      }
      break;
    default:
      break;
  }
}

function grantManual(userId, days, note) {
  const now = Date.now();
  run(`INSERT INTO subscriptions(user_id, source, status, current_period_end, note, created_at, updated_at)
       VALUES(?, 'manual', 'active', ?, ?, ?, ?)`, userId, now + days * DAY, note || 'Granted by admin', now, now);
}
function revokeAll(userId) {
  run(`UPDATE subscriptions SET status = 'revoked', current_period_end = ?, updated_at = ? WHERE user_id = ?`, Date.now() - config.graceMs - 1, Date.now(), userId);
}

module.exports = {
  hasAccess, activeSubscription, recordPayment, grantFromCharge, applySubscription, rememberCustomer,
  syncFromPaystack, refreshIfStale, handleWebhook, grantManual, revokeAll, planCodeOf, findUserForTx, DAY,
  paymentsFor: (userId) => all('SELECT * FROM payments WHERE user_id = ? ORDER BY paid_at DESC LIMIT 24', userId),
};
