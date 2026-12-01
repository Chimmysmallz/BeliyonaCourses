'use strict';
const config = require('../config');
const { one, all } = require('../db');
const { HttpError } = require('../http');
const { hasAccess } = require('../billing');
const { html, money, markdown, courseCard, bookCard, coverEl, csrfField, fileSize } = require('../views');

const publishedCourses = () => all(`SELECT c.*, (SELECT COUNT(*) FROM lessons l WHERE l.course_id = c.id) AS lesson_count
  FROM courses c WHERE published = 1 ORDER BY position, created_at DESC`);
const publishedBooks = () => all('SELECT * FROM books WHERE published = 1 ORDER BY position, created_at DESC');

function subscribeCta(ctx, label = 'Subscribe now') {
  const s = ctx.settings;
  if (ctx.user && hasAccess(ctx.user)) return html`<a class="btn" href="/dashboard">Go to my learning</a>`;
  if (!Number(s.price_kobo)) return html`<a class="btn" href="/signup">Create your account</a>`;
  if (!ctx.user) return html`<a class="btn" href="/signup?next=/pricing">${label}</a>`;
  return html`<form method="post" action="/billing/subscribe" class="inline">${csrfField(ctx)}<button class="btn">${label}</button></form>`;
}

function pricingCard(ctx) {
  const s = ctx.settings;
  const price = Number(s.price_kobo);
  const nCourses = one('SELECT COUNT(*) n FROM courses WHERE published = 1').n;
  const nBooks = one('SELECT COUNT(*) n FROM books WHERE published = 1').n;
  return html`<div class="price-card">
    <p class="eyebrow">${s.plan_name}</p>
    <div class="price">${price ? html`${money(price)}<small>/month</small>` : html`<span class="muted">Price set soon</span>`}</div>
    <ul class="ticks">
      <li>All ${nCourses || ''} course${nCourses === 1 ? '' : 's'}, every lesson</li>
      <li>All ${nBooks || ''} book${nBooks === 1 ? '' : 's'}, read on any device</li>
      <li>New courses and books as they're released</li>
      <li>Track your progress and pick up where you left off</li>
      <li>Cancel anytime — keep access until your month ends</li>
    </ul>
    ${subscribeCta(ctx)}
    <p class="fine muted">Billed monthly in ${config.currency} through Paystack — card, bank transfer or USSD.</p>
  </div>`;
}

