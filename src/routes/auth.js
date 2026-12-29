'use strict';
const config = require('../config');
const { one, run } = require('../db');
const { hashPassword, verifyPassword, token, sha256, safeEqual, rateLimit } = require('../security');
const { sendMail, enabled: mailEnabled } = require('../mail');
const { html, csrfField } = require('../views');

const safeNext = (n) => (typeof n === 'string' && /^\/(?!\/)[\w\-/?=&.%]*$/.test(n) ? n : '/dashboard');
const EMAIL_RX = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

// The first admin is made at sign-up only when every check passes: no admin exists yet, the email is
// ADMIN_EMAIL, and the sign-up link carries the secret ADMIN_SETUP_TOKEN (/signup?setup=<token>).
// Without the token, someone who signs up with the admin email first gets a normal member account.
// Locally (not production, no ADMIN_EMAIL) the very first account becomes admin, to make testing easy.
function isAdminSignup(email, setup) {
  if (one("SELECT id FROM users WHERE role = 'admin' LIMIT 1")) return false;
  if (!config.adminEmail) return !config.isProd && !one('SELECT id FROM users LIMIT 1');
  return email === config.adminEmail && Boolean(config.adminSetupToken) && safeEqual(String(setup || ''), config.adminSetupToken);
}

function authPage(ctx, title, inner) {
  return ctx.page(title, html`<section class="wrap auth">
    <div class="auth-card">${inner}</div>
  </section>`);
}

