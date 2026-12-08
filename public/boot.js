// Runs before first paint on every BYTE page: applies the saved theme colours,
// Liquid Glass and background mode, so nothing flashes on load.
(function () {
  var root = document.documentElement;
  function rgb(hex) {
    var n = parseInt(String(hex || '#4d96ff').slice(1), 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  }
  function mix(a, b, t) { return [0, 1, 2].map(function (i) { return Math.round(a[i] + (b[i] - a[i]) * t); }); }
  // Colours for one theme. Kept in one place so every page derives them the same way.
  function themeVars(t) {
    var light = t.mode === 'light', a = rgb(t.accent), a2 = rgb(t.accent2);
    var base = light ? [247, 249, 252] : mix([3, 6, 14], a, 0.07);
    var tint = light ? [40, 52, 74] : mix(a, [255, 255, 255], 0.55);
    return {
      '--accent': t.accent, '--accent2': t.accent2,
      '--accent-rgb': a.join(' '), '--accent2-rgb': a2.join(' '),
      '--tint-rgb': tint.join(' '), '--base-rgb': base.join(' '),
      '--poster': 'url("/theme/' + t.id + '/poster.jpg")', '--soft': 'url("/theme/' + t.id + '/soft.jpg")',
    };
  }
  function applyTheme(t) {
    var v = themeVars(t);
    for (var k in v) root.style.setProperty(k, v[k]);
    root.dataset.mode = t.mode === 'light' ? 'light' : 'dark';
    root.dataset.theme = t.id;
    return v;
  }
  window.BYTE = { themeVars: themeVars, applyTheme: applyTheme };
  try {
    var s = JSON.parse(localStorage.getItem('byte:settings') || '{}') || {};
    var g = typeof s.glass === 'boolean' ? s.glass : !matchMedia('(prefers-reduced-transparency: reduce)').matches;
    root.dataset.glass = g ? 'on' : 'off';
    root.dataset.bg = s.background === 'static' ? 'static' : 'video';
    // The browser itself (not the pages inside it): a chosen tab title and icon, before first paint.
    if (location.pathname === '/browse' && parent === window) {
      if (typeof s.tabTitle === 'string' && s.tabTitle.trim() && s.tabTitle.length <= 60) document.title = s.tabTitle.trim();
      var link = document.querySelector('link[rel~="icon"]');
      if (link && typeof s.tabIcon === 'string' && s.tabIcon.length < 300000 && /^data:image\/(png|svg\+xml)[;,]/.test(s.tabIcon)) link.setAttribute('href', s.tabIcon);
    }
    var t = JSON.parse(localStorage.getItem('byte:theme') || 'null');
    applyTheme(t && t.id ? t : { id: 'blue', accent: '#4d96ff', accent2: '#1f9fdb' });
  } catch (e) {}
})();
