'use strict';
const config = require('./config');

class Raw { constructor(s) { this.s = s; } toString() { return this.s; } }
const raw = (s) => new Raw(String(s));

const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ESC[c]);

function render(v) {
  if (v === null || v === undefined || v === false) return '';
  if (v instanceof Raw) return v.s;
  if (Array.isArray(v)) return v.map(render).join('');
  return esc(String(v));
}
function html(strings, ...vals) {
  let out = '';
  strings.forEach((s, i) => { out += s; if (i < vals.length) out += render(vals[i]); });
  return raw(out);
}

const money = (kobo, currency = config.currency) => {
  const n = Number(kobo || 0) / 100;
  const sym = { NGN: '₦', USD: '$', GHS: 'GH₵', ZAR: 'R', KES: 'KSh' }[currency] || currency + ' ';
  return sym + n.toLocaleString('en-NG', { minimumFractionDigits: n % 1 ? 2 : 0, maximumFractionDigits: 2 });
};
const date = (ms) => new Date(Number(ms)).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Africa/Lagos' });
const fileSize = (b) => (b > 1048576 ? (b / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(b / 1024)) + ' KB');

function slugify(s) {
  return String(s).toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80) || 'item';
}

// Turn a YouTube / Vimeo / direct video URL into something embeddable.
function videoEmbed(url) {
  if (!url) return null;
  let u;
  try { u = new URL(url); } catch { return null; }
  if (u.protocol !== 'https:') return null;
  const host = u.hostname.replace(/^www\.|^m\./, '');
  const okId = (id) => (id && /^[A-Za-z0-9_-]{6,20}$/.test(id) ? id : null);
  if (host === 'youtu.be' || host === 'youtube.com' || host === 'youtube-nocookie.com') {
    const id = okId(host === 'youtu.be' ? u.pathname.slice(1) : (u.searchParams.get('v') || (u.pathname.match(/\/(?:embed|shorts|live)\/([^/?#]+)/) || [])[1]));
    return id ? { kind: 'iframe', src: `https://www.youtube-nocookie.com/embed/${id}?rel=0&modestbranding=1` } : null;
  }
  if (host === 'vimeo.com' || host === 'player.vimeo.com') {
    const m = u.pathname.match(/(\d{5,})(?:\/([a-f0-9]{6,}))?/);
    if (!m) return null;
    const h = m[2] || u.searchParams.get('h');
    return { kind: 'iframe', src: `https://player.vimeo.com/video/${m[1]}?dnt=1${h && /^[a-f0-9]+$/.test(h) ? `&h=${h}` : ''}` };
  }
  if (/\.(mp4|webm|m3u8)$/i.test(u.pathname)) return { kind: 'video', src: u.href };
  return null;
}

// Very small, safe Markdown subset for lesson notes and descriptions.
function inline(s) {
  return s
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[^*])\*([^*\s][^*]*)\*/g, '$1<em>$2</em>')
    .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>');
}
function markdown(text) {
  const src = esc(String(text || '').replace(/\r\n/g, '\n'));
  const out = [];
  const blocks = src.split(/\n{2,}/);
  for (let b of blocks) {
    b = b.trim();
    if (!b) continue;
    if (b.startsWith('```')) { out.push(`<pre><code>${b.replace(/^```\w*\n?|```$/g, '')}</code></pre>`); continue; }
    const h = /^(#{1,3})\s+(.*)$/.exec(b);
    if (h && !b.includes('\n')) { const lv = h[1].length + 1; out.push(`<h${lv}>${inline(h[2])}</h${lv}>`); continue; }
    const lines = b.split('\n');
    if (lines.every((l) => /^[-*]\s+/.test(l))) { out.push('<ul>' + lines.map((l) => `<li>${inline(l.replace(/^[-*]\s+/, ''))}</li>`).join('') + '</ul>'); continue; }
    if (lines.every((l) => /^\d+\.\s+/.test(l))) { out.push('<ol>' + lines.map((l) => `<li>${inline(l.replace(/^\d+\.\s+/, ''))}</li>`).join('') + '</ol>'); continue; }
    if (lines.every((l) => l.startsWith('&gt; '))) { out.push(`<blockquote>${inline(lines.map((l) => l.slice(5)).join('<br>'))}</blockquote>`); continue; }
    out.push(`<p>${inline(lines.join('<br>'))}</p>`);
  }
  return raw(out.join('\n'));
}

function coverEl(item, kind) {
  if (item.cover) return html`<img src="${item.cover}" alt="" loading="lazy">`;
  const hue = [...String(item.title)].reduce((a, c) => a + c.charCodeAt(0), 0) % 360;
  return html`<div class="cover-fallback ${kind}" style="--h:${hue}"><span>${item.title}</span></div>`;
}

function courseCard(c) {
  return html`<a class="card" href="/courses/${c.slug}">
    <div class="card-media">${coverEl(c, 'course')}<span class="tag">Course</span></div>
    <div class="card-body">
      <h3>${c.title}</h3>
      <p>${c.summary}</p>
      <div class="meta">${c.lesson_count ?? 0} lessons${c.level ? html` · ${c.level}` : ''}${c.pct !== undefined ? html` · <b>${c.pct}% done</b>` : ''}</div>
      ${c.pct !== undefined ? html`<div class="bar"><i style="width:${c.pct}%"></i></div>` : ''}
    </div>
  </a>`;
}

function bookCard(b) {
  return html`<a class="card book" href="/books/${b.slug}">
    <div class="card-media">${coverEl(b, 'book')}<span class="tag">Book</span></div>
    <div class="card-body">
      <h3>${b.title}</h3>
      ${b.author ? html`<div class="meta">by ${b.author}</div>` : ''}
      <p>${b.summary}</p>
    </div>
  </a>`;
}

function layout(ctx, { title, body, bodyClass = '', head = '' }) {
  const s = ctx.settings;
  const u = ctx.user;
  const flash = ctx.flash;
  const pageTitle = title ? `${title} · ${s.site_name}` : `${s.site_name} — ${s.tagline}`;
  return html`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${pageTitle}</title>
<meta name="description" content="${s.tagline}">
<meta property="og:title" content="${pageTitle}">
<meta property="og:description" content="${s.tagline}">
<meta name="theme-color" content="#14110f">
<link rel="icon" href="/static/favicon.svg" type="image/svg+xml">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Fraunces:opsz,wght@9..144,500;9..144,700&family=Inter:wght@400;500;600;700&display=swap">
<link rel="stylesheet" href="/static/styles.css?v=1">
<script src="/static/app.js?v=1" defer></script>
${head}
</head>
<body class="${bodyClass}">
<header class="site-header">
  <div class="wrap nav">
    <a class="brand" href="/"><span class="mark">B</span>${s.site_name}</a>
    <input type="checkbox" id="navtoggle" class="navtoggle" aria-label="Menu">
    <label for="navtoggle" class="burger" aria-hidden="true"><i></i><i></i><i></i></label>
    <nav class="links">
      <a href="/courses">Courses</a>
      <a href="/books">Books</a>
      ${u ? '' : html`<a href="/pricing">Pricing</a>`}
      ${u ? html`<a href="/dashboard">My learning</a><a href="/account">Account</a>${u.role === 'admin' ? html`<a href="/admin" class="pill-link">Admin</a>` : ''}
        <form method="post" action="/logout" class="inline"><input type="hidden" name="_csrf" value="${ctx.csrf}"><button class="linkish">Log out</button></form>`
      : html`<a href="/login">Log in</a><a class="btn btn-sm" href="/signup">Start learning</a>`}
    </nav>
  </div>
</header>
${flash ? html`<div class="wrap"><div class="flash ${flash.type}" role="status">${flash.msg}</div></div>` : ''}
<main>${body}</main>
<footer class="site-footer">
  <div class="wrap foot">
    <div><a class="brand" href="/"><span class="mark">B</span>${s.site_name}</a><p class="muted">${s.tagline}</p></div>
    <div class="foot-links"><a href="/courses">Courses</a><a href="/books">Books</a><a href="/pricing">Pricing</a><a href="mailto:${s.support_email}">${s.support_email}</a></div>
  </div>
  <div class="wrap fine muted">© ${new Date().getFullYear()} ${s.site_name}. Payments are processed securely by Paystack.</div>
</footer>
</body>
</html>`;
}

const csrfField = (ctx) => html`<input type="hidden" name="_csrf" value="${ctx.csrf}">`;

module.exports = { html, raw, esc, money, date, fileSize, slugify, videoEmbed, markdown, layout, csrfField, courseCard, bookCard, coverEl };
