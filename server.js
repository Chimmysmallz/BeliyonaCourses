'use strict';
const http = require('node:http');
const path = require('node:path');
const config = require('./src/config');
const { one, run, getSettings } = require('./src/db');
const { Router, HttpError, parseCookies, serializeCookie, parseBody, sendFile, safeJoin } = require('./src/http');
const { token, sha256, safeEqual } = require('./src/security');
const views = require('./src/views');
const { html, layout } = views;

const SESSION_DAYS = 30;
const router = new Router();

class Redirect { constructor(location) { this.location = location; } }

function securityHeaders(res) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  if (config.secureCookies) res.setHeader('Strict-Transport-Security', 'max-age=31536000');
  res.setHeader('Content-Security-Policy', [
    "default-src 'self'",
    "script-src 'self' 'wasm-unsafe-eval'",
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "font-src 'self' https://fonts.gstatic.com data:",
    "img-src 'self' https: data: blob:",
    "media-src 'self' https: blob:",
    "frame-src 'self' https://www.youtube-nocookie.com https://player.vimeo.com",
    "worker-src 'self' blob:",
    "connect-src 'self'",
    "form-action 'self' https://checkout.paystack.com https://paystack.com https://*.paystack.com",
    "frame-ancestors 'self'",
    "base-uri 'self'",
  ].join('; '));
}

function loadSession(ctx) {
  const sid = ctx.cookies.bl_sid;
  if (!sid) return;
  const s = one('SELECT * FROM sessions WHERE id = ? AND expires_at > ?', sha256(sid), Date.now());
  if (!s) return;
  ctx.session = s;
  ctx.user = one('SELECT * FROM users WHERE id = ?', s.user_id) || null;
}

function makeCtx(req, res, url) {
  const ctx = {
    req, res, url, query: Object.fromEntries(url.searchParams), params: {},
    cookies: parseCookies(req.headers.cookie), user: null, session: null,
    settings: getSettings(), body: {}, files: {}, setCookies: [],
    ip: (config.trustProxy && String(req.headers['x-forwarded-for'] || '').split(',')[0].trim()) || req.socket.remoteAddress,
  };
  loadSession(ctx);

  if (ctx.session) ctx.csrf = ctx.session.csrf;
  else {
    ctx.csrf = ctx.cookies.bl_csrf && /^[\w-]{20,}$/.test(ctx.cookies.bl_csrf) ? ctx.cookies.bl_csrf : token(24);
    if (ctx.csrf !== ctx.cookies.bl_csrf) ctx.setCookies.push(serializeCookie('bl_csrf', ctx.csrf, { maxAge: 86400 * 7 }));
  }

  if (ctx.cookies.bl_flash) {
    try { ctx.flash = JSON.parse(Buffer.from(ctx.cookies.bl_flash, 'base64url').toString('utf8')); } catch { /* ignore */ }
    ctx.setCookies.push(serializeCookie('bl_flash', '', { maxAge: 0 }));
  }

  ctx.setFlash = (type, msg) => {
    ctx.setCookies.push(serializeCookie('bl_flash', Buffer.from(JSON.stringify({ type, msg })).toString('base64url'), { maxAge: 60 }));
  };
  ctx.redirect = (location, flash) => {
    if (flash) ctx.setFlash(flash[0], flash[1]);
    throw new Redirect(location);
  };
  ctx.login = (user) => {
    if (ctx.session) run('DELETE FROM sessions WHERE id = ?', ctx.session.id);
    const sid = token(32);
    run('INSERT INTO sessions(id, user_id, csrf, expires_at) VALUES(?,?,?,?)', sha256(sid), user.id, token(24), Date.now() + SESSION_DAYS * 86400e3);
    ctx.setCookies.push(serializeCookie('bl_sid', sid, { maxAge: SESSION_DAYS * 86400 }));
  };
  ctx.logout = () => {
    if (ctx.session) run('DELETE FROM sessions WHERE id = ?', ctx.session.id);
    ctx.setCookies.push(serializeCookie('bl_sid', '', { maxAge: 0 }));
  };
  ctx.requireUser = () => {
    if (!ctx.user) ctx.redirect('/login?next=' + encodeURIComponent(url.pathname + url.search));
    return ctx.user;
  };
  ctx.requireAdmin = () => {
    ctx.requireUser();
    if (ctx.user.role !== 'admin') throw new HttpError(403, 'Admins only.');
    return ctx.user;
  };
  ctx.page = (title, body, opts = {}) => layout(ctx, { title, body, ...opts });
  return ctx;
}

