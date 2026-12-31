// Loaded before the page is drawn, so the right colours show from the start.
var Theme = (function () {
  var system = matchMedia('(prefers-color-scheme: dark)');
  function get() {
    try { return localStorage.getItem('theme') || 'system'; } catch (e) { return 'system'; }
  }
  function apply() {
    var choice = get(), dark = choice === 'dark' || (choice === 'system' && system.matches);
    document.documentElement.dataset.theme = dark ? 'dark' : 'light';
    document.querySelector('meta[name=theme-color]').content = dark ? '#0f1621' : '#f6f8fb';
  }
  function set(choice) { localStorage.setItem('theme', choice); apply(); }
  system.addEventListener('change', apply);
  apply();
  return { get: get, set: set };
})();
