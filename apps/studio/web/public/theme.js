// Runs before the page paints, so a saved theme never flashes the other one first.
// It is a separate file because the page's security rules refuse inline scripts.
try {
  var theme = localStorage.getItem('theme');
  if (theme === 'light' || theme === 'dark') document.documentElement.dataset.theme = theme;
} catch {
  // Storage can be blocked. The page then follows the system setting.
}