module.exports = (r) => {
  r.get('/signup', (ctx) => {
    if (ctx.user) ctx.redirect(safeNext(ctx.query.next));
    return authPage(ctx, 'Create account', html`
      <h1>Create your account</h1>
      <p class="muted">Takes 30 seconds. You'll choose your subscription next.</p>
      <form method="post" action="/signup" class="form">
        ${csrfField(ctx)}<input type="hidden" name="next" value="${ctx.query.next || '/pricing'}">
        ${ctx.query.setup ? html`<input type="hidden" name="setup" value="${ctx.query.setup}">` : ''}
        <label>Full name<input name="name" required maxlength="80" autocomplete="name" value="${ctx.query.name || ''}"></label>
        <label>Email<input name="email" type="email" required autocomplete="email" value="${ctx.query.email || ''}"></label>
        <label>Password<input name="password" type="password" required minlength="8" autocomplete="new-password"><small>At least 8 characters.</small></label>
        <button class="btn block">Create account</button>
      </form>
      <p class="muted center">Already have an account? <a href="/login">Log in</a></p>`);
  });

  r.post('/signup', (ctx) => {
    const name = String(ctx.body.name || '').trim().slice(0, 80);
    const email = String(ctx.body.email || '').trim().toLowerCase();
    const password = String(ctx.body.password || '');
    const back = (msg) => ctx.redirect(`/signup?name=${encodeURIComponent(name)}&email=${encodeURIComponent(email)}&next=${encodeURIComponent(ctx.body.next || '')}${ctx.body.setup ? `&setup=${encodeURIComponent(ctx.body.setup)}` : ''}`, ['error', msg]);
    if (!rateLimit('signup:' + ctx.ip, 10, 3600e3)) back('Too many sign-ups from your network. Try again later.');
    if (!name) back('Please enter your name.');
    if (!EMAIL_RX.test(email)) back('Please enter a valid email address.');
    if (password.length < 8) back('Your password needs at least 8 characters.');
    if (one('SELECT id FROM users WHERE email = ?', email)) back('An account with that email already exists — try logging in.');
    const role = isAdminSignup(email, ctx.body.setup) ? 'admin' : 'member';
    const res = run('INSERT INTO users(email, name, password_hash, role, created_at) VALUES(?,?,?,?,?)', email, name, hashPassword(password), role, Date.now());
    ctx.login({ id: Number(res.lastInsertRowid) });
    sendMail({ to: email, subject: `Welcome to ${ctx.settings.site_name}`, text: `Hi ${name},\n\nYour account is ready. Subscribe any time to unlock every course and book:\n${config.baseUrl}/pricing\n\n— ${ctx.settings.site_name}` });
    ctx.redirect(role === 'admin' ? '/admin' : safeNext(ctx.body.next || '/pricing'), ['ok', `Welcome, ${name.split(' ')[0]}!`]);
  });

  r.get('/login', (ctx) => {
    if (ctx.user) ctx.redirect(safeNext(ctx.query.next));
    return authPage(ctx, 'Log in', html`
      <h1>Welcome back</h1>
      <form method="post" action="/login" class="form">
        ${csrfField(ctx)}<input type="hidden" name="next" value="${ctx.query.next || ''}">
        <label>Email<input name="email" type="email" required autocomplete="email" value="${ctx.query.email || ''}"></label>
        <label>Password<input name="password" type="password" required autocomplete="current-password"></label>
        <button class="btn block">Log in</button>
      </form>
      <p class="muted center"><a href="/forgot">Forgot your password?</a> · <a href="/signup">Create an account</a></p>`);
  });

  r.post('/login', (ctx) => {
    const email = String(ctx.body.email || '').trim().toLowerCase();
    const back = (msg) => ctx.redirect(`/login?email=${encodeURIComponent(email)}&next=${encodeURIComponent(ctx.body.next || '')}`, ['error', msg]);
    if (!rateLimit('login:' + ctx.ip, 20, 15 * 60e3) || !rateLimit('login:' + email, 8, 15 * 60e3)) back('Too many attempts. Please wait 15 minutes and try again.');
    const user = one('SELECT * FROM users WHERE email = ?', email);
    if (!user || !verifyPassword(String(ctx.body.password || ''), user.password_hash)) back('That email and password don’t match.');
    ctx.login(user);
    ctx.redirect(user.role === 'admin' && !ctx.body.next ? '/admin' : safeNext(ctx.body.next));
  });

  r.post('/logout', (ctx) => { ctx.logout(); ctx.redirect('/', ['ok', 'You’re logged out.']); });

  r.get('/forgot', (ctx) => authPage(ctx, 'Reset password', html`
    <h1>Reset your password</h1>
    ${mailEnabled() || !config.isProd ? html`<p class="muted">Enter your email and we’ll send you a reset link.</p>
      <form method="post" action="/forgot" class="form">${csrfField(ctx)}
        <label>Email<input name="email" type="email" required autocomplete="email"></label>
        <button class="btn block">Send reset link</button>
      </form>` : html`<p>Email <a href="mailto:${ctx.settings.support_email}">${ctx.settings.support_email}</a> from the address on your account and we’ll reset it for you.</p>`}
    <p class="muted center"><a href="/login">Back to log in</a></p>`));

  r.post('/forgot', async (ctx) => {
    const email = String(ctx.body.email || '').trim().toLowerCase();
    if (rateLimit('forgot:' + ctx.ip, 5, 3600e3)) {
      const user = one('SELECT * FROM users WHERE email = ?', email);
      if (user) {
        const t = token(32);
        run('INSERT INTO password_resets(token_hash, user_id, expires_at) VALUES(?,?,?)', sha256(t), user.id, Date.now() + 3600e3);
        await sendMail({ to: user.email, subject: 'Reset your password', text: `Hi ${user.name},\n\nReset your password here (valid for 1 hour):\n${config.baseUrl}/reset/${t}\n\nIf you didn’t ask for this, ignore this email.` });
      }
    }
    ctx.redirect('/login', ['ok', 'If that email has an account, a reset link is on its way.']);
  });

  r.get('/reset/:token', (ctx) => {
    const row = one('SELECT * FROM password_resets WHERE token_hash = ? AND expires_at > ?', sha256(ctx.params.token), Date.now());
    if (!row) ctx.redirect('/forgot', ['error', 'That reset link has expired. Request a new one.']);
    return authPage(ctx, 'Choose a new password', html`<h1>Choose a new password</h1>
      <form method="post" action="/reset/${ctx.params.token}" class="form">${csrfField(ctx)}
        <label>New password<input name="password" type="password" minlength="8" required autocomplete="new-password"></label>
        <button class="btn block">Save password</button></form>`);
  });

  r.post('/reset/:token', (ctx) => {
    const row = one('SELECT * FROM password_resets WHERE token_hash = ? AND expires_at > ?', sha256(ctx.params.token), Date.now());
    if (!row) ctx.redirect('/forgot', ['error', 'That reset link has expired. Request a new one.']);
    const pw = String(ctx.body.password || '');
    if (pw.length < 8) ctx.redirect(`/reset/${ctx.params.token}`, ['error', 'Use at least 8 characters.']);
    run('UPDATE users SET password_hash = ? WHERE id = ?', hashPassword(pw), row.user_id);
    run('DELETE FROM password_resets WHERE user_id = ?', row.user_id);
    run('DELETE FROM sessions WHERE user_id = ?', row.user_id);
    ctx.login({ id: row.user_id });
    ctx.redirect('/dashboard', ['ok', 'Password updated.']);
  });
};

module.exports.safeNext = safeNext;
module.exports.isAdminSignup = isAdminSignup;
