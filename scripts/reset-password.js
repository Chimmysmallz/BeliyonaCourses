'use strict';
// Usage: npm run reset-password -- member@email.com 'NewPassword123'
const { one, run } = require('../src/db');
const { hashPassword } = require('../src/security');
const [email, password] = process.argv.slice(2);
if (!email || !password || password.length < 8) { console.error('Usage: npm run reset-password -- <email> <new password, 8+ chars>'); process.exit(1); }
const u = one('SELECT id FROM users WHERE email = ?', email.toLowerCase());
if (!u) { console.error('No account with that email.'); process.exit(1); }
run('UPDATE users SET password_hash = ? WHERE id = ?', hashPassword(password), u.id);
run('DELETE FROM sessions WHERE user_id = ?', u.id);
console.log(`Password reset for ${email}.`);
