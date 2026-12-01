'use strict';
const path = require('node:path');
const config = require('../config');
const { one, all, run } = require('../db');
const { HttpError, sendFile } = require('../http');
const billing = require('../billing');
const { hashPassword, verifyPassword } = require('../security');
const { html, money, date, markdown, videoEmbed, courseCard, bookCard, csrfField } = require('../views');

const BOOKS_DIR = path.join(config.dataDir, 'uploads', 'books');

function statusLabel(sub) {
  if (!sub) return null;
  const map = { active: ['Active', 'ok'], 'non-renewing': ['Ends soon', 'warn'], cancelled: ['Cancelled', 'warn'], completed: ['Ended', 'muted'], attention: ['Payment issue', 'error'], revoked: ['Revoked', 'error'] };
  return map[sub.status] || [sub.status, 'muted'];
}

function upsell(ctx) {
  return html`<div class="upsell">
    <div><h3>Unlock everything</h3><p class="muted">Subscribe to open every course and book in the library.</p></div>
    <a class="btn" href="/pricing">See plan</a>
  </div>`;
}

module.exports = (r) => {
  r.get('/dashboard', async (ctx) => {
    const user = ctx.requireUser();
    await billing.refreshIfStale(user);
    const access = billing.hasAccess(user);
    const courses = all(`SELECT c.*,
        (SELECT COUNT(*) FROM lessons l WHERE l.course_id = c.id) AS lesson_count,
        (SELECT COUNT(*) FROM progress p JOIN lessons l ON l.id = p.lesson_id WHERE l.course_id = c.id AND p.user_id = ?) AS done_count,
        (SELECT seen_at FROM last_seen s WHERE s.course_id = c.id AND s.user_id = ?) AS seen_at,
        (SELECT lesson_id FROM last_seen s WHERE s.course_id = c.id AND s.user_id = ?) AS resume_id
      FROM courses c WHERE c.published = 1 ORDER BY position, created_at DESC`, user.id, user.id, user.id)
      .map((c) => ({ ...c, pct: c.lesson_count ? Math.round((c.done_count / c.lesson_count) * 100) : 0 }));
    const inProgress = courses.filter((c) => c.seen_at).sort((a, b) => b.seen_at - a.seen_at);
    const books = all('SELECT * FROM books WHERE published = 1 ORDER BY position, created_at DESC');
    const first = user.name.split(' ')[0];
    const resume = inProgress[0];
    return ctx.page('My learning', html`<section class="wrap pad-lg">
      <p class="eyebrow">My learning</p>
      <h1>Hi ${first} 👋</h1>
      ${access ? '' : upsell(ctx)}
      ${resume && access ? html`<a class="resume" href="/courses/${resume.slug}/lessons/${resume.resume_id}">
          <div><span class="eyebrow">Pick up where you left off</span><h3>${resume.title}</h3>
          <div class="bar"><i style="width:${resume.pct}%"></i></div><span class="muted small">${resume.done_count} of ${resume.lesson_count} lessons · ${resume.pct}%</span></div>
          <span class="btn">Continue →</span></a>` : ''}
      ${inProgress.length > 1 ? html`<div class="section-head"><h2>In progress</h2></div><div class="grid">${inProgress.slice(1).map(courseCard)}</div>` : ''}
      <div class="section-head"><h2>All courses</h2></div>
      ${courses.length ? html`<div class="grid">${courses.map((c) => courseCard(c.seen_at ? c : { ...c, pct: undefined }))}</div>` : html`<p class="muted">No courses yet.</p>`}
      <div class="section-head"><h2>Books</h2></div>
      ${books.length ? html`<div class="grid books">${books.map(bookCard)}</div>` : html`<p class="muted">No books yet.</p>`}
    </section>`);
  });

  r.get('/account', async (ctx) => {
    const user = ctx.requireUser();
    await billing.refreshIfStale(user);
    const sub = billing.activeSubscription(user.id);
    const access = billing.hasAccess(user);
    const payments = billing.paymentsFor(user.id);
    const [label, tone] = statusLabel(sub) || [];
    const canCancel = sub && sub.source === 'paystack' && ['active', 'attention', 'non-renewing'].includes(sub.status) && sub.status !== 'non-renewing';
    return ctx.page('Account', html`<section class="wrap narrow pad-lg">
      <p class="eyebrow">Account</p><h1>${user.name}</h1><p class="muted">${user.email}</p>

      <div class="panel">
        <h2>Subscription</h2>
        ${user.role === 'admin' ? html`<p>You’re an admin, so you have full access without a subscription.</p>` : ''}
        ${sub ? html`
          <dl class="kv">
            <dt>Plan</dt><dd>${sub.source === 'manual' ? 'Complimentary access' : ctx.settings.plan_name}</dd>
            <dt>Status</dt><dd><span class="status ${tone}">${label}</span>${!access ? html` <span class="status error">No access</span>` : ''}</dd>
            <dt>${sub.status === 'active' && sub.source === 'paystack' ? 'Renews on' : 'Access until'}</dt><dd>${date(sub.current_period_end)}</dd>
          </dl>
          ${sub.status === 'attention' ? html`<p class="flash error">Your last renewal payment failed. Update your card to keep access.</p>` : ''}
          <div class="actions">
            ${sub.subscription_code && config.paystackSecret ? html`<a class="btn ghost" href="/billing/manage">Update card / billing</a>` : ''}
            ${canCancel ? html`<form method="post" action="/billing/cancel" class="inline confirm-form" data-confirm="Cancel your subscription? You’ll keep access until ${date(sub.current_period_end)}.">${csrfField(ctx)}<button class="btn ghost danger">Cancel subscription</button></form>` : ''}
            ${!access || ['cancelled', 'completed', 'non-renewing'].includes(sub.status) ? html`<form method="post" action="/billing/subscribe" class="inline">${csrfField(ctx)}<button class="btn">${access ? 'Resubscribe' : 'Subscribe again'}</button></form>` : ''}
          </div>` : user.role === 'admin' ? '' : html`<p class="muted">You don’t have a subscription yet.</p><a class="btn" href="/pricing">Subscribe — ${money(ctx.settings.price_kobo)}/month</a>`}
      </div>

      ${payments.length ? html`<div class="panel"><h2>Payment history</h2>
        <table class="table"><thead><tr><th>Date</th><th>Amount</th><th>Reference</th></tr></thead><tbody>
        ${payments.map((p) => html`<tr><td>${date(p.paid_at)}</td><td>${money(p.amount, p.currency)}</td><td class="mono small">${p.reference}</td></tr>`)}
        </tbody></table></div>` : ''}

      <div class="panel"><h2>Change password</h2>
        <form method="post" action="/account/password" class="form">${csrfField(ctx)}
          <label>Current password<input type="password" name="current" required autocomplete="current-password"></label>
          <label>New password<input type="password" name="password" minlength="8" required autocomplete="new-password"></label>
          <button class="btn ghost">Update password</button>
        </form>
      </div>
    </section>`);
  });

  r.post('/account/password', (ctx) => {
    const user = ctx.requireUser();
    if (!verifyPassword(String(ctx.body.current || ''), user.password_hash)) ctx.redirect('/account', ['error', 'Your current password is incorrect.']);
    if (String(ctx.body.password || '').length < 8) ctx.redirect('/account', ['error', 'New password needs at least 8 characters.']);
    run('UPDATE users SET password_hash = ? WHERE id = ?', hashPassword(ctx.body.password), user.id);
    run('DELETE FROM sessions WHERE user_id = ? AND id != ?', user.id, ctx.session.id);
    ctx.redirect('/account', ['ok', 'Password updated. Other devices have been signed out.']);
  });

  // ---- Course player ----
  r.get('/courses/:slug/lessons/:id', async (ctx) => {
    const c = one('SELECT * FROM courses WHERE slug = ?', ctx.params.slug);
    if (!c || (!c.published && ctx.user?.role !== 'admin')) throw new HttpError(404, "That course doesn't exist.");
    const lesson = one('SELECT * FROM lessons WHERE id = ? AND course_id = ?', Number(ctx.params.id), c.id);
    if (!lesson) throw new HttpError(404, "That lesson doesn't exist.");
    if (ctx.user) await billing.refreshIfStale(ctx.user);
    const access = billing.hasAccess(ctx.user);
    if (!access && !lesson.is_preview) {
      if (!ctx.user) ctx.redirect(`/login?next=${encodeURIComponent(ctx.url.pathname)}`, ['error', 'Log in to continue this course.']);
      ctx.redirect(`/courses/${c.slug}`, ['error', 'This lesson is for subscribers. Subscribe to unlock the whole course.']);
    }
    const lessons = all('SELECT id, title, section, duration_min, is_preview FROM lessons WHERE course_id = ? ORDER BY position, id', c.id);
    const idx = lessons.findIndex((l) => l.id === lesson.id);
    const prev = lessons[idx - 1];
    const next = lessons[idx + 1];
    const done = ctx.user ? new Set(all('SELECT lesson_id FROM progress WHERE user_id = ?', ctx.user.id).map((x) => x.lesson_id)) : new Set();
    if (ctx.user && access) {
      run(`INSERT INTO last_seen(user_id, course_id, lesson_id, seen_at) VALUES(?,?,?,?)
           ON CONFLICT(user_id, course_id) DO UPDATE SET lesson_id = excluded.lesson_id, seen_at = excluded.seen_at`, ctx.user.id, c.id, lesson.id, Date.now());
    }
    const embed = videoEmbed(lesson.video_url);
    const pct = lessons.length ? Math.round((lessons.filter((l) => done.has(l.id)).length / lessons.length) * 100) : 0;
    let lastSection = null;
    return ctx.page(`${lesson.title} · ${c.title}`, html`<div class="player wrap">
      <div class="player-main">
        <p class="eyebrow"><a href="/courses/${c.slug}">← ${c.title}</a></p>
        ${embed ? html`<div class="video">${embed.kind === 'iframe'
          ? html`<iframe src="${embed.src}" title="${lesson.title}" allow="autoplay; fullscreen; picture-in-picture; encrypted-media" allowfullscreen referrerpolicy="strict-origin-when-cross-origin"></iframe>`
          : html`<video src="${embed.src}" controls playsinline controlslist="nodownload"></video>`}</div>`
          : lesson.video_url ? html`<p class="flash warn">This video link can’t be embedded. <a href="${lesson.video_url}" target="_blank" rel="noopener">Open video ↗</a></p>` : ''}
        <h1 class="lesson-title">${lesson.title}</h1>
        <div class="prose">${markdown(lesson.body)}</div>
        <div class="lesson-nav">
          ${prev ? html`<a class="btn ghost" href="/courses/${c.slug}/lessons/${prev.id}">← Previous</a>` : html`<span></span>`}
          ${ctx.user && access ? html`<form method="post" action="/lessons/${lesson.id}/complete" class="inline">${csrfField(ctx)}
              <input type="hidden" name="done" value="${done.has(lesson.id) ? '0' : '1'}">
              <button class="btn ${done.has(lesson.id) ? 'ghost' : ''}">${done.has(lesson.id) ? '✓ Completed' : next ? 'Complete & continue →' : 'Mark complete'}</button></form>`
            : next ? html`<a class="btn" href="/courses/${c.slug}/lessons/${next.id}">Next →</a>` : ''}
        </div>
        ${!access ? html`<div class="upsell"><div><h3>Enjoying this free lesson?</h3><p class="muted">Subscribe to unlock the full course and the whole library.</p></div><a class="btn" href="/pricing">Subscribe</a></div>` : ''}
      </div>
      <aside class="player-side">
        <div class="side-head"><b>Course content</b><span class="muted small">${pct}% complete</span></div>
        <div class="bar"><i style="width:${pct}%"></i></div>
        <ol class="lesson-list compact">
          ${lessons.map((l) => {
            const head = l.section && l.section !== lastSection ? html`<li class="section-label">${l.section}</li>` : '';
            lastSection = l.section || lastSection;
            const open = access || l.is_preview;
            return html`${head}<li class="${l.id === lesson.id ? 'current' : ''} ${done.has(l.id) ? 'done' : ''}">
              ${open ? html`<a href="/courses/${c.slug}/lessons/${l.id}">${l.title}</a>` : html`<span>${l.title}</span>`}
              <span class="li-meta">${!open ? '🔒' : ''}${l.duration_min ? `${l.duration_min}m` : ''}</span></li>`;
          })}
        </ol>
      </aside>
    </div>`, { bodyClass: 'is-player' });
  });

  r.post('/lessons/:id/complete', (ctx) => {
    const user = ctx.requireUser();
    const lesson = one('SELECT l.*, c.slug FROM lessons l JOIN courses c ON c.id = l.course_id WHERE l.id = ?', Number(ctx.params.id));
    if (!lesson) throw new HttpError(404, 'Lesson not found.');
    if (!billing.hasAccess(user)) ctx.redirect('/pricing');
    if (ctx.body.done === '0') {
      run('DELETE FROM progress WHERE user_id = ? AND lesson_id = ?', user.id, lesson.id);
      ctx.redirect(`/courses/${lesson.slug}/lessons/${lesson.id}`);
    }
    run('INSERT OR IGNORE INTO progress(user_id, lesson_id, completed_at) VALUES(?,?,?)', user.id, lesson.id, Date.now());
    const next = one('SELECT id FROM lessons WHERE course_id = ? AND (position > ? OR (position = ? AND id > ?)) ORDER BY position, id LIMIT 1',
      lesson.course_id, lesson.position, lesson.position, lesson.id);
    if (next) ctx.redirect(`/courses/${lesson.slug}/lessons/${next.id}`);
    const total = one('SELECT COUNT(*) n FROM lessons WHERE course_id = ?', lesson.course_id).n;
    const doneN = one('SELECT COUNT(*) n FROM progress p JOIN lessons l ON l.id = p.lesson_id WHERE l.course_id = ? AND p.user_id = ?', lesson.course_id, user.id).n;
    ctx.redirect(`/courses/${lesson.slug}`, ['ok', doneN >= total ? '🎉 Course complete — brilliant work!' : 'Lesson marked complete.']);
  });

  // ---- Book reader ----
  function gateBook(ctx) {
    const b = one('SELECT * FROM books WHERE slug = ?', ctx.params.slug);
    if (!b || (!b.published && ctx.user?.role !== 'admin') || !b.file_name) throw new HttpError(404, "That book isn't available.");
    if (!ctx.user) ctx.redirect(`/login?next=${encodeURIComponent(`/books/${b.slug}/read`)}`);
    return b;
  }

  r.get('/books/:slug/read', async (ctx) => {
    const b = gateBook(ctx);
    await billing.refreshIfStale(ctx.user);
    if (!billing.hasAccess(ctx.user)) ctx.redirect(`/books/${b.slug}`, ['error', 'Subscribe to read this book.']);
    return ctx.page(b.title, html`<div class="reader" id="reader" data-src="/books/${b.slug}/file" data-key="book:${b.id}">
      <div class="reader-bar">
        <a href="/books/${b.slug}" class="reader-back">← <span>${b.title}</span></a>
        <div class="reader-tools">
          <button type="button" data-act="prev" aria-label="Previous page">‹</button>
          <span class="pageinfo"><input id="pageNum" type="number" min="1" value="1" inputmode="numeric" aria-label="Page"> / <span id="pageCount">–</span></span>
          <button type="button" data-act="next" aria-label="Next page">›</button>
          <button type="button" data-act="zoomout" aria-label="Zoom out">−</button>
          <button type="button" data-act="zoomin" aria-label="Zoom in">+</button>
        </div>
      </div>
      <div class="reader-pages" id="pages"><p class="muted center pad-lg" id="loading">Opening book…</p></div>
    </div>`, { bodyClass: 'is-reader', head: html`<script type="module" src="/static/reader.js"></script>` });
  });

  r.get('/books/:slug/file', async (ctx) => {
    const b = gateBook(ctx);
    if (!billing.hasAccess(ctx.user)) throw new HttpError(403, 'Subscribers only.');
    const file = path.join(BOOKS_DIR, path.basename(b.file_name));
    sendFile(ctx.res, ctx.req, file, {
      cache: 'private, no-store',
      extraHeaders: { 'Content-Disposition': 'inline', 'X-Robots-Tag': 'noindex' },
    });
    return null;
  });
};
