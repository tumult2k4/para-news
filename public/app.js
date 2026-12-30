// Pages are rendered on the server; this script only adds conveniences on top.

const THEME_KEY = 'paranews-theme';

document.getElementById('theme-toggle')?.addEventListener('click', () => {
  const root = document.documentElement;
  const dark = root.dataset.theme ? root.dataset.theme === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches;
  root.dataset.theme = dark ? 'light' : 'dark';
  try {
    localStorage.setItem(THEME_KEY, root.dataset.theme);
  } catch {}
});

// The edition picker holds each edition's URL.
document.getElementById('edition-select')?.addEventListener('change', (e) => {
  location.href = e.target.value;
});

// Archive filters: dropdowns apply at once, and empty fields stay out of the URL.
const filters = document.querySelector('form.filters');
if (filters) {
  filters.querySelectorAll('select').forEach((select) => select.addEventListener('change', () => filters.requestSubmit()));
  filters.addEventListener('submit', () => {
    for (const field of filters.elements) {
      if (field.name && (!field.value || (field.name === 'sort' && field.value === 'newest'))) field.disabled = true;
    }
  });
}

// Tell the paper that a browser ran this page and, once, that somebody touched it. No cookies, no ids of
// our own, nothing about the device: only yes/no, how far the page was scrolled and how long it was open.
const page = document.body.dataset.page;
if (page && navigator.sendBeacon && !navigator.globalPrivacyControl && navigator.doNotTrack !== '1') {
  const opened = Date.now();
  let touched = false;
  let scrolled = 0;
  const report = (extra) => navigator.sendBeacon('/signal', JSON.stringify({ t: page, w: navigator.webdriver === true, ...extra }));
  const touch = (e) => {
    if (touched || !e.isTrusted) return;
    touched = true;
    report({ i: true });
  };
  for (const type of ['pointermove', 'pointerdown', 'touchstart', 'keydown', 'wheel']) addEventListener(type, touch, { passive: true });
  addEventListener('scroll', () => {
    const height = document.documentElement.scrollHeight - innerHeight;
    scrolled = Math.max(scrolled, height > 0 ? Math.min(100, Math.round((scrollY / height) * 100)) : 100);
  }, { passive: true });
  report({});
  addEventListener('pagehide', () => report({ i: touched, d: Math.round((Date.now() - opened) / 1000), s: scrolled }), { once: true });
}
