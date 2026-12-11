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
    document.body.classList.toggle('is-app', name === 'app');
  }

  var toastTimer = null;
  function toast(text) {
    var t = $('toast');
    t.textContent = text;
    t.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.classList.add('hidden'); }, 4500);
  }

  var G = window.GATE = { API: API, invites: 0, defaultRequired: 0, maxRequired: 0, wantFiles: false };
  G.loadFiles = function () { G.wantFiles = true; }; // يستبدلها files.js عند تحميله
  var RING_C = 326.73;
  G.updateRing = function () {
    var need = G.maxRequired > 0 ? G.maxRequired : G.defaultRequired;
    var ratio = need > 0 ? Math.min(1, G.invites / need) : 1;
    var fg = $('ring-fg');
    fg.style.strokeDasharray = String(RING_C);
    requestAnimationFrame(function () { fg.style.strokeDashoffset = String(RING_C * (1 - ratio)); });
  };

  function getToken() { try { return sessionStorage.getItem('gate_token'); } catch (e) { return null; } }
  function setToken(v) { try { v ? sessionStorage.setItem('gate_token', v) : sessionStorage.removeItem('gate_token'); } catch (e) {} }

  function api(path, method, body) {
    var headers = { Authorization: 'Bearer ' + getToken() };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    return fetch(API + path, {
      method: method || 'GET',
      headers: headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      cache: 'no-store',
      referrerPolicy: 'no-referrer',
      credentials: 'omit'
    }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (b) { return { status: r.status, body: b }; });
    });
  }

  // ---------- عرض البيانات ----------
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

  function render(d) {
    var url = d.user && d.user.avatarUrl;
    $('avatar').src = (typeof url === 'string' && url.indexOf('https://cdn.discordapp.com/') === 0) ? url : '';
    $('uname').textContent = d.user.username;
    countUp($('count'), d.stats.total);
    $('s-real').textContent = String(d.stats.real);
    $('s-joined').textContent = String(d.stats.joined);
    $('s-left').textContent = String(d.stats.left);
    $('s-fake').textContent = String(d.stats.fake);

    // الحلقة: نسبة الدعوات إلى أعلى شرط بين الملفات الظاهرة (يحدّثها files.js)، وإلا شرط البوت العام
    G.invites = d.stats.total;
    G.defaultRequired = d.required;
    G.updateRing();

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
      G.loadFiles();
      if (window.playIntro) window.playIntro(r.body.user && r.body.user.username);
    }).catch(function () { toast('تعذر الاتصال بالخادم، حاول لاحقا.'); show('login'); });
  }

  // ---------- الاحتفال ----------
  function confetti() {
    var c = $('fx'), ctx = c.getContext('2d');
    c.width = innerWidth; c.height = innerHeight;
    var cols = ['#ff2a3d', '#d9dde3', '#6b7280', '#ff2a3d'];
    var ps = [];
    for (var i = 0; i < 70; i++) {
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

  G.api = api; G.toast = toast; G.getToken = getToken; G.setToken = setToken; G.show = show; G.confetti = confetti; G.loadMe = loadMe;

  // ---------- الأحداث ----------
  $('btn-login').addEventListener('click', function () { window.location.href = API + '/auth/login'; });

  $('btn-logout').addEventListener('click', function () {
    var t = getToken();
    setToken(null);
    if (t) fetch(API + '/api/logout', { method: 'POST', headers: { Authorization: 'Bearer ' + t }, credentials: 'omit', referrerPolicy: 'no-referrer' }).catch(function () {});
    show('login');
  });

  $('btn-refresh').addEventListener('click', function () { loadMe(true).then(function () { toast('تم تحديث الحالة.'); }); });

  // ---------- مطر أكواد خفيف (12 إطار/ثانية، يتوقف عند إخفاء الصفحة) ----------
  function rain() {
    if (window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    var c = $('bg'), ctx = c.getContext('2d'), W, H, cols, drops, FS = 16;
    var chars = '01<>/{}#$%&*+=';
    function size() {
      W = c.width = innerWidth; H = c.height = innerHeight;
      cols = Math.min(36, Math.floor(W / (FS * 1.6)));
      drops = [];
      for (var i = 0; i < cols; i++) drops.push(Math.random() * -40);
      ctx.font = FS + 'px monospace';
    }
    size(); addEventListener('resize', size);
    var last = 0;
    (function loop(now) {
      requestAnimationFrame(loop);
      if (now - last < 83) return;
      last = now;
      ctx.fillStyle = 'rgba(7,8,11,0.16)';
      ctx.fillRect(0, 0, W, H);
      var gap = W / cols;
      for (var i = 0; i < cols; i++) {
        var ch = chars.charAt((Math.random() * chars.length) | 0);
        ctx.fillStyle = Math.random() < 0.04 ? '#ff2a3d' : 'rgba(150,160,180,0.55)';
        ctx.fillText(ch, i * gap + 4, drops[i] * FS);
        if (drops[i] * FS > H && Math.random() > 0.975) drops[i] = 0;
        drops[i] += 1;
      }
    })(0);
  }

  // ---------- الإقلاع ----------
  function init() {
    $('brand').textContent = 'Group.#1940';
    $('title').textContent = CFG.TITLE || 'مركز التحميل';
    $('title').setAttribute('data-t', $('title').textContent);
    $('subtitle').textContent = CFG.SUBTITLE || '';
    document.title = 'Group.#1940';
    rain();

    // استقبال التوكن من الـfragment ثم إخفاؤه من الرابط فورا
    var h = location.hash.replace(/^#/, '');
    if (h) {
      var params = new URLSearchParams(h);
      var tok = params.get('token');
      var err = params.get('error');
      history.replaceState(null, '', location.pathname + location.search);
      if (tok && TOKEN_RE.test(tok)) { setToken(tok); try { sessionStorage.setItem('gate_intro', '1'); } catch (e) {} }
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
