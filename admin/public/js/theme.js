(function () {
  var root = document.documentElement;
  var theme = 'light';
  try {
    if (localStorage.getItem('origin_admin_theme') === 'dark') theme = 'dark';
    if (localStorage.getItem('origin_admin_sidebar') === 'collapsed') root.classList.add('origin-sidebar-collapsed');
  } catch {
    theme = 'light';
  }
  root.setAttribute('data-bs-theme', theme);
})();
