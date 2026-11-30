// Loaded in <head> so the theme applies before first paint.
(() => {
  const KEY = 'z_theme';
  const root = document.documentElement;
  const saved = () => {
    try {
      const t = localStorage.getItem(KEY);
      return t === 'dark' || t === 'light' ? t : null;
    } catch { return null; }
  };
  const apply = (t) => {
    root.dataset.theme = t;
    const b = document.getElementById('themeBtn');
    if (b) {
      const isDark = t === 'dark';
      b.setAttribute('aria-label', isDark ? 'Ativar tema claro' : 'Ativar tema escuro');
      b.setAttribute('aria-pressed', String(isDark));
    }
  };
  // Light is the design's default; dark only after the visitor picks it.
  const resolve = () => apply(saved() || 'light');

  resolve();
  document.addEventListener('DOMContentLoaded', () => {
    resolve();
    document.getElementById('themeBtn').addEventListener('click', () => {
      const next = root.dataset.theme === 'dark' ? 'light' : 'dark';
      try { localStorage.setItem(KEY, next); } catch { /* private mode */ }
      apply(next);
    });
  });
})();
