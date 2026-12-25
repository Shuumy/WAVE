// Mirror the last appearance choice before the first paint of the static pages.
try {
  const root = document.documentElement;
  root.dataset.theme = localStorage.getItem('wave.theme') === 'light' ? 'light' : 'dark';
  root.dataset.type = localStorage.getItem('wave.type') === 'large' ? 'large' : 'normal';
  document.querySelector('meta[name="theme-color"]').content = root.dataset.theme === 'light' ? '#f8f8fa' : '#0e0f12';
} catch { /* Private browsing may disable storage. */ }
