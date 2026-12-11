(function () {
  if (window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  var el = document.getElementById('title');
  if (!el) return;
  var set = '01#$%&@!?<>/|';
  function scramble(frames) {
    var txt = el.getAttribute('data-t') || el.textContent;
    var f = 0;
    var id = setInterval(function () {
      f++;
      var out = '';
      for (var i = 0; i < txt.length; i++) {
        out += (txt.charAt(i) === ' ' || i < (f * txt.length) / frames)
          ? txt.charAt(i)
          : set.charAt((Math.random() * set.length) | 0);
      }
      el.textContent = out;
      if (f >= frames) { clearInterval(id); el.textContent = txt; }
    }, 45);
  }
  scramble(22);
  setInterval(function () { if (!document.hidden) scramble(10); }, 9000);
})();
