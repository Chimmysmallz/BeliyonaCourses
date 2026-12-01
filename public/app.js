// Small progressive enhancements (no inline scripts, so the CSP stays strict).
document.addEventListener('submit', (e) => {
  const msg = e.target.dataset && e.target.dataset.confirm;
  if (msg && !window.confirm(msg)) e.preventDefault();
});

// Auto-fill slug from title on admin forms until the slug is edited by hand.
const title = document.querySelector('[data-slug-source]');
const slug = document.querySelector('[data-slug-target]');
if (title && slug && !slug.value) {
  let touched = false;
  slug.addEventListener('input', () => { touched = true; });
  title.addEventListener('input', () => {
    if (touched) return;
    slug.value = title.value.toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '')
      .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80);
  });
}

// Show chosen file names on upload inputs.
document.querySelectorAll('input[type=file][data-show]').forEach((input) => {
  input.addEventListener('change', () => {
    const out = document.getElementById(input.dataset.show);
    if (out) out.textContent = input.files[0] ? `${input.files[0].name} (${(input.files[0].size / 1048576).toFixed(1)} MB)` : '';
  });
});
