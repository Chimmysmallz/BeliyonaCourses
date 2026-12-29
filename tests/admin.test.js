'use strict';
// The first admin can only be made with the secret setup link, so nobody can claim the role
// by signing up with the admin email before the owner does. Run: npm test
const { test } = require('node:test');
const assert = require('node:assert');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const root = path.join(__dirname, '..');
const TOKEN = 'setup-token-for-tests-only';

// Runs isAdminSignup in a fresh process with its own empty database and the given settings.
function check(env, email, setup, seed = '') {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'bl-admin-'));
  const code = `const {run}=require('./src/db');${seed}
    const {isAdminSignup}=require('./src/routes/auth');
    console.log(JSON.stringify(isAdminSignup(${JSON.stringify(email)}, ${JSON.stringify(setup)})));`;
  const out = execFileSync(process.execPath, ['--disable-warning=ExperimentalWarning', '-e', code],
    { cwd: root, env: { ...process.env, DATA_DIR: data, NODE_ENV: 'production', ADMIN_EMAIL: '', ADMIN_SETUP_TOKEN: '', ...env } });
  return JSON.parse(out.toString().trim());
}
const prod = { ADMIN_EMAIL: 'owner@example.com', ADMIN_SETUP_TOKEN: TOKEN };
const addAdmin = `run("INSERT INTO users(email,name,password_hash,role,created_at) VALUES('a@x.com','A','h','admin',0)");`;

test('admin email with the right setup token becomes admin', () => {
  assert.strictEqual(check(prod, 'owner@example.com', TOKEN), true);
});

test('admin email without the token, or with a wrong one, stays a member', () => {
  assert.strictEqual(check(prod, 'owner@example.com', ''), false);
  assert.strictEqual(check(prod, 'owner@example.com', 'wrong'), false);
});

test('another email with the token stays a member', () => {
  assert.strictEqual(check(prod, 'someone@example.com', TOKEN), false);
});

test('no setup token configured means no admin by sign-up in production', () => {
  assert.strictEqual(check({ ADMIN_EMAIL: 'owner@example.com' }, 'owner@example.com', ''), false);
});

test('once an admin exists the setup link stops working', () => {
  assert.strictEqual(check(prod, 'owner@example.com', TOKEN, addAdmin), false);
});

test('locally, with no admin email, the first account becomes admin', () => {
  assert.strictEqual(check({ NODE_ENV: 'development' }, 'dev@example.com', ''), true);
});
