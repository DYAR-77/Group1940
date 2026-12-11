(function () {
  var reduced = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
  var set = '01#$%&@!?<>/|';

  // ساعة حية
  var clock = document.getElementById('clock');
  if (clock) {
    var pad = function (n) { return (n < 10 ? '0' : '') + n; };
    var tick = function () { var d = new Date(); clock.textContent = pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds()); };
    tick(); setInterval(function () { if (!document.hidden) tick(); }, 1000);
  }

  // كتسين الدخول (مرة واحدة بعد تسجيل الدخول)
  window.playIntro = function (name) {
    var flag = null;
    try { flag = sessionStorage.getItem('gate_intro'); sessionStorage.removeItem('gate_intro'); } catch (e) {}
    if (!flag || reduced) return;
    var o = document.getElementById('intro'), u = document.getElementById('i-user');
    if (!o || !u) return;
    name = String(name || '');
    u.textContent = '';
    o.classList.remove('out', 'hidden');
    var done = false, dec = null, timers = [];
    function end() {
      if (done) return;
      done = true;
      timers.forEach(clearTimeout);
      clearInterval(dec);
      o.classList.add('out');
      setTimeout(function () { o.classList.add('hidden'); o.classList.remove('out'); }, 520);
    }
    o.onclick = end;
    timers.push(setTimeout(function () {
      var f = 0, n = 14;
      dec = setInterval(function () {
        f++;
        var out = '';
        for (var i = 0; i < name.length; i++) {
          out += (i < (f * name.length) / n) ? name.charAt(i) : set.charAt((Math.random() * set.length) | 0);
        }
        u.textContent = 'أهلا ' + out;
        if (f >= n) { clearInterval(dec); u.textContent = 'أهلا ' + name; }
      }, 50);
    }, 3200));
    timers.push(setTimeout(end, 4600));
  };

  // تفكيك العنوان
  var el = document.getElementById('title');
  if (!el || reduced) return;
  function scramble(frames) {
    var txt = el.getAttribute('data-t') || el.textContent;
    var f = 0;
    var id = setInterval(function () {
      f++;
      var out = '';
      for (var i = 0; i < txt.length; i++) {
        out += (txt.charAt(i) === ' ' || i < (f * txt.length) / frames) ? txt.charAt(i) : set.charAt((Math.random() * set.length) | 0);
      }
      el.textContent = out;
      if (f >= frames) { clearInterval(id); el.textContent = txt; }
    }, 45);
  }
  scramble(22);
  setInterval(function () { if (!document.hidden) scramble(10); }, 9000);
})();
