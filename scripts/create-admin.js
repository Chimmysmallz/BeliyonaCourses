'use strict';
// Usage: npm run create-admin -- you@example.com "Your Name" 'a-strong-password'
// Creates the account (or promotes an existing one) as an admin.
const { one, run } = require('../src/db');
const { hashPassword } = require('../src/security');

const [email, name, password] = process.argv.slice(2);
if (!email) {
  console.error('Usage: npm run create-admin -- <email> "<name>" <password>');
  process.exit(1);
}
const existing = one('SELECT * FROM users WHERE email = ?', email.toLowerCase());
if (existing) {
  run("UPDATE users SET role = 'admin' WHERE id = ?", existing.id);
  if (password) run('UPDATE users SET password_hash = ? WHERE id = ?', hashPassword(password), existing.id);
  console.log(`Promoted ${email} to admin${password ? ' and reset the password' : ''}.`);
} else {
  if (!password || password.length < 8) { console.error('Password (8+ chars) is required for a new account.'); process.exit(1); }
  run("INSERT INTO users(email, name, password_hash, role, created_at) VALUES(?,?,?,'admin',?)", email.toLowerCase(), name || 'Admin', hashPassword(password), Date.now());
  console.log(`Created admin ${email}.`);
}
