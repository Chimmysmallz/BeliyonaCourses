'use strict';
const fs = require('node:fs');
const path = require('node:path');
const config = require('../config');
const { one, all, run, tx, setSetting } = require('../db');
const { HttpError } = require('../http');
const billing = require('../billing');
const paystack = require('../paystack');
const { token } = require('../security');
const { html, money, date, slugify, fileSize, csrfField, videoEmbed } = require('../views');

const UPLOADS = path.join(config.dataDir, 'uploads');
const NOW = () => Date.now();

function adminPage(ctx, title, active, body) {
  const tabs = [['/admin', 'Overview'], ['/admin/courses', 'Courses'], ['/admin/books', 'Books'], ['/admin/members', 'Members'], ['/admin/payments', 'Payments'], ['/admin/settings', 'Settings']];
  return ctx.page(`${title} · Admin`, html`<section class="wrap pad-md admin">
    <nav class="tabs">${tabs.map(([href, label]) => html`<a href="${href}" class="${active === href ? 'on' : ''}">${label}</a>`)}</nav>
    ${body}
  </section>`);
}

const check = (v) => (v === 'on' || v === '1' || v === 1 || v === true ? 1 : 0);
const int = (v, d = 0) => (Number.isFinite(Number(v)) && String(v).trim() !== '' ? Math.trunc(Number(v)) : d);

