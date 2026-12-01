(function () {
  try {
    var pref = localStorage.getItem('peerdrop-theme');
    var dark =
      pref === 'dark' ||
      (pref !== 'light' &&
        window.matchMedia &&
        window.matchMedia('(prefers-color-scheme: dark)').matches);
    var theme = dark ? 'dark' : 'light';
    document.documentElement.setAttribute('data-theme', theme);
    var meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', dark ? '#0b1120' : '#f8fafc');
    var lang = localStorage.getItem('peerdrop-locale');
    if (lang === 'en' || lang === 'vi') {
      document.documentElement.lang = lang;
    }
  } catch {
    // Ignore storage unavailability
  }
})();
