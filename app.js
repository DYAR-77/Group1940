(function () {
  'use strict';

  // حماية من التضمين داخل إطار (clickjacking)
  if (window.top !== window.self) {
    document.documentElement.style.display = 'none';
    return;
  }

  var CFG = window.SITE_CONFIG || {};
  var API = String(CFG.API_URL || '').replace(/\/+$/, '');
  var TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;
  var ERRORS = {
    auth_cancelled: 'تم إلغاء تسجيل الدخول.',
    bad_state: 'انتهت صلاحية محاولة الدخول، أعد المحاولة.',
    auth_failed: 'فشل تسجيل الدخول، أعد المحاولة.'
  };

  var $ = function (id) { return document.getElementById(id); };
  var views = { loading: $('view-loading'), login: $('view-login'), app: $('view-app') };

  function show(name) {
    Object.keys(views).forEach(function (k) { views[k].classList.toggle('hidden', k !== name); });
    $('btn-logout').classList.toggle('hidden', name !== 'app');
  }

  var toastTimer = null;
  function toast(text) {
    var t = $('toast');
    t.textContent = text;
    t.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.classList.add('hidden'); }, 4500);
  }

  function getToken() { try { return sessionStorage.getItem('gate_token'); } catch (e) { return null; } }
  function setToken(v) { try { v ? sessionStorage.setItem('gate_token', v) : sessionStorage.removeItem('gate_token'); } catch (e) {} }

  function api(path, method) {
    return fetch(API + path, {
      method: method || 'GET',
      headers: { Authorization: 'Bearer ' + getToken() },
      cache: 'no-store',
      referrerPolicy: 'no-referrer',
      credentials: 'omit'
    }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (b) { return { status: r.status, body: b }; });
    });
  }

  // ---------- عرض البيانات ----------
  var RING_C = 326.73;
  function countUp(el, to) {
    var from = Number(el.textContent) || 0;
    if (from === to) { el.textContent = String(to); return; }
    var start = performance.now(), dur = 900;
    function tick(now) {
      var p = Math.min(1, (now - start) / dur);
      el.textContent = String(Math.round(from + (to - from) * (1 - Math.pow(1 - p, 3))));
      if (p < 1) requestAnimationFrame(tick);
    }
    requestAnimationFrame(tick);
  }

  function setMsg(text, kind) {
    var m = $('msg');
    if (!text) { m.classList.add('hidden'); return; }
    m.textContent = text;
    m.className = 'msg ' + kind;
    if (kind === 'bad') { m.classList.add('shake'); setTimeout(function () { m.classList.remove('shake'); }, 500); }
  }

  function render(d) {
    var url = d.user && d.user.avatarUrl;
    $('avatar').src = (typeof url === 'string' && url.indexOf('https://cdn.discordapp.com/') === 0) ? url : '';
    $('uname').textContent = d.user.username;
    $('req').textContent = String(d.required);
    countUp($('count'), d.stats.total);
    $('s-real').textContent = String(d.stats.real);
    $('s-joined').textContent = String(d.stats.joined);
    $('s-left').textContent = String(d.stats.left);
    $('s-fake').textContent = String(d.stats.fake);

    var ratio = d.required > 0 ? Math.min(1, d.stats.total / d.required) : 1;
    var fg = $('ring-fg');
    fg.style.strokeDasharray = String(RING_C);
    requestAnimationFrame(function () { fg.style.strokeDashoffset = String(RING_C * (1 - ratio)); });

    var dl = $('btn-download');
    dl.disabled = !d.eligible;
    $('dl-label').textContent = d.eligible ? (CFG.DOWNLOAD_LABEL || 'تحميل الملف') : 'غير متاح';
    setMsg(d.eligible ? '' : d.message, 'bad');

    var join = $('join-link');
    var inv = String(CFG.SERVER_INVITE || '');
    var showJoin = !d.inGuild && /^https:\/\//.test(inv);
    join.classList.toggle('hidden', !showJoin);
    if (showJoin) join.href = inv;
  }

  function loadMe(quiet) {
    return api('/api/me').then(function (r) {
      if (r.status === 401) { setToken(null); show('login'); if (!quiet) toast('انتهت الجلسة، سجّل الدخول من جديد.'); return; }
      if (r.status !== 200) { toast('تعذر الاتصال بالخادم، حاول لاحقا.'); show(getToken() ? 'app' : 'login'); return; }
      render(r.body);
      show('app');
    }).catch(function () { toast('تعذر الاتصال بالخادم، حاول لاحقا.'); show('login'); });
  }

  // ---------- الاحتفال ----------
  function confetti() {
    var c = $('fx'), ctx = c.getContext('2d');
    c.width = innerWidth; c.height = innerHeight;
    var cols = ['#a78bfa', '#22d3ee', '#f472b6', '#34d399', '#fbbf24'];
    var ps = [];
    for (var i = 0; i < 140; i++) {
      ps.push({ x: innerWidth / 2, y: innerHeight * 0.6, vx: (Math.random() - 0.5) * 16, vy: -Math.random() * 16 - 4,
        s: Math.random() * 7 + 3, c: cols[i % cols.length], r: Math.random() * 6, vr: (Math.random() - 0.5) * 0.4 });
    }
    var t0 = performance.now();
    (function frame(now) {
      ctx.clearRect(0, 0, c.width, c.height);
      ps.forEach(function (p) {
        p.vy += 0.35; p.x += p.vx; p.y += p.vy; p.r += p.vr;
        ctx.save(); ctx.translate(p.x, p.y); ctx.rotate(p.r); ctx.fillStyle = p.c;
        ctx.fillRect(-p.s / 2, -p.s / 2, p.s, p.s * 0.6); ctx.restore();
      });
      if (now - t0 < 2600) requestAnimationFrame(frame); else ctx.clearRect(0, 0, c.width, c.height);
    })(t0);
  }

  // ---------- الأحداث ----------
  $('btn-login').addEventListener('click', function () { window.location.href = API + '/auth/login'; });

  $('btn-logout').addEventListener('click', function () {
    var t = getToken();
    setToken(null);
    if (t) fetch(API + '/api/logout', { method: 'POST', headers: { Authorization: 'Bearer ' + t }, credentials: 'omit', referrerPolicy: 'no-referrer' }).catch(function () {});
    show('login');
  });

  $('btn-refresh').addEventListener('click', function () { loadMe(true).then(function () { toast('تم تحديث الحالة.'); }); });

  $('btn-download').addEventListener('click', function () {
    var btn = $('btn-download');
    btn.classList.add('busy');
    api('/api/download', 'POST').then(function (r) {
      btn.classList.remove('busy');
      if (r.status === 200 && typeof r.body.url === 'string' && r.body.url.indexOf(API + '/dl/') === 0) {
        setMsg(r.body.message || 'بدأ التنزيل.', 'ok');
        confetti();
        window.location.href = r.body.url;
        return;
      }
      if (r.status === 401) { setToken(null); show('login'); return; }
      if (r.status === 429) { toast('طلبات كثيرة، انتظر قليلا.'); return; }
      setMsg(r.body.message || 'تعذر التنزيل الآن.', 'bad');
      loadMe(true);
    }).catch(function () { btn.classList.remove('busy'); toast('تعذر الاتصال بالخادم.'); });
  });

  // ---------- خلفية الجسيمات ----------
  function particles() {
    if (window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    var c = $('bg'), ctx = c.getContext('2d'), W, H, mx = 0.5, my = 0.5, pts = [];
    function size() {
      W = c.width = innerWidth; H = c.height = innerHeight;
      var n = Math.min(90, Math.floor(W * H / 16000));
      pts = [];
      for (var i = 0; i < n; i++) pts.push({ x: Math.random() * W, y: Math.random() * H, vx: (Math.random() - 0.5) * 0.35, vy: (Math.random() - 0.5) * 0.35, r: Math.random() * 1.6 + 0.4 });
    }
    size(); addEventListener('resize', size);
    addEventListener('pointermove', function (e) { mx = e.clientX / W; my = e.clientY / H; });
    (function loop() {
      ctx.clearRect(0, 0, W, H);
      var ox = (mx - 0.5) * 24, oy = (my - 0.5) * 24;
      for (var i = 0; i < pts.length; i++) {
        var p = pts[i];
        p.x += p.vx; p.y += p.vy;
        if (p.x < 0 || p.x > W) p.vx *= -1;
        if (p.y < 0 || p.y > H) p.vy *= -1;
        ctx.beginPath(); ctx.arc(p.x + ox * p.r, p.y + oy * p.r, p.r, 0, 6.283);
        ctx.fillStyle = 'rgba(200,190,255,0.75)'; ctx.fill();
        for (var j = i + 1; j < pts.length; j++) {
          var q = pts[j], dx = p.x - q.x, dy = p.y - q.y, d = dx * dx + dy * dy;
          if (d < 12000) {
            ctx.strokeStyle = 'rgba(167,139,250,' + (0.16 * (1 - d / 12000)) + ')';
            ctx.beginPath(); ctx.moveTo(p.x + ox * p.r, p.y + oy * p.r); ctx.lineTo(q.x + ox * q.r, q.y + oy * q.r); ctx.stroke();
          }
        }
      }
      requestAnimationFrame(loop);
    })();
  }

  // ---------- الإقلاع ----------
  function init() {
    $('brand').textContent = CFG.BRAND || '';
    $('title').textContent = CFG.TITLE || 'مركز التحميل';
    $('subtitle').textContent = CFG.SUBTITLE || '';
    document.title = CFG.TITLE || document.title;
    particles();

    // استقبال التوكن من الـfragment ثم إخفاؤه من الرابط فورا
    var h = location.hash.replace(/^#/, '');
    if (h) {
      var params = new URLSearchParams(h);
      var tok = params.get('token');
      var err = params.get('error');
      history.replaceState(null, '', location.pathname + location.search);
      if (tok && TOKEN_RE.test(tok)) setToken(tok);
      else if (err) toast(ERRORS[err] || 'حدث خطأ أثناء تسجيل الدخول.');
    }

    if (!/^https:\/\//.test(API) && !/^http:\/\/localhost/.test(API)) {
      show('login');
      toast('لم يتم ضبط عنوان الـAPI في ملف config.js');
      return;
    }
    if (getToken()) loadMe(true); else show('login');
  }

  init();
})();