function saveCover(file) {
  if (!file) return null;
  const ext = { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp', 'image/gif': '.gif' }[file.type.toLowerCase()];
  if (!ext) throw new HttpError(400, 'Cover must be a JPG, PNG, WebP or GIF image.');
  if (file.data.length > 8 * 1024 * 1024) throw new HttpError(400, 'Cover image must be under 8 MB.');
  const name = `${token(12)}${ext}`;
  fs.writeFileSync(path.join(UPLOADS, 'covers', name), file.data);
  return `/media/covers/${name}`;
}
function removeCover(cover) {
  if (cover && cover.startsWith('/media/covers/')) fs.rm(path.join(UPLOADS, 'covers', path.basename(cover)), { force: true }, () => {});
}
function coverFromForm(ctx, current) {
  if (ctx.body.remove_cover === 'on') { removeCover(current); return ''; }
  const uploaded = saveCover(ctx.files.cover_file);
  if (uploaded) { removeCover(current); return uploaded; }
  const url = String(ctx.body.cover_url || '').trim();
  if (url && url !== current) {
    if (!/^https:\/\/\S+$/.test(url)) throw new HttpError(400, 'Cover URL must start with https://');
    removeCover(current);
    return url;
  }
  return current || '';
}

function uniqueSlug(table, wanted, id = 0) {
  let base = slugify(wanted);
  let s = base; let i = 2;
  while (one(`SELECT id FROM ${table} WHERE slug = ? AND id != ?`, s, id)) s = `${base}-${i++}`;
  return s;
}

function coverFields(item) {
  return html`<fieldset class="cover-fields"><legend>Cover image</legend>
    ${item.cover ? html`<div class="cover-preview"><img src="${item.cover}" alt=""><label class="check"><input type="checkbox" name="remove_cover"> Remove cover</label></div>` : ''}
    <label>Upload image<input type="file" name="cover_file" accept="image/jpeg,image/png,image/webp,image/gif"></label>
    <label>…or image URL<input name="cover_url" type="url" placeholder="https://…" value="${item.cover && !item.cover.startsWith('/media/') ? item.cover : ''}"></label>
    <small class="muted">Courses look best at 16:9 (e.g. 1280×720). Books at 2:3 (e.g. 800×1200).</small>
  </fieldset>`;
}

module.exports = (r) => {
  // ---------- Overview ----------
  r.get('/admin', (ctx) => {
    ctx.requireAdmin();
    const s = ctx.settings;
    const now = NOW();
    const members = one("SELECT COUNT(*) n FROM users WHERE role = 'member'").n;
    const activeSubs = one(`SELECT COUNT(DISTINCT user_id) n FROM subscriptions WHERE status != 'revoked' AND current_period_end + ? > ?`, config.graceMs, now).n;
    const renewing = one(`SELECT COUNT(DISTINCT user_id) n FROM subscriptions WHERE source = 'paystack' AND status = 'active' AND current_period_end + ? > ?`, config.graceMs, now).n;
    const rev30 = one("SELECT COALESCE(SUM(amount),0) n FROM payments WHERE status = 'success' AND paid_at > ?", now - 30 * billing.DAY).n;
    const recent = all('SELECT p.*, u.name, u.email FROM payments p LEFT JOIN users u ON u.id = p.user_id ORDER BY paid_at DESC LIMIT 8');
    const newest = all("SELECT * FROM users ORDER BY created_at DESC LIMIT 6");
    const nCourses = one('SELECT COUNT(*) n FROM courses WHERE published = 1').n;
    const nBooks = one('SELECT COUNT(*) n FROM books WHERE published = 1').n;
    const steps = [
      [!!config.paystackSecret, 'Add your Paystack secret key', html`Set <code>PAYSTACK_SECRET_KEY</code> in your server environment.${config.devBilling ? ' (Running in dev mode — checkout is simulated.)' : ''}`],
      [!!config.paystackSecret && Number(s.price_kobo) > 0 && !!s.plan_code && s.plan_code !== 'PLN_dev', 'Set your monthly price', html`<a href="/admin/settings">Settings → Pricing</a> creates the plan on Paystack.`],
      [one("SELECT COUNT(*) n FROM webhook_events").n > 0, 'Connect the Paystack webhook', html`In Paystack → Settings → API Keys & Webhooks, set Webhook URL to <code>${config.baseUrl}/paystack/webhook</code>`],
      [nCourses > 0, 'Publish your first course', html`<a href="/admin/courses/new">Add a course</a>`],
      [nBooks > 0, 'Publish your first book', html`<a href="/admin/books/new">Upload a book</a>`],
    ];
    const pending = steps.filter((x) => !x[0]).length;
    return adminPage(ctx, 'Overview', '/admin', html`
      <h1>Overview</h1>
      <div class="stats">
        <div class="stat"><span>Subscribers with access</span><b>${activeSubs}</b></div>
        <div class="stat"><span>Auto-renewing</span><b>${renewing}</b></div>
        <div class="stat"><span>Est. monthly revenue</span><b>${money(renewing * Number(s.price_kobo || 0))}</b></div>
        <div class="stat"><span>Collected (30 days)</span><b>${money(rev30)}</b></div>
        <div class="stat"><span>Registered members</span><b>${members}</b></div>
      </div>
      ${pending ? html`<div class="panel"><h2>Launch checklist <span class="muted small">${steps.length - pending}/${steps.length} done</span></h2>
        <ul class="checklist">${steps.map(([ok, t, d]) => html`<li class="${ok ? 'ok' : ''}"><b>${t}</b><span>${d}</span></li>`)}</ul></div>` : ''}
      <div class="two-col">
        <div class="panel"><h2>Recent payments</h2>
          ${recent.length ? html`<table class="table"><tbody>${recent.map((p) => html`<tr><td>${p.name || p.email || '—'}</td><td>${money(p.amount, p.currency)}</td><td class="muted small">${date(p.paid_at)}</td></tr>`)}</tbody></table>` : html`<p class="muted">No payments yet.</p>`}
        </div>
        <div class="panel"><h2>Newest members</h2>
          <table class="table"><tbody>${newest.map((u) => html`<tr><td><a href="/admin/members/${u.id}">${u.name}</a></td><td class="muted small">${u.email}</td><td class="muted small">${date(u.created_at)}</td></tr>`)}</tbody></table>
        </div>
      </div>`);
  });

  // ---------- Courses ----------
  r.get('/admin/courses', (ctx) => {
    ctx.requireAdmin();
    const rows = all(`SELECT c.*, (SELECT COUNT(*) FROM lessons WHERE course_id = c.id) n,
      (SELECT COUNT(DISTINCT user_id) FROM last_seen WHERE course_id = c.id) learners FROM courses c ORDER BY position, created_at DESC`);
    return adminPage(ctx, 'Courses', '/admin/courses', html`
      <div class="section-head"><h1>Courses</h1><a class="btn" href="/admin/courses/new">+ New course</a></div>
      ${rows.length ? html`<table class="table"><thead><tr><th>Title</th><th>Lessons</th><th>Learners</th><th>Status</th><th>Order</th></tr></thead><tbody>
        ${rows.map((c) => html`<tr><td><a href="/admin/courses/${c.id}"><b>${c.title}</b></a><div class="muted small">/courses/${c.slug}</div></td><td>${c.n}</td><td>${c.learners}</td>
          <td><span class="status ${c.published ? 'ok' : 'muted'}">${c.published ? 'Published' : 'Draft'}</span></td><td>${c.position}</td></tr>`)}
      </tbody></table>` : html`<div class="empty"><p>No courses yet.</p><a class="btn" href="/admin/courses/new">Create your first course</a></div>`}`);
  });

  function courseForm(ctx, c) {
    const isNew = !c.id;
    return html`<form method="post" action="${isNew ? '/admin/courses' : `/admin/courses/${c.id}`}" enctype="multipart/form-data" class="form admin-form">
      ${csrfField(ctx)}
      <label>Title<input name="title" required maxlength="140" value="${c.title || ''}" data-slug-source></label>
      <label>URL slug<input name="slug" maxlength="80" pattern="[a-z0-9\\-]*" value="${c.slug || ''}" data-slug-target><small class="muted">${config.baseUrl}/courses/<b>slug</b></small></label>
      <label>Short summary<input name="summary" maxlength="240" value="${c.summary || ''}"><small class="muted">One line, shown on course cards.</small></label>
      <label>Level <input name="level" maxlength="40" placeholder="Beginner, Intermediate…" value="${c.level || ''}"></label>
      <label>Description<textarea name="description" rows="8">${c.description || ''}</textarea><small class="muted">Supports **bold**, *italic*, lists (- item), ## headings and [links](https://…).</small></label>
      ${coverFields(c)}
      <div class="row">
        <label>Display order<input name="position" type="number" value="${c.position ?? 0}"></label>
        <label class="check"><input type="checkbox" name="published" ${c.published ? 'checked' : ''}> Published (visible to everyone)</label>
      </div>
      <button class="btn">${isNew ? 'Create course' : 'Save changes'}</button>
    </form>`;
  }

  r.get('/admin/courses/new', (ctx) => {
    ctx.requireAdmin();
    return adminPage(ctx, 'New course', '/admin/courses', html`<p class="eyebrow"><a href="/admin/courses">← Courses</a></p><h1>New course</h1>${courseForm(ctx, {})}`);
  });

  r.post('/admin/courses', (ctx) => {
    ctx.requireAdmin();
    const b = ctx.body;
    if (!String(b.title || '').trim()) ctx.redirect('/admin/courses/new', ['error', 'Title is required.']);
    const cover = coverFromForm(ctx, '');
    const res = run(`INSERT INTO courses(slug, title, summary, description, cover, level, published, position, created_at) VALUES(?,?,?,?,?,?,?,?,?)`,
      uniqueSlug('courses', b.slug || b.title), b.title.trim(), (b.summary || '').trim(), b.description || '', cover, (b.level || '').trim(), check(b.published), int(b.position), NOW());
    ctx.redirect(`/admin/courses/${res.lastInsertRowid}`, ['ok', 'Course created. Now add some lessons.']);
  });

  r.get('/admin/courses/:id', (ctx) => {
    ctx.requireAdmin();
    const c = one('SELECT * FROM courses WHERE id = ?', int(ctx.params.id));
    if (!c) throw new HttpError(404, 'Course not found.');
    const lessons = all('SELECT * FROM lessons WHERE course_id = ? ORDER BY position, id', c.id);
    return adminPage(ctx, c.title, '/admin/courses', html`
      <p class="eyebrow"><a href="/admin/courses">← Courses</a></p>
      <div class="section-head"><h1>${c.title}</h1><a class="btn ghost" href="/courses/${c.slug}" target="_blank">View ↗</a></div>
      <div class="two-col wide-left">
        <div class="panel">
          <div class="section-head"><h2>Lessons (${lessons.length})</h2><a class="btn btn-sm" href="/admin/courses/${c.id}/lessons/new">+ Add lesson</a></div>
          ${lessons.length ? html`<ol class="admin-lessons">${lessons.map((l, i) => html`<li>
            <div><a href="/admin/lessons/${l.id}"><b>${l.title}</b></a>
              <div class="muted small">${l.section ? `${l.section} · ` : ''}${l.video_url ? (videoEmbed(l.video_url) ? 'Video ✓' : 'Video link not embeddable') : 'Text only'}${l.duration_min ? ` · ${l.duration_min} min` : ''}${l.is_preview ? ' · Free preview' : ''}</div></div>
            <div class="row-actions">
              <form method="post" action="/admin/lessons/${l.id}/move" class="inline">${csrfField(ctx)}<input type="hidden" name="dir" value="up"><button class="icon-btn" ${i === 0 ? 'disabled' : ''} aria-label="Move up">↑</button></form>
              <form method="post" action="/admin/lessons/${l.id}/move" class="inline">${csrfField(ctx)}<input type="hidden" name="dir" value="down"><button class="icon-btn" ${i === lessons.length - 1 ? 'disabled' : ''} aria-label="Move down">↓</button></form>
            </div></li>`)}</ol>` : html`<p class="muted">No lessons yet.</p>`}
        </div>
        <div class="panel"><h2>Course details</h2>${courseForm(ctx, c)}
          <form method="post" action="/admin/courses/${c.id}/delete" class="danger-zone" data-confirm="Delete this course and all its lessons? This can’t be undone.">${csrfField(ctx)}<button class="btn ghost danger">Delete course</button></form>
        </div>
      </div>`);
  });

  r.post('/admin/courses/:id', (ctx) => {
    ctx.requireAdmin();
    const c = one('SELECT * FROM courses WHERE id = ?', int(ctx.params.id));
    if (!c) throw new HttpError(404, 'Course not found.');
    const b = ctx.body;
    if (!String(b.title || '').trim()) ctx.redirect(`/admin/courses/${c.id}`, ['error', 'Title is required.']);
    run(`UPDATE courses SET slug=?, title=?, summary=?, description=?, cover=?, level=?, published=?, position=? WHERE id=?`,
      uniqueSlug('courses', b.slug || b.title, c.id), b.title.trim(), (b.summary || '').trim(), b.description || '', coverFromForm(ctx, c.cover), (b.level || '').trim(), check(b.published), int(b.position), c.id);
    ctx.redirect(`/admin/courses/${c.id}`, ['ok', 'Course saved.']);
  });

  r.post('/admin/courses/:id/delete', (ctx) => {
    ctx.requireAdmin();
    const c = one('SELECT * FROM courses WHERE id = ?', int(ctx.params.id));
    if (c) { removeCover(c.cover); run('DELETE FROM courses WHERE id = ?', c.id); }
    ctx.redirect('/admin/courses', ['ok', 'Course deleted.']);
  });

  // ---------- Lessons ----------
  function lessonForm(ctx, l, courseId) {
    const isNew = !l.id;
    const sections = all("SELECT DISTINCT section FROM lessons WHERE course_id = ? AND section != ''", courseId).map((x) => x.section);
    return html`<form method="post" action="${isNew ? `/admin/courses/${courseId}/lessons` : `/admin/lessons/${l.id}`}" class="form admin-form">
      ${csrfField(ctx)}
      <label>Lesson title<input name="title" required maxlength="160" value="${l.title || ''}"></label>
      <label>Section / module (optional)<input name="section" maxlength="80" list="sections" value="${l.section || ''}" placeholder="e.g. Getting started"></label>
      <datalist id="sections">${sections.map((s) => html`<option value="${s}">`)}</datalist>
      <label>Video URL<input name="video_url" type="url" value="${l.video_url || ''}" placeholder="https://vimeo.com/123456789 or https://youtu.be/…">
        <small class="muted">YouTube (unlisted), Vimeo, or a direct .mp4 link. Tip: Vimeo with “Hide from Vimeo” + domain restriction to ${new URL(config.baseUrl).host} keeps videos private.</small></label>
      <div class="row">
        <label>Duration (minutes)<input name="duration_min" type="number" min="0" value="${l.duration_min || ''}"></label>
        <label class="check"><input type="checkbox" name="is_preview" ${l.is_preview ? 'checked' : ''}> Free preview (anyone can watch)</label>
      </div>
      <label>Lesson notes<textarea name="body" rows="12">${l.body || ''}</textarea><small class="muted">Supports **bold**, *italic*, lists, ## headings, \`code\` and [links](https://…).</small></label>
      <button class="btn">${isNew ? 'Add lesson' : 'Save lesson'}</button>
    </form>`;
  }

  r.get('/admin/courses/:id/lessons/new', (ctx) => {
    ctx.requireAdmin();
    const c = one('SELECT * FROM courses WHERE id = ?', int(ctx.params.id));
    if (!c) throw new HttpError(404, 'Course not found.');
    const last = one('SELECT section FROM lessons WHERE course_id = ? ORDER BY position DESC, id DESC LIMIT 1', c.id);
    return adminPage(ctx, 'New lesson', '/admin/courses', html`<p class="eyebrow"><a href="/admin/courses/${c.id}">← ${c.title}</a></p><h1>New lesson</h1>${lessonForm(ctx, { section: last?.section || '' }, c.id)}`);
  });

  r.post('/admin/courses/:id/lessons', (ctx) => {
    ctx.requireAdmin();
    const c = one('SELECT * FROM courses WHERE id = ?', int(ctx.params.id));
    if (!c) throw new HttpError(404, 'Course not found.');
    const b = ctx.body;
    if (!String(b.title || '').trim()) ctx.redirect(`/admin/courses/${c.id}/lessons/new`, ['error', 'Lesson title is required.']);
    const pos = one('SELECT COALESCE(MAX(position), -1) + 1 p FROM lessons WHERE course_id = ?', c.id).p;
    run(`INSERT INTO lessons(course_id, title, section, video_url, body, duration_min, is_preview, position) VALUES(?,?,?,?,?,?,?,?)`,
      c.id, b.title.trim(), (b.section || '').trim(), (b.video_url || '').trim(), b.body || '', int(b.duration_min), check(b.is_preview), pos);
    ctx.redirect(b._another ? `/admin/courses/${c.id}/lessons/new` : `/admin/courses/${c.id}`, ['ok', 'Lesson added.']);
  });

  r.get('/admin/lessons/:id', (ctx) => {
    ctx.requireAdmin();
    const l = one('SELECT l.*, c.title AS course_title, c.slug AS course_slug FROM lessons l JOIN courses c ON c.id = l.course_id WHERE l.id = ?', int(ctx.params.id));
    if (!l) throw new HttpError(404, 'Lesson not found.');
    return adminPage(ctx, l.title, '/admin/courses', html`<p class="eyebrow"><a href="/admin/courses/${l.course_id}">← ${l.course_title}</a></p>
      <div class="section-head"><h1>Edit lesson</h1><a class="btn ghost" target="_blank" href="/courses/${l.course_slug}/lessons/${l.id}">Preview ↗</a></div>
      ${lessonForm(ctx, l, l.course_id)}
      <form method="post" action="/admin/lessons/${l.id}/delete" class="danger-zone" data-confirm="Delete this lesson?">${csrfField(ctx)}<button class="btn ghost danger">Delete lesson</button></form>`);
  });

  r.post('/admin/lessons/:id', (ctx) => {
    ctx.requireAdmin();
    const l = one('SELECT * FROM lessons WHERE id = ?', int(ctx.params.id));
    if (!l) throw new HttpError(404, 'Lesson not found.');
    const b = ctx.body;
    if (!String(b.title || '').trim()) ctx.redirect(`/admin/lessons/${l.id}`, ['error', 'Lesson title is required.']);
    run('UPDATE lessons SET title=?, section=?, video_url=?, body=?, duration_min=?, is_preview=? WHERE id=?',
      b.title.trim(), (b.section || '').trim(), (b.video_url || '').trim(), b.body || '', int(b.duration_min), check(b.is_preview), l.id);
    ctx.redirect(`/admin/courses/${l.course_id}`, ['ok', 'Lesson saved.']);
  });

  r.post('/admin/lessons/:id/delete', (ctx) => {
    ctx.requireAdmin();
    const l = one('SELECT * FROM lessons WHERE id = ?', int(ctx.params.id));
    if (l) run('DELETE FROM lessons WHERE id = ?', l.id);
    ctx.redirect(l ? `/admin/courses/${l.course_id}` : '/admin/courses', ['ok', 'Lesson deleted.']);
  });

  r.post('/admin/lessons/:id/move', (ctx) => {
    ctx.requireAdmin();
    const l = one('SELECT * FROM lessons WHERE id = ?', int(ctx.params.id));
    if (!l) throw new HttpError(404, 'Lesson not found.');
    const list = all('SELECT id FROM lessons WHERE course_id = ? ORDER BY position, id', l.course_id).map((x) => x.id);
    const i = list.indexOf(l.id);
    const j = ctx.body.dir === 'up' ? i - 1 : i + 1;
    if (j >= 0 && j < list.length) {
      [list[i], list[j]] = [list[j], list[i]];
      tx(() => list.forEach((id, pos) => run('UPDATE lessons SET position = ? WHERE id = ?', pos, id)));
    }
    ctx.redirect(`/admin/courses/${l.course_id}`);
  });

  // ---------- Books ----------
  r.get('/admin/books', (ctx) => {
    ctx.requireAdmin();
    const rows = all('SELECT * FROM books ORDER BY position, created_at DESC');
    return adminPage(ctx, 'Books', '/admin/books', html`
      <div class="section-head"><h1>Books</h1><a class="btn" href="/admin/books/new">+ New book</a></div>
      ${rows.length ? html`<table class="table"><thead><tr><th>Title</th><th>File</th><th>Status</th><th>Order</th></tr></thead><tbody>
        ${rows.map((b) => html`<tr><td><a href="/admin/books/${b.id}"><b>${b.title}</b></a><div class="muted small">${b.author}</div></td>
          <td class="small">${b.file_name ? html`PDF · ${fileSize(b.file_size)}${b.pages ? ` · ${b.pages} pp` : ''}` : html`<span class="status error">No file</span>`}</td>
          <td><span class="status ${b.published ? 'ok' : 'muted'}">${b.published ? 'Published' : 'Draft'}</span></td><td>${b.position}</td></tr>`)}
      </tbody></table>` : html`<div class="empty"><p>No books yet.</p><a class="btn" href="/admin/books/new">Upload your first book</a></div>`}`);
  });

  function bookForm(ctx, b) {
    const isNew = !b.id;
    return html`<form method="post" action="${isNew ? '/admin/books' : `/admin/books/${b.id}`}" enctype="multipart/form-data" class="form admin-form">
      ${csrfField(ctx)}
      <label>Title<input name="title" required maxlength="160" value="${b.title || ''}" data-slug-source></label>
      <label>URL slug<input name="slug" maxlength="80" pattern="[a-z0-9\\-]*" value="${b.slug || ''}" data-slug-target></label>
      <label>Author<input name="author" maxlength="120" value="${b.author || ''}"></label>
      <label>Short summary<input name="summary" maxlength="240" value="${b.summary || ''}"></label>
      <label>Description<textarea name="description" rows="7">${b.description || ''}</textarea></label>
      <fieldset><legend>Book file (PDF)</legend>
        ${b.file_name ? html`<p class="small">Current file: <b>${fileSize(b.file_size)}</b>${b.pages ? ` · ${b.pages} pages` : ''} — <a href="/books/${b.slug}/read" target="_blank">open in reader ↗</a></p>` : ''}
        <label>${b.file_name ? 'Replace PDF' : 'Upload PDF'}<input type="file" name="pdf" accept="application/pdf,.pdf" data-show="pdfname"></label>
        <small class="muted" id="pdfname"></small>
        <small class="muted">Max ${Math.round(config.maxUploadBytes / 1048576)} MB. Members read it in the built-in reader; the file is only served to logged-in subscribers.</small>
      </fieldset>
      ${coverFields(b)}
      <div class="row">
        <label>Display order<input name="position" type="number" value="${b.position ?? 0}"></label>
        <label class="check"><input type="checkbox" name="published" ${b.published ? 'checked' : ''}> Published</label>
      </div>
      <button class="btn">${isNew ? 'Create book' : 'Save changes'}</button>
    </form>`;
  }

  function savePdf(file) {
    if (!file) return null;
    if (file.data.slice(0, 5).toString('latin1') !== '%PDF-') throw new HttpError(400, 'That file isn’t a PDF.');
    const name = `${token(16)}.pdf`;
    fs.writeFileSync(path.join(UPLOADS, 'books', name), file.data);
    const pages = (file.data.toString('latin1').match(/\/Type\s*\/Page(?!s)/g) || []).length;
    return { name, size: file.data.length, pages };
  }

  r.get('/admin/books/new', (ctx) => {
    ctx.requireAdmin();
    return adminPage(ctx, 'New book', '/admin/books', html`<p class="eyebrow"><a href="/admin/books">← Books</a></p><h1>New book</h1>${bookForm(ctx, {})}`);
  });

  r.post('/admin/books', (ctx) => {
    ctx.requireAdmin();
    const b = ctx.body;
    if (!String(b.title || '').trim()) ctx.redirect('/admin/books/new', ['error', 'Title is required.']);
    const pdf = savePdf(ctx.files.pdf);
    const cover = coverFromForm(ctx, '');
    const res = run(`INSERT INTO books(slug, title, author, summary, description, cover, file_name, file_size, pages, published, position, created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`,
      uniqueSlug('books', b.slug || b.title), b.title.trim(), (b.author || '').trim(), (b.summary || '').trim(), b.description || '', cover,
      pdf?.name || '', pdf?.size || 0, pdf?.pages || 0, check(b.published), int(b.position), NOW());
    ctx.redirect(`/admin/books/${res.lastInsertRowid}`, ['ok', pdf ? 'Book created.' : 'Book created — remember to upload the PDF.']);
  });

  r.get('/admin/books/:id', (ctx) => {
    ctx.requireAdmin();
    const b = one('SELECT * FROM books WHERE id = ?', int(ctx.params.id));
    if (!b) throw new HttpError(404, 'Book not found.');
    return adminPage(ctx, b.title, '/admin/books', html`<p class="eyebrow"><a href="/admin/books">← Books</a></p>
      <div class="section-head"><h1>${b.title}</h1><a class="btn ghost" href="/books/${b.slug}" target="_blank">View ↗</a></div>
      ${bookForm(ctx, b)}
      <form method="post" action="/admin/books/${b.id}/delete" class="danger-zone" data-confirm="Delete this book and its file?">${csrfField(ctx)}<button class="btn ghost danger">Delete book</button></form>`);
  });

  r.post('/admin/books/:id', (ctx) => {
    ctx.requireAdmin();
    const book = one('SELECT * FROM books WHERE id = ?', int(ctx.params.id));
    if (!book) throw new HttpError(404, 'Book not found.');
    const b = ctx.body;
    if (!String(b.title || '').trim()) ctx.redirect(`/admin/books/${book.id}`, ['error', 'Title is required.']);
    const pdf = savePdf(ctx.files.pdf);
    if (pdf && book.file_name) fs.rm(path.join(UPLOADS, 'books', path.basename(book.file_name)), { force: true }, () => {});
    run(`UPDATE books SET slug=?, title=?, author=?, summary=?, description=?, cover=?, file_name=?, file_size=?, pages=?, published=?, position=? WHERE id=?`,
      uniqueSlug('books', b.slug || b.title, book.id), b.title.trim(), (b.author || '').trim(), (b.summary || '').trim(), b.description || '', coverFromForm(ctx, book.cover),
      pdf?.name || book.file_name, pdf?.size || book.file_size, pdf ? pdf.pages : book.pages, check(b.published), int(b.position), book.id);
    ctx.redirect(`/admin/books/${book.id}`, ['ok', 'Book saved.']);
  });

  r.post('/admin/books/:id/delete', (ctx) => {
    ctx.requireAdmin();
    const b = one('SELECT * FROM books WHERE id = ?', int(ctx.params.id));
    if (b) {
      if (b.file_name) fs.rm(path.join(UPLOADS, 'books', path.basename(b.file_name)), { force: true }, () => {});
      removeCover(b.cover);
      run('DELETE FROM books WHERE id = ?', b.id);
    }
    ctx.redirect('/admin/books', ['ok', 'Book deleted.']);
  });

  // ---------- Members ----------
  r.get('/admin/members', (ctx) => {
    ctx.requireAdmin();
    const q = String(ctx.query.q || '').trim();
    const filter = ctx.query.filter || 'all';
    const now = NOW();
    let rows = all(`SELECT u.*, (SELECT MAX(current_period_end) FROM subscriptions s WHERE s.user_id = u.id AND s.status != 'revoked') AS until,
      (SELECT status FROM subscriptions s WHERE s.user_id = u.id AND s.status != 'revoked' ORDER BY current_period_end DESC LIMIT 1) AS sub_status
      FROM users u WHERE (? = '' OR u.email LIKE ? OR u.name LIKE ?) ORDER BY u.created_at DESC LIMIT 500`, q, `%${q}%`, `%${q}%`);
    const active = (u) => u.role === 'admin' || (u.until && u.until + config.graceMs > now);
    if (filter === 'active') rows = rows.filter(active);
    if (filter === 'none') rows = rows.filter((u) => !active(u));
    return adminPage(ctx, 'Members', '/admin/members', html`
      <div class="section-head"><h1>Members</h1><a class="btn ghost btn-sm" href="/admin/members.csv">Export CSV</a></div>
      <form class="filters" method="get"><input name="q" placeholder="Search name or email" value="${q}">
        <select name="filter">${[['all', 'Everyone'], ['active', 'Has access'], ['none', 'No access']].map(([v, l]) => html`<option value="${v}" ${filter === v ? 'selected' : ''}>${l}</option>`)}</select>
        <button class="btn btn-sm">Filter</button></form>
      <table class="table"><thead><tr><th>Name</th><th>Email</th><th>Access</th><th>Joined</th></tr></thead><tbody>
      ${rows.map((u) => html`<tr><td><a href="/admin/members/${u.id}">${u.name}</a>${u.role === 'admin' ? html` <span class="chip">admin</span>` : ''}</td><td class="small">${u.email}</td>
        <td>${active(u) ? html`<span class="status ok">${u.role === 'admin' ? 'Admin' : `Until ${date(u.until)}`}</span>` : html`<span class="status muted">${u.until ? 'Lapsed' : 'None'}</span>`}${u.sub_status && u.sub_status !== 'active' && active(u) ? html` <span class="muted small">${u.sub_status}</span>` : ''}</td>
        <td class="muted small">${date(u.created_at)}</td></tr>`)}
      </tbody></table>
      ${rows.length ? '' : html`<p class="muted">No members match.</p>`}`);
  });

  r.get('/admin/members.csv', (ctx) => {
    ctx.requireAdmin();
    const rows = all(`SELECT u.name, u.email, u.role, u.created_at, (SELECT MAX(current_period_end) FROM subscriptions s WHERE s.user_id = u.id AND s.status != 'revoked') AS until FROM users u ORDER BY u.created_at`);
    const q = (v) => `"${String(v ?? '').replace(/"/g, '""').replace(/^([=+\-@])/, "'$1")}"`;
    const csv = ['name,email,role,joined,access_until', ...rows.map((u) => [u.name, u.email, u.role, new Date(u.created_at).toISOString().slice(0, 10), u.until ? new Date(u.until).toISOString().slice(0, 10) : ''].map(q).join(','))].join('\n');
    ctx.res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="members.csv"', 'Cache-Control': 'no-store' });
    ctx.res.end(csv);
    return null;
  });

  r.get('/admin/members/:id', (ctx) => {
    ctx.requireAdmin();
    const u = one('SELECT * FROM users WHERE id = ?', int(ctx.params.id));
    if (!u) throw new HttpError(404, 'Member not found.');
    const subs = all('SELECT * FROM subscriptions WHERE user_id = ? ORDER BY id DESC', u.id);
    const pays = billing.paymentsFor(u.id);
    const progress = all(`SELECT c.title, COUNT(p.lesson_id) done, (SELECT COUNT(*) FROM lessons WHERE course_id = c.id) total
      FROM progress p JOIN lessons l ON l.id = p.lesson_id JOIN courses c ON c.id = l.course_id WHERE p.user_id = ? GROUP BY c.id`, u.id);
    return adminPage(ctx, u.name, '/admin/members', html`<p class="eyebrow"><a href="/admin/members">← Members</a></p>
      <h1>${u.name}</h1><p class="muted">${u.email} · joined ${date(u.created_at)} · ${billing.hasAccess(u) ? 'has access' : 'no access'}</p>
      <div class="two-col">
        <div class="panel"><h2>Subscriptions</h2>
          ${subs.length ? html`<table class="table"><thead><tr><th>Source</th><th>Status</th><th>Paid through</th></tr></thead><tbody>
            ${subs.map((s) => html`<tr><td>${s.source}${s.subscription_code ? html`<div class="mono small muted">${s.subscription_code}</div>` : ''}${s.note ? html`<div class="small muted">${s.note}</div>` : ''}</td><td>${s.status}</td><td>${date(s.current_period_end)}</td></tr>`)}
          </tbody></table>` : html`<p class="muted">None.</p>`}
          <form method="post" action="/admin/members/${u.id}/grant" class="form row-form">${csrfField(ctx)}
            <label>Give free access for<select name="days"><option value="7">7 days</option><option value="30" selected>30 days</option><option value="90">90 days</option><option value="365">1 year</option><option value="36500">Lifetime</option></select></label>
            <input name="note" placeholder="Note (optional)" maxlength="120"><button class="btn btn-sm">Grant</button></form>
          <div class="actions">
            ${u.paystack_customer_id && config.paystackSecret ? html`<form method="post" action="/admin/members/${u.id}/sync" class="inline">${csrfField(ctx)}<button class="btn ghost btn-sm">Re-sync from Paystack</button></form>` : ''}
            ${subs.length ? html`<form method="post" action="/admin/members/${u.id}/revoke" class="inline" data-confirm="Remove this member’s access now? (This doesn’t cancel their Paystack billing.)">${csrfField(ctx)}<button class="btn ghost danger btn-sm">Revoke access</button></form>` : ''}
          </div>
        </div>
        <div class="panel"><h2>Payments</h2>
          ${pays.length ? html`<table class="table"><tbody>${pays.map((p) => html`<tr><td>${date(p.paid_at)}</td><td>${money(p.amount, p.currency)}</td><td class="mono small">${p.reference}</td></tr>`)}</tbody></table>` : html`<p class="muted">None.</p>`}
          <h2>Progress</h2>
          ${progress.length ? html`<ul class="plain">${progress.map((p) => html`<li>${p.title} — ${p.done}/${p.total}</li>`)}</ul>` : html`<p class="muted">Hasn’t completed any lessons yet.</p>`}
          <h2>Role</h2>
          <form method="post" action="/admin/members/${u.id}/role" class="inline" data-confirm="Change this person’s role?">${csrfField(ctx)}
            <input type="hidden" name="role" value="${u.role === 'admin' ? 'member' : 'admin'}">
            <button class="btn ghost btn-sm" ${u.id === ctx.user.id ? 'disabled' : ''}>${u.role === 'admin' ? 'Remove admin rights' : 'Make admin'}</button></form>
        </div>
      </div>`);
  });

  r.post('/admin/members/:id/grant', (ctx) => {
    ctx.requireAdmin();
    const days = Math.min(36500, Math.max(1, int(ctx.body.days, 30)));
    billing.grantManual(int(ctx.params.id), days, String(ctx.body.note || '').slice(0, 120) || `Granted by ${ctx.user.name}`);
    ctx.redirect(`/admin/members/${int(ctx.params.id)}`, ['ok', `Access granted for ${days >= 36500 ? 'life' : `${days} days`}.`]);
  });
  r.post('/admin/members/:id/revoke', (ctx) => {
    ctx.requireAdmin();
    billing.revokeAll(int(ctx.params.id));
    ctx.redirect(`/admin/members/${int(ctx.params.id)}`, ['ok', 'Access revoked.']);
  });
  r.post('/admin/members/:id/sync', async (ctx) => {
    ctx.requireAdmin();
    const u = one('SELECT * FROM users WHERE id = ?', int(ctx.params.id));
    if (u) await billing.syncFromPaystack(u, { force: true });
    ctx.redirect(`/admin/members/${int(ctx.params.id)}`, ['ok', 'Synced with Paystack.']);
  });
  r.post('/admin/members/:id/role', (ctx) => {
    ctx.requireAdmin();
    const id = int(ctx.params.id);
    if (id === ctx.user.id) ctx.redirect(`/admin/members/${id}`, ['error', 'You can’t change your own role.']);
    run('UPDATE users SET role = ? WHERE id = ?', ctx.body.role === 'admin' ? 'admin' : 'member', id);
    ctx.redirect(`/admin/members/${id}`, ['ok', 'Role updated.']);
  });

  // ---------- Payments ----------
  r.get('/admin/payments', (ctx) => {
    ctx.requireAdmin();
    const rows = all('SELECT p.*, u.name, u.email FROM payments p LEFT JOIN users u ON u.id = p.user_id ORDER BY paid_at DESC LIMIT 300');
    const total = rows.reduce((a, p) => a + (p.status === 'success' ? p.amount : 0), 0);
    return adminPage(ctx, 'Payments', '/admin/payments', html`<h1>Payments</h1>
      <p class="muted">Showing the latest ${rows.length} · ${money(total)} total. Full records live in your Paystack dashboard.</p>
      <table class="table"><thead><tr><th>Date</th><th>Member</th><th>Amount</th><th>Channel</th><th>Reference</th></tr></thead><tbody>
      ${rows.map((p) => html`<tr><td>${date(p.paid_at)}</td><td>${p.user_id ? html`<a href="/admin/members/${p.user_id}">${p.name}</a>` : '—'}</td><td>${money(p.amount, p.currency)}</td><td class="small">${p.channel || ''}</td><td class="mono small">${p.reference}</td></tr>`)}
      </tbody></table>`);
  });

  // ---------- Settings ----------
  r.get('/admin/settings', (ctx) => {
    ctx.requireAdmin();
    const s = ctx.settings;
    return adminPage(ctx, 'Settings', '/admin/settings', html`<h1>Settings</h1>
      <div class="two-col">
        <div class="panel"><h2>Pricing</h2>
          <p class="muted small">Current plan: <b>${s.plan_name}</b> — ${Number(s.price_kobo) ? html`<b>${money(s.price_kobo)}</b>/month` : 'not set'}${s.plan_code ? html` · <span class="mono">${s.plan_code}</span>` : ''}</p>
          <form method="post" action="/admin/settings/price" class="form">${csrfField(ctx)}
            <label>Plan name<input name="plan_name" required maxlength="60" value="${s.plan_name}"></label>
            <label>Monthly price (${config.currency})<input name="price" type="number" min="100" step="1" required value="${Number(s.price_kobo) ? Number(s.price_kobo) / 100 : ''}" placeholder="e.g. 5000"></label>
            <small class="muted">Saving creates a new monthly plan on Paystack. Existing subscribers stay on the price they signed up at; new subscribers get this one.</small>
            <button class="btn">Save price</button>
          </form>
        </div>
        <div class="panel"><h2>Site</h2>
          <form method="post" action="/admin/settings" class="form">${csrfField(ctx)}
            <label>Site name<input name="site_name" required maxlength="60" value="${s.site_name}"></label>
            <label>Tagline (homepage headline)<input name="tagline" maxlength="120" value="${s.tagline}"></label>
            <label>Homepage intro<textarea name="hero_text" rows="3" maxlength="400">${s.hero_text}</textarea></label>
            <label>Support email<input name="support_email" type="email" value="${s.support_email}"></label>
            <button class="btn">Save</button>
          </form>
        </div>
      </div>
      <div class="panel"><h2>Paystack connection</h2>
        <dl class="kv">
          <dt>Secret key</dt><dd>${config.paystackSecret ? html`<span class="status ok">Set</span> (${config.paystackSecret.startsWith('sk_live') ? 'live' : 'test'} mode)` : html`<span class="status error">Missing</span>${config.devBilling ? ' — dev mode: checkout is simulated' : ''}`}</dd>
          <dt>Webhook URL</dt><dd class="mono">${config.baseUrl}/paystack/webhook</dd>
          <dt>Callback URL</dt><dd class="mono">${config.baseUrl}/billing/callback</dd>
          <dt>Last webhook</dt><dd>${(() => { const w = one('SELECT event, received_at FROM webhook_events ORDER BY id DESC LIMIT 1'); return w ? `${w.event} · ${date(w.received_at)}` : 'None received yet'; })()}</dd>
        </dl>
      </div>`);
  });

  r.post('/admin/settings', (ctx) => {
    ctx.requireAdmin();
    const b = ctx.body;
    setSetting('site_name', String(b.site_name || 'Beliyona Learn').trim().slice(0, 60));
    setSetting('tagline', String(b.tagline || '').trim().slice(0, 120));
    setSetting('hero_text', String(b.hero_text || '').trim().slice(0, 400));
    setSetting('support_email', String(b.support_email || '').trim().slice(0, 120));
    ctx.redirect('/admin/settings', ['ok', 'Settings saved.']);
  });

  r.post('/admin/settings/price', async (ctx) => {
    ctx.requireAdmin();
    const naira = Number(ctx.body.price);
    const name = String(ctx.body.plan_name || 'All-Access Monthly').trim().slice(0, 60);
    if (!Number.isFinite(naira) || naira < 100) ctx.redirect('/admin/settings', ['error', `Enter a price of at least 100 ${config.currency}.`]);
    const kobo = Math.round(naira * 100);
    let planCode = 'PLN_dev';
    if (config.paystackSecret) {
      try {
        const plan = await paystack.createPlan({ name, amount: kobo, interval: 'monthly' });
        planCode = plan.plan_code;
      } catch (e) {
        ctx.redirect('/admin/settings', ['error', `Paystack rejected the plan: ${e.message}`]);
      }
    } else if (!config.devBilling) {
      ctx.redirect('/admin/settings', ['error', 'Add PAYSTACK_SECRET_KEY to your server before setting a price.']);
    }
    setSetting('plan_name', name);
    setSetting('price_kobo', kobo);
    setSetting('plan_code', planCode);
    ctx.redirect('/admin/settings', ['ok', `Price set to ${money(kobo)}/month${config.paystackSecret ? ` (Paystack plan ${planCode})` : ' (dev mode)'}.`]);
  });
};
