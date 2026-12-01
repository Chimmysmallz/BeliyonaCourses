// In-browser PDF reader (pdf.js). Works on Android/iOS where inline PDFs don't.
import * as pdfjsLib from '/static/vendor/pdfjs/pdf.min.mjs';

pdfjsLib.GlobalWorkerOptions.workerSrc = '/static/vendor/pdfjs/pdf.worker.min.mjs';

const root = document.getElementById('reader');
const pagesEl = document.getElementById('pages');
const pageNum = document.getElementById('pageNum');
const pageCount = document.getElementById('pageCount');
const key = root.dataset.key;

const store = {
  get(k) { try { return JSON.parse(localStorage.getItem(k) || 'null'); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* storage unavailable */ } },
};

const saved = store.get(key) || {};
let zoom = saved.zoom || 1;
let pdf;
let pageEls = [];
const rendered = new Map();

function baseWidth() { return Math.min(pagesEl.clientWidth - 16, 900); }

async function renderPage(n) {
  const el = pageEls[n - 1];
  const want = `${zoom}:${baseWidth()}`;
  if (!el || rendered.get(n) === want) return;
  rendered.set(n, want);
  const page = await pdf.getPage(n);
  const vp1 = page.getViewport({ scale: 1 });
  const cssScale = (baseWidth() / vp1.width) * zoom;
  const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
  const vp = page.getViewport({ scale: cssScale * dpr });
  const canvas = document.createElement('canvas');
  canvas.width = Math.floor(vp.width);
  canvas.height = Math.floor(vp.height);
  canvas.style.width = `${Math.floor(vp.width / dpr)}px`;
  canvas.style.height = `${Math.floor(vp.height / dpr)}px`;
  await page.render({ canvasContext: canvas.getContext('2d'), viewport: vp, canvas }).promise;
  el.style.width = canvas.style.width;
  el.style.height = canvas.style.height;
  el.replaceChildren(canvas);
}

function sizePlaceholders(ratio) {
  const w = baseWidth() * zoom;
  pageEls.forEach((el) => {
    if (!el.firstChild || el.dataset.ratio) { el.style.width = `${w}px`; el.style.height = `${w * ratio}px`; el.dataset.ratio = ratio; }
  });
}

let current = 1;
const io = new IntersectionObserver((entries) => {
  for (const e of entries) {
    if (!e.isIntersecting) continue;
    const n = Number(e.target.dataset.page);
    renderPage(n).catch(console.error);
    renderPage(n + 1).catch(() => {});
  }
}, { root: pagesEl, rootMargin: '600px 0px' });

const track = new IntersectionObserver((entries) => {
  for (const e of entries) {
    if (e.isIntersecting && e.intersectionRatio > 0.4) {
      current = Number(e.target.dataset.page);
      pageNum.value = current;
      store.set(key, { page: current, zoom });
    }
  }
}, { root: pagesEl, threshold: [0.4] });

function goTo(n, smooth = true) {
  n = Math.max(1, Math.min(pdf.numPages, n));
  pageEls[n - 1].scrollIntoView({ behavior: smooth ? 'smooth' : 'auto', block: 'start' });
}

async function rerender() {
  rendered.clear();
  const first = await pdf.getPage(1);
  const vp = first.getViewport({ scale: 1 });
  pageEls.forEach((el) => el.replaceChildren());
  sizePlaceholders(vp.height / vp.width);
  goTo(current, false);
}

async function open() {
  try {
    pdf = await pdfjsLib.getDocument({
      url: root.dataset.src,
      withCredentials: true,
      disableRange: true,
      disableStream: true,
      isEvalSupported: false,
      wasmUrl: '/static/vendor/pdfjs/wasm/',
      standardFontDataUrl: '/static/vendor/pdfjs/standard_fonts/',
      cMapUrl: '/static/vendor/pdfjs/cmaps/',
      cMapPacked: true,
    }).promise;
  } catch (e) {
    console.error(e);
    pagesEl.innerHTML = '<p class="muted center pad-lg">Sorry — this book couldn’t be opened. Refresh to try again.</p>';
    return;
  }
  document.getElementById('loading')?.remove();
  pageCount.textContent = pdf.numPages;
  pageNum.max = pdf.numPages;
  const first = await pdf.getPage(1);
  const vp = first.getViewport({ scale: 1 });
  for (let i = 1; i <= pdf.numPages; i++) {
    const el = document.createElement('div');
    el.className = 'page';
    el.dataset.page = i;
    pagesEl.appendChild(el);
    pageEls.push(el);
    io.observe(el);
    track.observe(el);
  }
  sizePlaceholders(vp.height / vp.width);
  if (saved.page > 1) { current = saved.page; requestAnimationFrame(() => goTo(saved.page, false)); }
}

root.addEventListener('click', (e) => {
  const act = e.target.closest('button')?.dataset.act;
  if (!act || !pdf) return;
  if (act === 'prev') goTo(current - 1);
  if (act === 'next') goTo(current + 1);
  if (act === 'zoomin') { zoom = Math.min(3, +(zoom + 0.25).toFixed(2)); rerender(); }
  if (act === 'zoomout') { zoom = Math.max(0.5, +(zoom - 0.25).toFixed(2)); rerender(); }
  store.set(key, { page: current, zoom });
});
pageNum.addEventListener('change', () => pdf && goTo(Number(pageNum.value) || 1));
document.addEventListener('keydown', (e) => {
  if (!pdf || e.target.tagName === 'INPUT') return;
  if (e.key === 'ArrowRight' || e.key === 'PageDown') { e.preventDefault(); goTo(current + 1); }
  if (e.key === 'ArrowLeft' || e.key === 'PageUp') { e.preventDefault(); goTo(current - 1); }
});
document.addEventListener('contextmenu', (e) => { if (e.target.tagName === 'CANVAS') e.preventDefault(); });
let rt;
window.addEventListener('resize', () => { clearTimeout(rt); rt = setTimeout(() => pdf && rerender(), 250); });

open();
