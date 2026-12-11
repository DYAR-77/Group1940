(function () {
  'use strict';
  var G = window.GATE;
  if (!G) return;
  var $ = function (id) { return document.getElementById(id); };
  var API = G.API;
  var MAX_SIZE = 10 * 1024 * 1024 * 1024;
  var state = { me: null, files: [] };

  // ---------- أدوات ----------
  function h(tag, props) {
    var el = document.createElement(tag);
    props = props || {};
    Object.keys(props).forEach(function (k) {
      var v = props[k];
      if (v == null || v === false) return;
      if (k === 'class') el.className = v;
      else if (k === 'text') el.textContent = v;
      else if (k.slice(0, 2) === 'on') el.addEventListener(k.slice(2), v);
      else if (k === 'value') el.value = v;
      else el.setAttribute(k, v === true ? '' : v);
    });
    for (var i = 2; i < arguments.length; i++) {
      var c = arguments[i];
      if (c == null || c === false) continue;
      el.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);
    }
    return el;
  }
  function fmtSize(n) {
    if (n < 1024) return n + ' B';
    var u = ['KB', 'MB', 'GB', 'TB'], i = -1;
    do { n /= 1024; i++; } while (n >= 1024 && i < u.length - 1);
    return (n >= 100 ? n.toFixed(0) : n >= 10 ? n.toFixed(1) : n.toFixed(2)) + ' ' + u[i];
  }
  function fmtTime(s) {
    if (!isFinite(s) || s < 0) return '--';
    if (s < 60) return Math.ceil(s) + 'ث';
    if (s < 3600) return Math.floor(s / 60) + 'د ' + Math.ceil(s % 60) + 'ث';
    return Math.floor(s / 3600) + 'س ' + Math.floor((s % 3600) / 60) + 'د';
  }
  function jsonOf(x) { try { return JSON.parse(x.responseText); } catch (e) { return {}; } }

  // ---------- النافذة المنبثقة ----------
  var modalClose = null;
  function openModal(title, body, opts) {
    opts = opts || {};
    var m = $('modal');
    m.textContent = '';
    var box = h('div', { class: 'm-box' + (opts.small ? ' small' : '') },
      h('div', { class: 'm-bar', dir: 'ltr' },
        h('span', { text: title }),
        h('button', { class: 'm-x', type: 'button', 'aria-label': 'إغلاق', text: '×', onclick: function () { requestClose(); } })),
      h('div', { class: 'm-body' }, body));
    m.appendChild(box);
    m.classList.remove('hidden');
    document.body.classList.add('modal-open');
    modalClose = opts.onClose || null;
    box.querySelector('.m-body').scrollTop = 0;
  }
  function closeModal() {
    $('modal').classList.add('hidden');
    $('modal').textContent = '';
    document.body.classList.remove('modal-open');
    modalClose = null;
  }
  function requestClose() {
    if (modalClose && modalClose() === false) return;
    closeModal();
  }
  function confirmBox(text, okLabel) {
    return new Promise(function (resolve) {
      var done = function (v) { closeModal(); resolve(v); };
      openModal('تأكيد', h('div', { class: 'form' },
        h('p', { class: 'confirm-text', text: text }),
        h('div', { class: 'row-btns' },
          h('button', { class: 'cta danger', type: 'button', onclick: function () { done(true); } }, h('span', { text: okLabel || 'تأكيد' })),
          h('button', { class: 'ghost', type: 'button', text: 'إلغاء', onclick: function () { done(false); } }))),
        { small: true, onClose: function () { resolve(false); return true; } });
    });
  }

  // ---------- جلب وعرض الملفات ----------
  function loadFiles() {
    return G.api('/api/files').then(function (r) {
      if (r.status === 401) { G.setToken(null); G.show('login'); return; }
      if (r.status !== 200) {
        // 404 = البوت على السيرفر ما زال بالنسخة القديمة (بدون نظام الملفات)
        var old = r.status === 404;
        $('files').textContent = '';
        $('admin-box').classList.add('hidden');
        var em = $('files-empty');
        em.textContent = old
          ? 'نظام الملفات غير مفعّل على السيرفر بعد: ارفع نسخة البوت الجديدة (invite-gate-bot) وأعد تشغيله، ثم حدّث الصفحة. زر «لوحة المالك» يظهر تلقائيا لايديات OWNER_IDS في ملف .env.'
          : ((r.body && r.body.message) || 'تعذر تحميل الملفات.');
        em.classList.remove('hidden');
        if (!old) G.toast(em.textContent);
        return;
      }
      state.me = r.body.me; state.files = r.body.files || [];
      if (r.body.invitesError) G.toast('تعذر التحقق من عدد دعواتك الآن.');
      renderAll();
    }).catch(function () { G.toast('تعذر الاتصال بالخادم.'); });
  }

  function renderAll() {
    var admin = !!(state.me && state.me.isAdmin);
    $('admin-box').classList.toggle('hidden', !admin);
    $('btn-owners').classList.toggle('hidden', !(state.me && state.me.isOwner));
    var box = $('files');
    box.textContent = '';
    state.files.forEach(function (f) { box.appendChild(card(f, admin)); });
    $('files-empty').textContent = 'لا توجد ملفات متاحة حاليا.';
    $('files-empty').classList.toggle('hidden', state.files.length > 0);
    // هدف الحلقة: أقرب شرط دعوات لم يتحقق بعد
    var inv = state.me ? state.me.invites : G.invites;
    var reqs = state.files.map(function (f) { return f.requiredInvites; }).filter(function (n) { return n > 0; });
    var next = reqs.filter(function (n) { return n > inv; }).sort(function (a, b) { return a - b; })[0];
    G.maxRequired = next || (reqs.length ? Math.max.apply(null, reqs) : 0);
    G.updateRing();
    $('next-goal').textContent = next ? 'الهدف التالي: ' + next + ' دعوة' : (reqs.length ? 'فتحت كل الملفات 🎉' : '');
  }

  function chip(text, cls) { return h('span', { class: 'chip' + (cls ? ' ' + cls : ''), text: text }); }

  function card(f, admin) {
    var icon = h('div', { class: 'ficon' });
    if (f.iconUrl) icon.appendChild(h('img', { src: f.iconUrl, alt: '', width: 56, height: 56, referrerpolicy: 'no-referrer', loading: 'lazy' }));
    else icon.appendChild(h('span', { text: f.emoji || '📦' }));

    var chips = h('div', { class: 'chips' });
    chips.appendChild(chip(f.requiredInvites > 0 ? 'يحتاج ' + f.requiredInvites + ' دعوة' : 'بدون شرط دعوات', f.requiredInvites > 0 ? 'hot' : ''));
    chips.appendChild(chip(f.limitMode === 'unlimited' ? 'تنزيل غير محدود' : f.limitMode === 'once' ? 'مرة واحدة فقط' : f.limitTotal + ' مرات كحد أقصى'));
    if (f.visibility === 'admins') chips.appendChild(chip('للملّاك فقط', 'hot'));

    var dlLabel = 'تحميل الملف', disabled = false;
    if (f.state === 'need_invites') { dlLabel = 'ينقصك ' + f.missing + ' دعوة'; disabled = true; }
    else if (f.state === 'blocked') { dlLabel = 'غير متاح الآن'; disabled = true; }
    else if (f.state === 'limit_reached') { dlLabel = f.limitTotal === 1 ? 'تم تحميله' : 'انتهت مرات التنزيل'; disabled = true; }

    var dl = h('button', { class: 'cta', type: 'button', disabled: disabled, onclick: function () { download(f, dl); } }, h('span', { text: dlLabel }));
    var left = null;
    if (f.limitTotal !== null && !f.bypass) left = h('div', { class: 'muted small-note', text: 'المتبقي لك: ' + f.remaining + ' من ' + f.limitTotal });
    if (f.state === 'blocked' && f.blockMessage) left = h('div', { class: 'muted small-note', text: f.blockMessage });
    if (f.bypass) left = h('div', { class: 'muted small-note', text: 'أنت مالك: الشروط لا تنطبق عليك' + (f.totalDownloads != null ? ' · إجمالي التنزيلات: ' + f.totalDownloads : '') });

    var el = h('article', { class: 'card' + (disabled ? ' locked' : '') },
      h('div', { class: 'c-head' }, icon,
        h('div', { class: 'c-title' },
          h('div', { class: 'c-name', dir: 'auto', text: f.title }),
          h('div', { class: 'muted', dir: 'ltr', text: fmtSize(f.size) }))),
      chips, dl, left);

    if (f.description) {
      var desc = h('div', { class: 'desc hidden', dir: 'auto', text: f.description });
      var tg = h('button', { class: 'ghost desc-btn', type: 'button', 'aria-expanded': 'false', onclick: function () {
        var open = desc.classList.toggle('hidden') === false;
        tg.setAttribute('aria-expanded', open ? 'true' : 'false');
        tg.firstChild.textContent = open ? 'إخفاء الشرح ▲' : 'شرح الملف ▼';
      } }, h('span', { text: 'شرح الملف ▼' }));
      el.appendChild(tg); el.appendChild(desc);
    }

    if (admin) {
      el.appendChild(h('div', { class: 'admin-row' },
        h('button', { class: 'mini', type: 'button', text: 'تعديل', onclick: function () { openFileForm(f); } }),
        h('button', { class: 'mini', type: 'button', text: 'تصفير العدّادات', onclick: function () {
          confirmBox('تصفير عدّاد التنزيلات لجميع الأعضاء لهذا الملف؟ سيقدرون يحمّلونه من جديد.', 'تصفير').then(function (ok) {
            if (!ok) return;
            G.api('/api/files/admin/files/' + f.id + '/reset', 'POST').then(function (r) { G.toast(r.status === 200 ? 'تم التصفير.' : (r.body.message || 'فشل.')); loadFiles(); });
          });
        } }),
        h('button', { class: 'mini bad', type: 'button', text: 'حذف', onclick: function () {
          confirmBox('حذف «' + f.title + '» نهائيا من الموقع والسيرفر؟ لا يمكن التراجع.', 'حذف نهائي').then(function (ok) {
            if (!ok) return;
            G.api('/api/files/admin/files/' + f.id, 'DELETE').then(function (r) { G.toast(r.status === 200 ? 'تم الحذف.' : (r.body.message || 'فشل.')); loadFiles(); });
          });
        } })));
    }
    return el;
  }

  function download(f, btn) {
    btn.classList.add('busy');
    G.api('/api/files/' + f.id + '/download', 'POST').then(function (r) {
      btn.classList.remove('busy');
      if (r.status === 200 && typeof r.body.url === 'string' && r.body.url.indexOf(API + '/dl/') === 0) {
        G.toast(r.body.message || 'بدأ التنزيل.');
        G.confetti();
        window.location.href = r.body.url;
        setTimeout(loadFiles, 4000);
        return;
      }
      if (r.status === 401) { G.setToken(null); G.show('login'); return; }
      if (r.status === 429) { G.toast('طلبات كثيرة، انتظر قليلا.'); return; }
      G.toast(r.body.message || 'تعذر التنزيل الآن.');
      loadFiles();
    }).catch(function () { btn.classList.remove('busy'); G.toast('تعذر الاتصال بالخادم.'); });
  }

  // ---------- محرّك الرفع المجزأ (استئناف تلقائي عند انقطاع النت) ----------
  function Uploader(file, cb) {
    var self = this, id = null, CH = 8 * 1024 * 1024, aborted = false, xhr = null, t0 = 0, base = 0, finished = false;
    this.done = false;
    function fail(msg) { if (!aborted && !finished) { finished = true; cb.error(msg); } }
    function report(sent) {
      var el = (Date.now() - t0) / 1000, speed = el > 0.5 ? (sent - base) / el : 0;
      cb.progress(sent, file.size, speed, speed > 0 ? (file.size - sent) / speed : Infinity);
    }
    function complete() { if (finished) return; finished = true; self.done = true; self.uploadId = id; cb.done(id); }
    function status(next) {
      G.api('/api/files/admin/uploads/' + id).then(function (r) {
        if (r.status === 200) next(r.body.offset);
        else if (r.status === 401) fail('انتهت الجلسة، سجّل الدخول من جديد.');
        else if (r.status === 404) fail('انتهت صلاحية الرفع، أعد اختيار الملف.');
        else retryLater(function () { status(next); }, 0);
      }).catch(function () { retryLater(function () { status(next); }, 0); });
    }
    var failures = 0;
    function retryLater(fn) {
      failures++;
      if (aborted) return;
      if (failures > 14) return fail('انقطع الاتصال بالسيرفر. أعد المحاولة.');
      cb.note('انقطع الاتصال… إعادة المحاولة (' + failures + ')');
      setTimeout(fn, Math.min(15000, 1000 * Math.pow(1.6, failures)));
    }
    function next(offset) {
      if (aborted) return;
      if (offset >= file.size) { report(file.size); return complete(); }
      var end = Math.min(file.size, offset + CH), x = new XMLHttpRequest();
      xhr = x;
      x.open('PUT', API + '/api/files/admin/uploads/' + id + '?offset=' + offset);
      x.setRequestHeader('Authorization', 'Bearer ' + G.getToken());
      x.setRequestHeader('Content-Type', 'application/octet-stream');
      x.timeout = 10 * 60 * 1000;
      x.upload.onprogress = function (e) { if (e.lengthComputable) report(offset + e.loaded); };
      x.onload = function () {
        var j = jsonOf(x);
        if (x.status === 200) { failures = 0; report(j.offset); return next(j.offset); }
        if ((x.status === 409 || x.status === 400) && typeof j.offset === 'number') return next(j.offset);
        if (x.status === 401) return fail('انتهت الجلسة، سجّل الدخول من جديد.');
        if (x.status === 429 || x.status >= 500) return retryLater(function () { status(next); });
        fail(j.message || 'فشل رفع الملف.');
      };
      x.onerror = x.ontimeout = function () { retryLater(function () { status(next); }); };
      x.send(file.slice(offset, end));
    }
    this.start = function () {
      G.api('/api/files/admin/uploads', 'POST', { name: file.name, size: file.size }).then(function (r) {
        if (r.status !== 200) return fail(r.body.message || 'تعذر بدء الرفع.');
        id = r.body.uploadId; CH = Math.min(r.body.chunkSize || CH, 16 * 1024 * 1024);
        t0 = Date.now(); next(0);
      }).catch(function () { fail('تعذر الاتصال بالخادم.'); });
    };
    this.abort = function () {
      aborted = true;
      if (xhr) try { xhr.abort(); } catch (e) {}
      if (id && !self.done) G.api('/api/files/admin/uploads/' + id, 'DELETE').catch(function () {});
    };
  }

  // ---------- عناصر النموذج ----------
  function seg(name, options, value, onchange) {
    var wrap = h('div', { class: 'seg', role: 'radiogroup' }), cur = value;
    options.forEach(function (o) {
      var inp = h('input', { type: 'radio', name: name, value: o[0], checked: o[0] === value, onchange: function () { cur = o[0]; if (onchange) onchange(cur); } });
      wrap.appendChild(h('label', {}, inp, h('span', { text: o[1] })));
    });
    return { el: wrap, get: function () { return cur; } };
  }
  function field(label, hint, input) {
    return h('div', { class: 'field' }, h('label', { class: 'lbl', text: label }), input, hint ? h('div', { class: 'muted hint', text: hint }) : null);
  }
  function step(n, title, children) {
    var s = h('section', { class: 'step' }, h('div', { class: 'step-h' }, h('b', { text: String(n) }), h('span', { text: title })));
    children.forEach(function (c) { if (c) s.appendChild(c); });
    return s;
  }

  // ---------- نموذج إضافة / تعديل ملف ----------
  function openFileForm(edit) {
    var up = null, iconId = null, iconPreview = null, removeIcon = false, publishing = false, picked = null;

    var inTitle = h('input', { type: 'text', maxlength: '80', placeholder: 'مثال: مود الحماية', value: edit ? edit.title : '' });
    var inName = h('input', { type: 'text', maxlength: '200', dir: 'auto', placeholder: 'اسم الملف عند التنزيل', value: edit ? (edit.downloadName || '') : '' });
    var inDesc = h('textarea', { rows: '4', maxlength: '3000', placeholder: 'اكتب شرح الملف… يظهر للأعضاء تحت الملف عند الضغط على زر «شرح الملف»' });
    if (edit) inDesc.value = edit.description || '';
    var inInv = h('input', { type: 'number', min: '0', max: '100000', step: '1', value: edit ? String(edit.requiredInvites) : '0', inputmode: 'numeric' });
    var inCount = h('input', { type: 'number', min: '1', max: '100000', step: '1', value: edit && edit.limitMode === 'count' ? String(edit.limitTotal) : '3', inputmode: 'numeric' });
    var countWrap = h('div', { class: 'count-wrap' + (edit && edit.limitMode === 'count' ? '' : ' hidden') }, h('span', { class: 'muted', text: 'عدد المرات المسموحة لكل عضو:' }), inCount);
    var segLimit = seg('limit', [['unlimited', 'غير محدود'], ['once', 'مرة واحدة'], ['count', 'عدد محدد']], edit ? edit.limitMode : 'unlimited', function (v) { countWrap.classList.toggle('hidden', v !== 'count'); });
    var segVis = seg('vis', [['all', 'للجميع'], ['admins', 'للملّاك فقط']], edit ? edit.visibility : 'all');
    var inEmoji = h('input', { type: 'text', maxlength: '8', class: 'emoji-in', placeholder: '📦', value: edit ? (edit.emoji || '') : '' });

    // --- الملف ---
    var pickInput = h('input', { type: 'file', class: 'file-in' });
    var pickLabel = h('label', { class: 'pick' }, pickInput, h('span', { text: 'اضغط لاختيار ملف (من 0 حتى 10GB، أي نوع وأي اسم)' }));
    var pName = h('div', { class: 'p-name', dir: 'auto' });
    var pBar = h('i');
    var pStat = h('div', { class: 'muted p-stat', dir: 'auto' });
    var pCancel = h('button', { class: 'mini bad', type: 'button', text: 'إلغاء الرفع' });
    var prog = h('div', { class: 'prog hidden' }, pName, h('div', { class: 'pbar' }, pBar), pStat, pCancel);
    var fileBlock;
    if (edit) {
      fileBlock = h('div', { class: 'file-fixed' }, h('span', { dir: 'auto', text: edit.downloadName || edit.title }), h('span', { class: 'muted', dir: 'ltr', text: fmtSize(edit.size) }),
        h('div', { class: 'muted hint', text: 'لتغيير الملف نفسه: احذف هذا الملف وارفع الجديد.' }));
    }

    function setBar(p) { pBar.style.transform = 'scaleX(' + Math.max(0, Math.min(1, p)) + ')'; }
    function resetPick() {
      if (up) up.abort();
      up = null; picked = null; pickInput.value = '';
      prog.classList.add('hidden'); pickLabel.classList.remove('hidden');
      publishBtn.disabled = true; setBar(0);
      publishBtn.firstChild.textContent = 'انتظر اكتمال الرفع…';
    }
    pCancel.addEventListener('click', resetPick);

    pickInput.addEventListener('change', function () {
      var f = pickInput.files && pickInput.files[0];
      if (!f) return;
      if (f.size > MAX_SIZE) { G.toast('الحد الأقصى لحجم الملف 10GB.'); pickInput.value = ''; return; }
      picked = f;
      if (!inName.value) inName.value = f.name;
      if (!inTitle.value) inTitle.value = f.name.replace(/\.[^.\s]{1,12}$/, '') || f.name;
      pickLabel.classList.add('hidden'); prog.classList.remove('hidden');
      pName.textContent = f.name + '  ·  ' + fmtSize(f.size);
      pStat.textContent = 'جارٍ البدء…'; setBar(0);
      up = new Uploader(f, {
        progress: function (sent, total, speed, eta) {
          setBar(total ? sent / total : 1);
          pStat.textContent = (total ? Math.floor(sent / total * 100) : 100) + '%  ·  ' + fmtSize(sent) + ' / ' + fmtSize(total) + (speed ? '  ·  ' + fmtSize(speed) + '/ث  ·  باقي ' + fmtTime(eta) : '');
        },
        note: function (t) { pStat.textContent = t; },
        done: function () {
          setBar(1); pStat.textContent = 'اكتمل الرفع ✓  (' + fmtSize(f.size) + ')'; pCancel.classList.add('hidden');
          publishBtn.disabled = false; publishBtn.firstChild.textContent = 'نشر الملف على الموقع';
        },
        error: function (msg) { G.toast(msg); pStat.textContent = msg; pCancel.textContent = 'إعادة'; pCancel.classList.remove('hidden'); }
      });
      pCancel.textContent = 'إلغاء الرفع'; pCancel.classList.remove('hidden');
      up.start();
    });

    // --- الأيقونة ---
    var preview = h('div', { class: 'ficon big' });
    function drawPreview() {
      preview.textContent = '';
      var src = iconPreview || (!removeIcon && edit && edit.iconUrl) || null;
      if (src) preview.appendChild(h('img', { src: src, alt: '', width: 56, height: 56, referrerpolicy: 'no-referrer' }));
      else preview.appendChild(h('span', { text: inEmoji.value.trim() || '📦' }));
    }
    inEmoji.addEventListener('input', drawPreview);
    var iconInput = h('input', { type: 'file', accept: 'image/png,image/jpeg,image/gif,image/webp', class: 'file-in' });
    var iconStat = h('div', { class: 'muted hint' });
    var iconClear = h('button', { class: 'mini', type: 'button', text: 'إزالة الصورة', onclick: function () { iconId = null; iconPreview = null; removeIcon = true; iconInput.value = ''; iconStat.textContent = ''; drawPreview(); } });
    iconInput.addEventListener('change', function () {
      var f = iconInput.files && iconInput.files[0];
      if (!f) return;
      if (f.size > 3 * 1024 * 1024) { G.toast('حجم الصورة أكبر من 3MB.'); iconInput.value = ''; return; }
      iconStat.textContent = 'جارٍ رفع الصورة…';
      fetch(API + '/api/files/admin/icons', { method: 'POST', headers: { Authorization: 'Bearer ' + G.getToken() }, body: f, credentials: 'omit', referrerPolicy: 'no-referrer' })
        .then(function (r) { return r.json().then(function (b) { return { status: r.status, body: b }; }); })
        .then(function (r) {
          if (r.status !== 200) { iconStat.textContent = ''; G.toast(r.body.message || 'فشل رفع الصورة.'); return; }
          iconId = r.body.iconId; removeIcon = false;
          if (iconPreview) URL.revokeObjectURL(iconPreview);
          iconPreview = URL.createObjectURL(f); iconStat.textContent = 'تم رفع الصورة ✓'; drawPreview();
        }).catch(function () { iconStat.textContent = ''; G.toast('تعذر رفع الصورة.'); });
    });
    drawPreview();

    // --- زر النشر ---
    var publishBtn = h('button', { class: 'cta', type: 'button' }, h('span', { text: edit ? 'حفظ التعديلات' : 'انتظر اكتمال الرفع…' }));
    publishBtn.disabled = !edit;
    publishBtn.addEventListener('click', function () {
      if (publishing) return;
      var inv = Number(inInv.value), lim = segLimit.get(), cnt = Number(inCount.value);
      if (!Number.isInteger(inv) || inv < 0) return G.toast('عدد الدعوات لازم يكون رقم صحيح (0 أو أكثر).');
      if (lim === 'count' && (!Number.isInteger(cnt) || cnt < 1)) return G.toast('عدد مرات التنزيل لازم يكون 1 أو أكثر.');
      var body = {
        title: inTitle.value.trim(), description: inDesc.value, downloadName: inName.value.trim() || undefined,
        requiredInvites: inv, limitMode: lim, limitCount: lim === 'count' ? cnt : undefined,
        visibility: segVis.get(), emoji: inEmoji.value.trim()
      };
      if (!edit && !(up && up.done)) return G.toast('انتظر اكتمال رفع الملف.');
      if (iconId) body.iconId = iconId;
      if (edit && removeIcon && !iconId) body.removeIcon = true;
      if (!edit) body.uploadId = up.uploadId;
      publishing = true; publishBtn.classList.add('busy');
      G.api(edit ? '/api/files/admin/files/' + edit.id : '/api/files/admin/files', edit ? 'PATCH' : 'POST', body).then(function (r) {
        publishing = false; publishBtn.classList.remove('busy');
        if (r.status === 200) { up = null; closeModal(); G.toast(edit ? 'تم حفظ التعديلات.' : 'تم نشر الملف على الموقع ✓'); loadFiles(); }
        else G.toast(r.body.message || 'فشل الحفظ.');
      }).catch(function () { publishing = false; publishBtn.classList.remove('busy'); G.toast('تعذر الاتصال بالخادم.'); });
    });

    var form = h('div', { class: 'form' },
      step(1, 'الملف', [edit ? fileBlock : pickLabel, edit ? null : prog,
        field('اسم العرض (يظهر على البطاقة)', null, inTitle),
        field('اسم الملف عند التنزيل', 'أي اسم تبيه مع الامتداد.', inName)]),
      step(2, 'شرح الملف', [field('يظهر تحت الملف عند الضغط على «شرح الملف»', null, inDesc)]),
      step(3, 'الدعوات المطلوبة', [field('كم دعوة حقيقية يحتاج العضو؟', '0 = بدون شرط.', inInv)]),
      step(4, 'عدد مرات التنزيل (لكل عضو)', [segLimit.el, countWrap]),
      step(5, 'مين يشوف الملف؟', [segVis.el, h('div', { class: 'muted hint', text: '«للملّاك فقط» يختفي الملف عن باقي الأعضاء تماما.' })]),
      step(6, 'أيقونة الملف', [h('div', { class: 'icon-row' }, preview,
        h('div', { class: 'icon-ctl' },
          field('إيموجي', null, inEmoji),
          h('label', { class: 'mini pick-mini' }, iconInput, h('span', { text: 'أو ارفع صورة / GIF' })),
          iconClear, iconStat))]),
      h('div', { class: 'publish' }, publishBtn));

    openModal(edit ? 'تعديل الملف' : 'إضافة ملف جديد', form, {
      onClose: function () {
        if (up && !up.done) {
          if (!window.confirm('الرفع ما اكتمل بعد. إغلاق النافذة سيلغي الرفع. متأكد؟')) return false;
          up.abort();
        } else if (up && up.done && !publishing) {
          if (!window.confirm('الملف انرفع لكن ما انشر. إغلاق النافذة سيحذف الرفع. متأكد؟')) return false;
          up.abort();
          G.api('/api/files/admin/uploads/' + up.uploadId, 'DELETE').catch(function () {});
        }
        if (iconPreview) URL.revokeObjectURL(iconPreview);
        return true;
      }
    });
  }

  // ---------- إدارة الملّاك ----------
  function openOwners() {
    var listBox = h('div', { class: 'owners' });
    var inId = h('input', { type: 'text', inputmode: 'numeric', placeholder: 'ايدي حساب ديسكورد (أرقام)', dir: 'ltr', maxlength: '25' });
    function paint(d) {
      listBox.textContent = '';
      d.primary.forEach(function (id) { listBox.appendChild(h('div', { class: 'o-row' }, h('span', { class: 'mono', dir: 'ltr', text: id }), h('span', { class: 'chip hot', text: 'أساسي (من env)' }))); });
      d.extra.forEach(function (id) {
        listBox.appendChild(h('div', { class: 'o-row' }, h('span', { class: 'mono', dir: 'ltr', text: id }),
          h('button', { class: 'mini bad', type: 'button', text: 'إزالة', onclick: function () {
            G.api('/api/files/admin/owners/' + id, 'DELETE').then(function (r) { if (r.status === 200) paint(r.body); else G.toast(r.body.message || 'فشل.'); });
          } })));
      });
      if (!d.extra.length) listBox.appendChild(h('div', { class: 'muted hint', text: 'لا يوجد ملّاك إضافيون بعد.' }));
    }
    var addBtn = h('button', { class: 'cta', type: 'button', onclick: function () {
      var id = inId.value.trim();
      if (!/^\d{15,25}$/.test(id)) return G.toast('الايدي لازم يكون أرقام فقط (17 إلى 20 رقم).');
      G.api('/api/files/admin/owners', 'POST', { id: id }).then(function (r) {
        if (r.status === 200) { inId.value = ''; paint(r.body); G.toast('تمت الإضافة. يظهر له زر المالك مباشرة.'); }
        else G.toast(r.body.message || 'فشل.');
      });
    } }, h('span', { text: 'إضافة مالك' }));
    openModal('إدارة الملّاك', h('div', { class: 'form' },
      h('p', { class: 'muted', text: 'أي ايدي تضيفه هنا يظهر له زر «لوحة المالك» في الموقع. ايديات env الأساسية تبقى دائما.' }),
      listBox, field('إضافة ايدي جديد', null, inId), addBtn));
    G.api('/api/files/admin/owners').then(function (r) { if (r.status === 200) paint(r.body); else G.toast(r.body.message || 'تعذر التحميل.'); });
  }

  $('btn-add-file').addEventListener('click', function () { openFileForm(null); });
  $('btn-owners').addEventListener('click', openOwners);
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && !$('modal').classList.contains('hidden')) requestClose(); });
  document.addEventListener('visibilitychange', function () { if (!document.hidden && state.me && $('modal').classList.contains('hidden')) loadFiles(); });

  G.loadFiles = loadFiles;
  if (G.wantFiles) loadFiles();
})();