module.exports = (r) => {
  r.get('/', (ctx) => {
    const s = ctx.settings;
    const courses = publishedCourses();
    const books = publishedBooks();
    return ctx.page(null, html`
<section class="hero">
  <div class="wrap hero-grid">
    <div>
      <p class="eyebrow">All-access learning</p>
      <h1>${s.tagline}</h1>
      <p class="lede">${s.hero_text}</p>
      <div class="actions">${subscribeCta(ctx, 'Get full access')}<a class="btn ghost" href="/courses">Browse the library</a></div>
      ${Number(s.price_kobo) ? html`<p class="muted small">${money(s.price_kobo)}/month · cancel anytime</p>` : ''}
    </div>
    <div class="hero-stack" aria-hidden="true">
      ${[...courses.slice(0, 2), ...books.slice(0, 1)].map((it, i) => html`<div class="stack-item s${i}">${coverEl(it, it.file_name !== undefined ? 'book' : 'course')}</div>`)}
      ${courses.length + books.length === 0 ? html`<div class="stack-item s0"><div class="cover-fallback course" style="--h:20"><span>Courses</span></div></div><div class="stack-item s1"><div class="cover-fallback book" style="--h:200"><span>Books</span></div></div>` : ''}
    </div>
  </div>
</section>

<section class="wrap strip">
  <div><b>Learn at your pace</b><span>Short video lessons with notes you can come back to.</span></div>
  <div><b>Read anywhere</b><span>Books open right in your browser — phone, tablet or laptop.</span></div>
  <div><b>One price</b><span>Everything in the library, for one monthly subscription.</span></div>
</section>

${courses.length ? html`<section class="wrap section">
  <div class="section-head"><h2>Courses</h2><a href="/courses">See all →</a></div>
  <div class="grid">${courses.slice(0, 6).map(courseCard)}</div>
</section>` : ''}

${books.length ? html`<section class="wrap section">
  <div class="section-head"><h2>Books</h2><a href="/books">See all →</a></div>
  <div class="grid books">${books.slice(0, 8).map(bookCard)}</div>
</section>` : ''}

<section class="wrap section pricing-band" id="pricing">
  <div><h2>One subscription. The whole library.</h2><p class="muted">No per-course fees, no surprises. Subscribe, learn, and cancel whenever you like.</p></div>
  ${pricingCard(ctx)}
</section>

<section class="wrap section narrow faq">
  <h2>Questions</h2>
  <details><summary>What do I get when I subscribe?</summary><p>Instant access to every course and every book on ${s.site_name}, including anything new added while you're subscribed.</p></details>
  <details><summary>How do I pay?</summary><p>Payments go through Paystack, so you can use a debit/credit card, bank transfer or USSD. Your card is charged automatically each month.</p></details>
  <details><summary>Can I cancel?</summary><p>Yes — from your Account page, at any time. You keep access until the end of the month you've paid for.</p></details>
  <details><summary>Can I download the books?</summary><p>Books are read in the built-in reader on any device while your subscription is active.</p></details>
  <details><summary>I need help</summary><p>Email <a href="mailto:${s.support_email}">${s.support_email}</a> and we'll sort it out.</p></details>
</section>`);
  });

  r.get('/pricing', (ctx) => ctx.page('Pricing', html`<section class="wrap narrow center pad-lg">
    <p class="eyebrow">Pricing</p><h1>Simple, all-access pricing</h1>
    <p class="lede">One plan. Every course and every book.</p></section>
    <section class="wrap narrow pad-b">${pricingCard(ctx)}</section>`));

  r.get('/courses', (ctx) => {
    const courses = publishedCourses();
    return ctx.page('Courses', html`<section class="wrap pad-lg">
      <p class="eyebrow">Library</p><h1>Courses</h1>
      ${courses.length ? html`<div class="grid">${courses.map(courseCard)}</div>` : html`<p class="muted">New courses are on the way.</p>`}
    </section>`);
  });

  r.get('/courses/:slug', (ctx) => {
    const c = one('SELECT * FROM courses WHERE slug = ?', ctx.params.slug);
    if (!c || (!c.published && ctx.user?.role !== 'admin')) throw new HttpError(404, "That course doesn't exist.");
    const lessons = all('SELECT id, title, section, duration_min, is_preview FROM lessons WHERE course_id = ? ORDER BY position, id', c.id);
    const access = hasAccess(ctx.user);
    const done = ctx.user ? new Set(all('SELECT lesson_id FROM progress WHERE user_id = ?', ctx.user.id).map((x) => x.lesson_id)) : new Set();
    const resume = ctx.user ? one('SELECT lesson_id FROM last_seen WHERE user_id = ? AND course_id = ?', ctx.user.id, c.id) : null;
    const firstId = resume?.lesson_id || lessons[0]?.id;
    const totalMin = lessons.reduce((a, l) => a + l.duration_min, 0);
    let lastSection = null;
    return ctx.page(c.title, html`<section class="course-hero">
      <div class="wrap course-hero-grid">
        <div>
          <p class="eyebrow"><a href="/courses">Courses</a>${c.level ? html` · ${c.level}` : ''}</p>
          <h1>${c.title}</h1>
          <p class="lede">${c.summary}</p>
          <p class="muted small">${lessons.length} lessons${totalMin ? html` · about ${totalMin >= 60 ? `${Math.floor(totalMin / 60)}h ${totalMin % 60}m` : `${totalMin} min`}` : ''}${done.size && lessons.length ? html` · ${lessons.filter((l) => done.has(l.id)).length} completed` : ''}</p>
          <div class="actions">
            ${access && firstId ? html`<a class="btn" href="/courses/${c.slug}/lessons/${firstId}">${resume ? 'Continue course' : 'Start course'}</a>` : subscribeCta(ctx, 'Subscribe to start')}
            ${!access && lessons.some((l) => l.is_preview) ? html`<a class="btn ghost" href="/courses/${c.slug}/lessons/${lessons.find((l) => l.is_preview).id}">Watch a free lesson</a>` : ''}
          </div>
        </div>
        <div class="course-cover">${coverEl(c, 'course')}</div>
      </div>
    </section>
    <section class="wrap course-body">
      <div class="prose">${c.description ? markdown(c.description) : ''}</div>
      <aside class="curriculum">
        <h3>Curriculum</h3>
        <ol class="lesson-list">
          ${lessons.map((l) => {
            const head = l.section && l.section !== lastSection ? html`<li class="section-label">${l.section}</li>` : '';
            lastSection = l.section || lastSection;
            const open = access || l.is_preview;
            return html`${head}<li class="${done.has(l.id) ? 'done' : ''}">
              ${open ? html`<a href="/courses/${c.slug}/lessons/${l.id}">${l.title}</a>` : html`<span>${l.title}</span>`}
              <span class="li-meta">${l.is_preview && !access ? html`<em class="chip">Free</em>` : ''}${!open ? html`<span class="lock" title="Subscribers only">🔒</span>` : ''}${l.duration_min ? html`${l.duration_min}m` : ''}</span>
            </li>`;
          })}
        </ol>
        ${lessons.length ? '' : html`<p class="muted">Lessons coming shortly.</p>`}
      </aside>
    </section>`);
  });

  r.get('/books', (ctx) => {
    const books = publishedBooks();
    return ctx.page('Books', html`<section class="wrap pad-lg">
      <p class="eyebrow">Library</p><h1>Books</h1>
      ${books.length ? html`<div class="grid books">${books.map(bookCard)}</div>` : html`<p class="muted">New books are on the way.</p>`}
    </section>`);
  });

  r.get('/books/:slug', (ctx) => {
    const b = one('SELECT * FROM books WHERE slug = ?', ctx.params.slug);
    if (!b || (!b.published && ctx.user?.role !== 'admin')) throw new HttpError(404, "That book doesn't exist.");
    const access = hasAccess(ctx.user);
    return ctx.page(b.title, html`<section class="wrap book-detail pad-lg">
      <div class="book-cover">${coverEl(b, 'book')}</div>
      <div>
        <p class="eyebrow"><a href="/books">Books</a></p>
        <h1>${b.title}</h1>
        ${b.author ? html`<p class="muted">by ${b.author}</p>` : ''}
        <p class="lede">${b.summary}</p>
        <p class="muted small">${b.pages ? `${b.pages} pages · ` : ''}${b.file_size ? `PDF, ${fileSize(b.file_size)}` : ''}</p>
        <div class="actions">${access ? (b.file_name ? html`<a class="btn" href="/books/${b.slug}/read">Read now</a>` : html`<span class="muted">The file for this book is being prepared.</span>`) : subscribeCta(ctx, 'Subscribe to read')}</div>
        <div class="prose">${markdown(b.description)}</div>
      </div>
    </section>`);
  });
};
