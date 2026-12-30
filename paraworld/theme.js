// Runs before the first paint: same light/dark choice as the newspaper.
try {
  const theme = localStorage.getItem('paranews-theme');
  if (theme === 'dark' || theme === 'light') document.documentElement.dataset.theme = theme;
} catch {}