function send(ctx, status, body, headers = {}) {
  const { res } = ctx;
  if (ctx.setCookies.length) res.setHeader('Set-Cookie', ctx.setCookies);
  res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', ...headers });
  res.end(ctx.req.method === 'HEAD' ? undefined : String(body));
}

function errorPage(ctx, status, message) {
  const titles = { 400: 'Bad request', 403: 'Not allowed', 404: 'Page not found', 413: 'Too large', 500: 'Something went wrong' };
  return ctx.page(titles[status] || 'Error', html`<section class="wrap narrow center pad-xl">
    <p class="eyebrow">${status}</p><h1>${titles[status] || 'Error'}</h1>
    <p class="muted">${message}</p><p><a class="btn" href="/">Back home</a></p></section>`);
}

// ---- routes ----
require('./src/routes/public')(router);
require('./src/routes/auth')(router);
require('./src/routes/member')(router);
require('./src/routes/billing')(router);
require('./src/routes/admin')(router);
router.get('/healthz', (ctx) => { ctx.res.writeHead(200, { 'Content-Type': 'text/plain' }); ctx.res.end('ok'); return null; });

const PUBLIC_DIR = path.join(config.root, 'public');
const COVERS_DIR = path.join(config.dataDir, 'uploads', 'covers');

const server = http.createServer(async (req, res) => {
  securityHeaders(res);
  let url;
  try { url = new URL(req.url, config.baseUrl); } catch { res.writeHead(400); return res.end('Bad request'); }
  const p = url.pathname;

  if ((req.method === 'GET' || req.method === 'HEAD') && p.startsWith('/static/')) {
    const file = safeJoin(PUBLIC_DIR, p.slice('/static/'.length));
    if (!file) { res.writeHead(404); return res.end(); }
    return sendFile(res, req, file, { cache: p.includes('/vendor/') ? 'public, max-age=2592000, immutable' : 'public, max-age=3600' });
  }
  if ((req.method === 'GET' || req.method === 'HEAD') && p.startsWith('/media/covers/')) {
    const file = safeJoin(COVERS_DIR, p.slice('/media/covers/'.length));
    if (!file) { res.writeHead(404); return res.end(); }
    return sendFile(res, req, file, { cache: 'public, max-age=604800' });
  }

  const ctx = makeCtx(req, res, url);
  const started = Date.now();
  try {
    const m = router.match(req.method, p);
    if (!m) throw new HttpError(404, "We couldn't find that page.");
    if (m.methodNotAllowed) throw new HttpError(405, 'Method not allowed.');
    ctx.params = m.params;

    if (req.method === 'POST') {
      const parsed = await parseBody(req);
      ctx.body = parsed.fields; ctx.files = parsed.files; ctx.rawBody = parsed.raw;
      if (!m.route.opts.noCsrf) {
        const origin = req.headers.origin;
        if (origin && origin !== 'null' && new URL(origin).host !== req.headers.host && origin !== new URL(config.baseUrl).origin) {
          throw new HttpError(403, 'Cross-site request blocked.');
        }
        if (!safeEqual(ctx.body._csrf, ctx.csrf)) throw new HttpError(403, 'Your session expired. Please go back, refresh the page and try again.');
      }
    }

    const out = await m.route.handler(ctx);
    if (out === null) return; // handler streamed its own response
    send(ctx, 200, out);
  } catch (err) {
    if (err instanceof Redirect) return send(ctx, 303, '', { Location: err.location });
    const status = err instanceof HttpError ? err.status : 500;
    if (status === 500) console.error(`[error] ${req.method} ${p}`, err);
    if (res.headersSent) return res.end();
    send(ctx, status, errorPage(ctx, status, status === 500 ? 'Please try again in a moment.' : err.message));
  } finally {
    if (!config.isProd && !p.startsWith('/static')) console.log(`${req.method} ${p} ${res.statusCode} ${Date.now() - started}ms`);
  }
});

// Clean up expired sessions and reset tokens daily.
setInterval(() => {
  run('DELETE FROM sessions WHERE expires_at < ?', Date.now());
  run('DELETE FROM password_resets WHERE expires_at < ?', Date.now());
}, 6 * 3600e3).unref();

server.listen(config.port, () => {
  console.log(`${getSettings().site_name} running at ${config.baseUrl} (port ${config.port})`);
  if (config.devBilling) console.log('Billing: DEV MODE — no Paystack key set, subscribe flow is simulated.');
  else if (!config.paystackSecret) console.log('Billing: PAYSTACK_SECRET_KEY is missing — subscriptions are disabled.');
});

module.exports = server;
