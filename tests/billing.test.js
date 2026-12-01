'use strict';
// Spins up the app with a throwaway database and a fake Paystack key, then
// sends signed webhooks the way Paystack would. Run: npm test
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const { spawn, execFileSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const KEY = 'sk_test_unit_only';
const PORT = 3999;
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'bl-test-'));
const env = { ...process.env, DATA_DIR: DATA, PORT: String(PORT), PAYSTACK_SECRET_KEY: KEY, NODE_ENV: 'test', BASE_URL: `http://localhost:${PORT}` };
const root = path.join(__dirname, '..');
let srv;

const q = (sql) => JSON.parse(execFileSync(process.execPath, ['--disable-warning=ExperimentalWarning', '-e',
  `const {all}=require('./src/db');const b=require('./src/billing');const {one}=require('./src/db');
   const out=all(${JSON.stringify(sql)});out.access=b.hasAccess(one('select * from users where id=1'));
   console.log(JSON.stringify({rows:out,access:out.access}))`], { cwd: root, env }).toString());

async function hook(event, data, secret = KEY) {
  const body = JSON.stringify({ event, data });
  const sig = crypto.createHmac('sha512', secret).update(body).digest('hex');
  const r = await fetch(`http://localhost:${PORT}/paystack/webhook`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-paystack-signature': sig }, body });
  await new Promise((res) => setTimeout(res, 150));
  return r.status;
}
const cust = { id: 42, email: 'buyer@example.com', customer_code: 'CUS_t' };
const future = (d) => new Date(Date.now() + d * 864e5).toISOString();

before(async () => {
  execFileSync(process.execPath, ['--disable-warning=ExperimentalWarning', 'scripts/create-admin.js', 'buyer@example.com', 'Buyer', 'password123'], { cwd: root, env });
  execFileSync(process.execPath, ['--disable-warning=ExperimentalWarning', '-e', "require('./src/db').run(\"UPDATE users SET role='member'\")"], { cwd: root, env });
  srv = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'server.js'], { cwd: root, env, stdio: 'ignore' });
  for (let i = 0; i < 50; i++) { try { if ((await fetch(`http://localhost:${PORT}/healthz`)).ok) return; } catch { /* wait */ } await new Promise((r) => setTimeout(r, 100)); }
  throw new Error('server did not start');
});
after(() => { srv?.kill(); fs.rmSync(DATA, { recursive: true, force: true }); });

test('rejects bad signatures', async () => {
  assert.equal(await hook('charge.success', { customer: cust }, 'wrong'), 401);
  assert.equal(q('select * from subscriptions').access, false);
});

test('first charge grants access; subscription.create attaches the code', async () => {
  await hook('charge.success', { reference: 'R1', amount: 450000, currency: 'NGN', status: 'success', paid_at: new Date().toISOString(), customer: cust, plan: { plan_code: 'PLN_a' }, metadata: { user_id: 1 } });
  await hook('subscription.create', { subscription_code: 'SUB_a', email_token: 'tok', status: 'active', next_payment_date: future(30), customer: cust, plan: { plan_code: 'PLN_a' } });
  const { rows, access } = q('select status, subscription_code from subscriptions');
  assert.equal(access, true);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].subscription_code, 'SUB_a');
});

test('duplicate webhook delivery is ignored', async () => {
  await hook('subscription.not_renew', { subscription_code: 'SUB_a', status: 'non-renewing', customer: cust });
  await hook('charge.success', { reference: 'R1', amount: 450000, status: 'success', customer: cust, plan: { plan_code: 'PLN_a' } });
  const { rows } = q('select status from subscriptions');
  assert.equal(rows[0].status, 'non-renewing');
  assert.equal(q('select * from payments').rows.length, 1);
});

test('failed renewal flags the subscription', async () => {
  await hook('invoice.payment_failed', { subscription: { subscription_code: 'SUB_a' }, customer: cust });
  assert.equal(q("select status from subscriptions where subscription_code='SUB_a'").rows[0].status, 'attention');
});

test('resubscribing after cancel creates a fresh subscription', async () => {
  await hook('subscription.disable', { subscription_code: 'SUB_a', status: 'complete', customer: cust });
  await hook('charge.success', { reference: 'R2', amount: 450000, status: 'success', paid_at: new Date().toISOString(), customer: cust, plan: { plan_code: 'PLN_a' } });
  await hook('subscription.create', { subscription_code: 'SUB_b', email_token: 'tok2', status: 'active', next_payment_date: future(30), customer: cust, plan: { plan_code: 'PLN_a' } });
  const { rows, access } = q('select status, subscription_code from subscriptions order by id');
  assert.equal(access, true);
  assert.deepEqual(rows.map((r) => [r.status, r.subscription_code]), [['complete', 'SUB_a'], ['active', 'SUB_b']]);
});

test('protected pages need a login', async () => {
  const r = await fetch(`http://localhost:${PORT}/books/anything/file`, { redirect: 'manual' });
  assert.ok([303, 404].includes(r.status));
  const a = await fetch(`http://localhost:${PORT}/admin`, { redirect: 'manual' });
  assert.equal(a.status, 303);
});
