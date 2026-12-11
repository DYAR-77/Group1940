'use strict';
const http = require('http');
const crypto = require('crypto');
const fs = require('fs');
const net = require('net');
const { fmt } = require('./invites');

// =====================================================================
//  API الموقع — طبقات الحماية:
//  1) تسجيل الدخول عبر Discord OAuth2 والـClient Secret لا يغادر السيرفر أبدا
//  2) state موقّع + كوكي مربوط لمنع CSRF في تسجيل الدخول
//  3) جلسات عشوائية 256 بت تُخزَّن مجزّأة (hash) وتنتهي خلال ساعتين
//  4) الفحص يتم دائما في السيرفر وقت الطلب (لا يُثق بأي شيء من المتصفح)
//  5) رابط التنزيل توكن سري مربوط بصاحبه وبالملف (يبدأ خلال 60 ثانية، ويدعم الاستكمال)
//  6) الملفات نفسها لا توجد في الموقع ولا في GitHub إطلاقا (داخل data/ في البوت)
//  6b) لوحة المالك: كل المسارات /api/admin/* تتحقق من OWNER_IDS في السيرفر
//  7) CORS لأصل الموقع فقط + فحص Origin في الطلبات المغيّرة
//  8) تحديد معدل الطلبات (IP + مستخدم) وحدود للحجم والمهل
//  9) رؤوس أمان صارمة وأخطاء عامة بدون تفاصيل داخلية
// =====================================================================

const SESSION_TTL = 2 * 60 * 60 * 1000;
const DL_TTL = 60 * 1000; // مهلة بدء التنزيل
const DL_ACTIVE_TTL = 12 * 60 * 60 * 1000; // بعد البدء: مهلة الاستكمال
const STATE_TTL = 10 * 60 * 1000;
const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;
const ID_RE = /^\d{15,25}$/;
const DISCORD_API = 'https://discord.com/api/v10';
const MAX_SESSIONS = 50000;
const MAX_DL_TOKENS = 20000;

const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');
const hmac = (secret, s) => crypto.createHmac('sha256', secret).update(s).digest('base64url');
const newToken = () => crypto.randomBytes(32).toString('base64url'); // 43 حرف

function safeEqual(a, b) {
  const A = Buffer.from(String(a));
  const B = Buffer.from(String(b));
  if (A.length !== B.length) return false;
  return crypto.timingSafeEqual(A, B);
}

class RateLimiter {
  constructor() {
    this.map = new Map();
    const t = setInterval(() => this.sweep(), 60000);
    if (t.unref) t.unref();
  }
  // يرجع true إن كان الطلب مسموحا
  hit(key, limit, windowMs) {
    const now = Date.now();
    let e = this.map.get(key);
    if (!e || e.reset <= now) {
      if (this.map.size > 100000) this.map.clear();
      e = { count: 0, reset: now + windowMs };
      this.map.set(key, e);
    }
    e.count++;
    return e.count <= limit;
  }
  sweep() {
    const now = Date.now();
    for (const [k, e] of this.map) if (e.reset <= now) this.map.delete(k);
  }
}

function parseCookies(header) {
  const out = {};
  if (!header) return out;
  for (const part of String(header).split(';')) {
    const i = part.indexOf('=');
    if (i < 1) continue;
    out[part.slice(0, i).trim()] = part.slice(i + 1).trim();
  }
  return out;
}

function avatarUrl(id, avatar) {
  if (avatar && /^[a-f0-9_]+$/i.test(avatar)) {
    return `https://cdn.discordapp.com/avatars/${id}/${avatar}.png?size=128`;
  }
  const idx = Number((BigInt(id) >> 22n) % 6n);
  return `https://cdn.discordapp.com/embed/avatars/${idx}.png`;
}

function createApi({ cfg, backend, catalog, discordFetch = (...a) => fetch(...a) }) {
  const secret = cfg.sessionSecret;
  const sessions = new Map(); // sha256(token) -> { uid, username, avatar, exp }
  const dlTokens = new Map(); // sha256(token) -> { uid, username, fileId, exp, counted }
  const limiter = new RateLimiter();
  const secureCookie = cfg.apiPublicUrl.startsWith('https://');

  // ---------- جلسات ----------
  function createSession(user) {
    if (sessions.size >= MAX_SESSIONS) throw new Error('capacity');
    const token = newToken();
    sessions.set(sha256(token), {
      uid: user.id,
      username: user.username,
      avatar: user.avatar || null,
      exp: Date.now() + SESSION_TTL,
    });
    return token;
  }

  function getSession(req) {
    const m = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(req.headers.authorization || '');
    if (!m) return null;
    const key = sha256(m[1]);
    const s = sessions.get(key);
    if (!s) return null;
    if (s.exp < Date.now()) {
      sessions.delete(key);
      return null;
    }
    return { key, ...s };
  }

  const sweeper = setInterval(() => {
    const now = Date.now();
    for (const [k, v] of sessions) if (v.exp < now) sessions.delete(k);
    for (const [k, v] of dlTokens) if (v.exp < now) dlTokens.delete(k);
  }, 60000);
  if (sweeper.unref) sweeper.unref();

  // ---------- أدوات الرد ----------
  function securityHeaders(res) {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'");
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    res.setHeader('Permissions-Policy', 'interest-cohort=()');
  }

  function json(res, status, body) {
    const data = JSON.stringify(body);
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': Buffer.byteLength(data),
    });
    res.end(data);
  }

  function redirect(res, location, extraHeaders = {}) {
    res.writeHead(302, { Location: location, ...extraHeaders });
    res.end();
  }

  function clientIp(req) {
    if (cfg.trustProxy) {
      const cf = req.headers['cf-connecting-ip'];
      if (cf && net.isIP(String(cf))) return String(cf);
      const xff = String(req.headers['x-forwarded-for'] || '')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      const last = xff[xff.length - 1]; // آخر عنوان أضافه البروكسي الموثوق
      if (last && net.isIP(last)) return last;
    }
    return req.socket.remoteAddress || 'unknown';
  }

  // ---------- حالة العضو ----------
  const isOwner = (uid) => cfg.ownerIds.includes(uid);

  async function baseStatus(uid) {
    const gate = backend.getSiteGate();
    const stats = backend.getStats(uid);
    const inGuild = await backend.isInGuild(uid);
    return { gate, stats, inGuild };
  }

  // هل يستطيع هذا العضو تنزيل هذا الملف الآن؟
  function evaluate(rec, uid, st) {
    if (isOwner(uid)) return { ok: true, reason: null };
    if (!rec.enabled) return { ok: false, reason: 'هذا الملف متوقف حاليا.' };
    if (!st.gate.enabled) return { ok: false, reason: 'التنزيل متوقف مؤقتا.' };
    if (!st.inGuild) return { ok: false, reason: 'يجب أن تكون عضوا في السيرفر لتتمكن من التنزيل.' };
    const required = Number(rec.requiredInvites) || 0;
    if (st.stats.total < required) {
      return {
        ok: false,
        reason: fmt(st.gate.notEnoughMessage, {
          required,
          current: st.stats.total,
          missing: Math.max(0, required - st.stats.total),
        }),
      };
    }
    const max = Number(rec.maxPerUser) || 0;
    if (max > 0 && catalog.used(rec.id, uid) >= max) {
      return { ok: false, reason: 'وصلت للحد الأقصى من مرات تنزيل هذا الملف.' };
    }
    return { ok: true, reason: null };
  }

  const canSee = (rec, uid) => isOwner(uid) || (rec.visibility === 'all' && rec.enabled);

  // ---------- المسارات ----------
  function login(req, res) {
    const nonce = crypto.randomBytes(16).toString('base64url');
    const payload = `${nonce}.${Date.now() + STATE_TTL}`;
    const state = `${payload}.${hmac(secret, payload)}`;
    const params = new URLSearchParams({
      client_id: cfg.clientId,
      response_type: 'code',
      redirect_uri: `${cfg.apiPublicUrl}/auth/callback`,
      scope: 'identify',
      state,
      prompt: 'none',
    });
    const cookie = `gate_state=${nonce}; HttpOnly; SameSite=Lax; Path=/auth; Max-Age=600${secureCookie ? '; Secure' : ''}`;
    redirect(res, `https://discord.com/oauth2/authorize?${params}`, { 'Set-Cookie': cookie });
  }

  function verifyState(state, cookieNonce) {
    if (typeof state !== 'string' || state.length > 200 || !cookieNonce) return false;
    const parts = state.split('.');
    if (parts.length !== 3) return false;
    const [nonce, exp, sig] = parts;
    if (!safeEqual(sig, hmac(secret, `${nonce}.${exp}`))) return false;
    if (!(Number(exp) > Date.now())) return false;
    return safeEqual(nonce, cookieNonce);
  }

  async function callback(req, res, query) {
    const clearCookie = `gate_state=; HttpOnly; SameSite=Lax; Path=/auth; Max-Age=0${secureCookie ? '; Secure' : ''}`;
    const fail = (code) => redirect(res, `${cfg.siteUrl}#error=${code}`, { 'Set-Cookie': clearCookie });

    const code = query.get('code');
    const state = query.get('state');
    const cookies = parseCookies(req.headers.cookie);
    if (query.get('error') || !code || code.length > 256) return fail('auth_cancelled');
    if (!verifyState(state, cookies.gate_state)) return fail('bad_state');

    let accessToken = null;
    try {
      const tokenRes = await discordFetch(`${DISCORD_API}/oauth2/token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          client_id: cfg.clientId,
          client_secret: cfg.clientSecret,
          grant_type: 'authorization_code',
          code,
          redirect_uri: `${cfg.apiPublicUrl}/auth/callback`,
        }),
        signal: AbortSignal.timeout(8000),
      });
      if (!tokenRes.ok) return fail('auth_failed');
      const tok = await tokenRes.json();
      accessToken = tok && tok.access_token;
      if (typeof accessToken !== 'string') return fail('auth_failed');

      const meRes = await discordFetch(`${DISCORD_API}/users/@me`, {
        headers: { Authorization: `Bearer ${accessToken}` },
        signal: AbortSignal.timeout(8000),
      });
      if (!meRes.ok) return fail('auth_failed');
      const me = await meRes.json();
      if (!me || !ID_RE.test(String(me.id))) return fail('auth_failed');

      const session = createSession({
        id: String(me.id),
        username: String(me.global_name || me.username || 'user').slice(0, 64),
        avatar: me.avatar ? String(me.avatar) : null,
      });
      // نحن لا نحتاج توكن ديسكورد بعد معرفة الهوية: نلغيه فورا
      discordFetch(`${DISCORD_API}/oauth2/token/revoke`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          client_id: cfg.clientId,
          client_secret: cfg.clientSecret,
          token: accessToken,
          token_type_hint: 'access_token',
        }),
        signal: AbortSignal.timeout(8000),
      }).catch(() => {});

      return redirect(res, `${cfg.siteUrl}#token=${session}`, { 'Set-Cookie': clearCookie });
    } catch {
      return fail('auth_failed');
    }
  }

  async function me(req, res) {
    const s = getSession(req);
    if (!s) return json(res, 401, { error: 'unauthorized' });
    if (!limiter.hit(`me:${s.uid}`, 30, 60000)) return json(res, 429, { error: 'rate_limited' });
    const st = await baseStatus(s.uid);
    return json(res, 200, {
      user: { id: s.uid, username: s.username, avatarUrl: avatarUrl(s.uid, s.avatar) },
      inGuild: st.inGuild,
      stats: st.stats,
      isOwner: isOwner(s.uid),
    });
  }

  const limitText = (n) => (n > 0 ? n : 0);

  async function listFiles(req, res) {
    const s = getSession(req);
    if (!s) return json(res, 401, { error: 'unauthorized' });
    if (!limiter.hit(`files:${s.uid}`, 60, 60000)) return json(res, 429, { error: 'rate_limited' });
    const st = await baseStatus(s.uid);
    const owner = isOwner(s.uid);
    const items = catalog
      .list()
      .filter((f) => canSee(f, s.uid))
      .sort((a, b) => b.createdAt - a.createdAt)
      .map((f) => {
        const ev = evaluate(f, s.uid, st);
        const item = {
          id: f.id,
          name: f.name,
          desc: f.desc,
          size: f.size,
          requiredInvites: Number(f.requiredInvites) || 0,
          maxPerUser: limitText(Number(f.maxPerUser) || 0),
          used: catalog.used(f.id, s.uid),
          visibility: f.visibility,
          enabled: f.enabled,
          iconUrl: f.iconId ? `${cfg.apiPublicUrl}/api/icon/${f.iconId}` : null,
          canDownload: ev.ok,
          reason: ev.reason,
          createdAt: f.createdAt,
        };
        if (owner) item.downloads = Number(f.downloads) || 0;
        return item;
      });
    return json(res, 200, {
      files: items,
      isOwner: owner,
      defaults: { requiredInvites: Number(st.gate.requiredInvites) || 0 },
      limits: { maxFileBytes: catalog.MAX_FILE_BYTES, maxIconBytes: catalog.MAX_ICON_BYTES },
      notice: !st.gate.enabled ? 'التنزيل متوقف مؤقتا.' : !st.inGuild ? 'يجب أن تكون عضوا في السيرفر لتتمكن من التنزيل.' : null,
    });
  }

  async function download(req, res, query) {
    const s = getSession(req);
    if (!s) return json(res, 401, { error: 'unauthorized' });
    if (!limiter.hit(`dl:${s.uid}`, 10, 60000)) return json(res, 429, { error: 'rate_limited' });

    const rec = catalog.get(query.get('file') || '');
    if (!rec || !canSee(rec, s.uid)) return json(res, 404, { error: 'not_found', message: 'الملف غير موجود.' });

    const st = await baseStatus(s.uid);
    const ev = evaluate(rec, s.uid, st);
    if (!ev.ok) return json(res, 403, { error: 'not_eligible', message: ev.reason });

    const stat = await fs.promises.stat(catalog.filePath(rec)).catch(() => null);
    if (!stat || !stat.isFile()) return json(res, 503, { error: 'file_unavailable', message: 'الملف غير متوفر حاليا.' });
    if (dlTokens.size >= MAX_DL_TOKENS) return json(res, 503, { error: 'busy' });

    // توكن واحد فعّال لكل (عضو، ملف)
    for (const [k, v] of dlTokens) if (v.uid === s.uid && v.fileId === rec.id) dlTokens.delete(k);
    const token = newToken();
    dlTokens.set(sha256(token), { uid: s.uid, username: s.username, fileId: rec.id, exp: Date.now() + DL_TTL, counted: false });
    return json(res, 200, { url: `${cfg.apiPublicUrl}/dl/${token}`, message: st.gate.successMessage });
  }

  function parseRange(header, size) {
    const m = /^bytes=(\d*)-(\d*)$/.exec(String(header || '').trim());
    if (!m || (m[1] === '' && m[2] === '')) return null;
    let start;
    let end;
    if (m[1] === '') {
      const n = Number(m[2]);
      if (!(n > 0)) return null;
      start = Math.max(0, size - n);
      end = size - 1;
    } else {
      start = Number(m[1]);
      end = m[2] === '' ? size - 1 : Math.min(Number(m[2]), size - 1);
    }
    if (!(start <= end) || start >= size) return null;
    return { start, end };
  }

  async function serveFile(req, res, token) {
    if (!TOKEN_RE.test(token)) return json(res, 404, { error: 'not_found' });
    const key = sha256(token);
    const t = dlTokens.get(key);
    if (!t || t.exp < Date.now()) {
      dlTokens.delete(key);
      return json(res, 404, { error: 'expired' });
    }
    const rec = catalog.get(t.fileId);
    const fpath = rec && catalog.filePath(rec);
    const stat = fpath ? await fs.promises.stat(fpath).catch(() => null) : null;
    if (!rec || !stat || !stat.isFile()) return json(res, 503, { error: 'file_unavailable' });

    // إعادة فحص الحد وقت البدء
    const max = Number(rec.maxPerUser) || 0;
    if (!isOwner(t.uid) && max > 0 && catalog.used(rec.id, t.uid) >= max) {
      dlTokens.delete(key);
      return json(res, 403, { error: 'limit_reached' });
    }
    t.exp = Date.now() + DL_ACTIVE_TTL; // بعد البدء: يسمح بالاستكمال

    const size = stat.size;
    let start = 0;
    let end = size - 1;
    let status = 200;
    if (req.headers.range) {
      const r = parseRange(req.headers.range, size);
      if (!r) {
        res.writeHead(416, { 'Content-Range': `bytes */${size}` });
        return res.end();
      }
      start = r.start;
      end = r.end;
      status = 206;
    }

    const display = String(rec.name || 'download').replace(/[\r\n"\\/]/g, '_').slice(0, 150);
    const ascii = display.replace(/[^\x20-\x7e]/g, '_');
    const headers = {
      'Content-Type': 'application/octet-stream',
      'Content-Length': size === 0 ? 0 : end - start + 1,
      'Accept-Ranges': 'bytes',
      'Content-Disposition': `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(display)}`,
    };
    if (status === 206) headers['Content-Range'] = `bytes ${start}-${end}/${size}`;
    res.writeHead(status, headers);
    if (size === 0) {
      res.end();
    } else {
      const stream = fs.createReadStream(fpath, { start, end });
      stream.on('error', () => res.destroy());
      res.on('close', () => stream.destroy());
      stream.pipe(res);
    }

    // يُحتسب التنزيل فقط عند اكتمال إرسال الملف كاملا
    res.on('finish', () => {
      if (end !== size - 1 || t.counted) return;
      t.counted = true;
      dlTokens.delete(key);
      try {
        catalog.addUse(rec.id, t.uid);
        backend.recordDownload(t.uid, t.username, rec.name);
      } catch {}
    });
  }

  // ---------- لوحة المالك ----------
  function requireOwner(req, res) {
    const s = getSession(req);
    if (!s) {
      json(res, 401, { error: 'unauthorized' });
      return null;
    }
    if (!isOwner(s.uid)) {
      json(res, 403, { error: 'forbidden' });
      return null;
    }
    if (!limiter.hit(`adm:${s.uid}`, 3000, 60000)) {
      json(res, 429, { error: 'rate_limited' });
      return null;
    }
    return s;
  }

  function readBody(req, max) {
    return new Promise((resolve, reject) => {
      const chunks = [];
      let n = 0;
      req.on('data', (c) => {
        n += c.length;
        if (n > max) {
          reject(Object.assign(new Error('too_large'), { code: 'too_large' }));
          req.destroy();
          return;
        }
        chunks.push(c);
      });
      req.on('end', () => resolve(Buffer.concat(chunks)));
      req.on('error', reject);
    });
  }

  async function readJson(req) {
    const buf = await readBody(req, 16 * 1024);
    try {
      const v = JSON.parse(buf.toString('utf8') || '{}');
      return v && typeof v === 'object' ? v : {};
    } catch {
      return {};
    }
  }

  const errMap = {
    bad_size: [400, 'حجم الملف غير مسموح (الحد 10GB).'],
    busy: [409, 'هناك عمليات رفع كثيرة الآن، حاول بعد قليل.'],
    no_space: [507, 'لا توجد مساحة كافية في السيرفر لهذا الملف.'],
    bad_offset: [409, 'ترتيب الدفعات غير صحيح.'],
    no_upload: [404, 'جلسة الرفع غير موجودة.'],
    incomplete: [409, 'الرفع لم يكتمل.'],
    icon_size: [400, 'حجم الأيقونة غير مسموح (الحد 2MB).'],
    icon_type: [400, 'الأيقونة يجب أن تكون صورة PNG أو JPG أو GIF أو WEBP.'],
    too_large: [413, 'الطلب كبير جدا.'],
  };
  function fail(res, e) {
    const m = errMap[e && e.code];
    if (m) return json(res, m[0], { error: e.code, message: m[1], received: e.received });
    console.error('admin error:', e && e.message);
    return json(res, 500, { error: 'server_error', message: 'حدث خطأ أثناء المعالجة.' });
  }

  async function adminIcon(req, res) {
    const s = requireOwner(req, res);
    if (!s) return;
    const len = Number(req.headers['content-length']);
    if (!Number.isFinite(len) || len <= 0) return json(res, 411, { error: 'length_required' });
    if (len > catalog.MAX_ICON_BYTES) {
      res.setHeader('Connection', 'close');
      return fail(res, { code: 'icon_size' });
    }
    try {
      const buf = await readBody(req, catalog.MAX_ICON_BYTES);
      const id = await catalog.saveIcon(buf);
      return json(res, 200, { iconId: id, url: `${cfg.apiPublicUrl}/api/icon/${id}` });
    } catch (e) {
      return fail(res, e);
    }
  }

  async function adminUploadStart(req, res, query) {
    const s = requireOwner(req, res);
    if (!s) return;
    try {
      const size = Number(query.get('size'));
      const r = await catalog.startUpload(s.uid, String(query.get('name') || 'file').slice(0, 300), size);
      return json(res, 200, r);
    } catch (e) {
      return fail(res, e);
    }
  }

  async function adminUploadChunk(req, res, uploadId, query) {
    const s = requireOwner(req, res);
    if (!s) return;
    const up = catalog.getUpload(uploadId, s.uid);
    if (!up) return json(res, 404, { error: 'no_upload', message: errMap.no_upload[1] });
    const len = Number(req.headers['content-length']);
    const offset = Number(query.get('offset'));
    if (!Number.isInteger(offset) || offset < 0) return json(res, 400, { error: 'bad_request' });
    if (!Number.isFinite(len) || len <= 0 || len > catalog.CHUNK * 2) {
      res.setHeader('Connection', 'close');
      return json(res, len > 0 ? 413 : 411, { error: 'bad_length' });
    }
    try {
      const received = await catalog.writeChunk(up, offset, req, len);
      return json(res, 200, { received });
    } catch (e) {
      if (e && e.code === 'bad_offset') return json(res, 409, { error: 'bad_offset', received: e.received });
      if (!res.writableEnded && !res.destroyed) return fail(res, e);
    }
  }

  async function adminUploadFinish(req, res, uploadId) {
    const s = requireOwner(req, res);
    if (!s) return;
    try {
      const meta = await readJson(req);
      const rec = await catalog.finishUpload(s.uid, uploadId, meta);
      return json(res, 200, { ok: true, id: rec.id });
    } catch (e) {
      return fail(res, e);
    }
  }

  async function adminUploadCancel(req, res, uploadId) {
    const s = requireOwner(req, res);
    if (!s) return;
    catalog.cancelUpload(s.uid, uploadId);
    return json(res, 200, { ok: true });
  }

  async function adminFileUpdate(req, res, fileId) {
    const s = requireOwner(req, res);
    if (!s) return;
    try {
      const patch = await readJson(req);
      const rec = catalog.update(fileId, patch);
      if (!rec) return json(res, 404, { error: 'not_found' });
      return json(res, 200, { ok: true });
    } catch (e) {
      return fail(res, e);
    }
  }

  async function adminFileDelete(req, res, fileId) {
    const s = requireOwner(req, res);
    if (!s) return;
    for (const [k, v] of dlTokens) if (v.fileId === fileId) dlTokens.delete(k);
    return catalog.remove(fileId) ? json(res, 200, { ok: true }) : json(res, 404, { error: 'not_found' });
  }

  async function serveIcon(req, res, iconId) {
    if (!catalog.ID_RE.test(iconId)) return json(res, 404, { error: 'not_found' });
    const mime = catalog.iconMime(iconId);
    const p = catalog.iconPath(iconId);
    const stat = mime ? await fs.promises.stat(p).catch(() => null) : null;
    if (!stat) return json(res, 404, { error: 'not_found' });
    res.writeHead(200, {
      'Content-Type': mime,
      'Content-Length': stat.size,
      'Cache-Control': 'public, max-age=86400, immutable',
      'Cross-Origin-Resource-Policy': 'cross-origin',
    });
    fs.createReadStream(p).on('error', () => res.destroy()).pipe(res);
  }

  // ---------- الموجّه الرئيسي ----------
  async function handle(req, res) {
    securityHeaders(res);
    const ip = clientIp(req);

    const raw = req.url || '/';
    if (raw.length > 2048 || !raw.startsWith('/') || raw.startsWith('//')) {
      return json(res, 400, { error: 'bad_request' });
    }
    const qi = raw.indexOf('?');
    const pathname = qi < 0 ? raw : raw.slice(0, qi);
    const query = new URLSearchParams(qi < 0 ? '' : raw.slice(qi + 1));

    // رفع الدفعات: تحديد المعدل يتم لكل مالك داخل المسار نفسه
    const isChunk = req.method === 'PUT' && pathname.startsWith('/api/admin/upload/');
    if (!isChunk && !limiter.hit(`ip:${ip}`, 240, 60000)) return json(res, 429, { error: 'rate_limited' });

    // CORS: يُسمح لأصل الموقع فقط
    const origin = req.headers.origin;
    if (origin && origin === cfg.siteOrigin) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
    }
    if (req.method === 'OPTIONS') {
      if (origin !== cfg.siteOrigin) return json(res, 403, { error: 'forbidden' });
      res.writeHead(204, {
        'Access-Control-Allow-Methods': 'GET, POST, PUT, OPTIONS',
        'Access-Control-Allow-Headers': 'Authorization, Content-Type',
        'Access-Control-Max-Age': '600',
      });
      return res.end();
    }

    // أحجام الطلبات: دفعات الرفع والأيقونات لها فحصها الخاص، والباقي صغير
    const isIconUpload = req.method === 'POST' && pathname === '/api/admin/icon';
    if (!isChunk && !isIconUpload && Number(req.headers['content-length'] || 0) > 16 * 1024) {
      res.setHeader('Connection', 'close');
      return json(res, 413, { error: 'too_large' });
    }

    const siteOnly = () => origin === cfg.siteOrigin;

    if (req.method === 'GET' && pathname === '/health') return json(res, 200, { ok: true });

    if (req.method === 'GET' && pathname === '/auth/login') {
      if (!limiter.hit(`auth:${ip}`, 20, 60000)) return json(res, 429, { error: 'rate_limited' });
      return login(req, res);
    }
    if (req.method === 'GET' && pathname === '/auth/callback') {
      if (!limiter.hit(`auth:${ip}`, 20, 60000)) return json(res, 429, { error: 'rate_limited' });
      return callback(req, res, query);
    }

    if (req.method === 'GET' && pathname === '/api/me') {
      if (!siteOnly()) return json(res, 403, { error: 'forbidden' });
      return me(req, res);
    }
    if (req.method === 'GET' && pathname === '/api/files') {
      if (!siteOnly()) return json(res, 403, { error: 'forbidden' });
      return listFiles(req, res);
    }
    if (req.method === 'POST' && pathname === '/api/download') {
      if (!siteOnly()) return json(res, 403, { error: 'forbidden' });
      return download(req, res, query);
    }
    if (req.method === 'POST' && pathname === '/api/logout') {
      if (!siteOnly()) return json(res, 403, { error: 'forbidden' });
      const s = getSession(req);
      if (s) sessions.delete(s.key);
      return json(res, 200, { ok: true });
    }

    // ----- لوحة المالك -----
    if (pathname.startsWith('/api/admin/')) {
      if (!siteOnly()) return json(res, 403, { error: 'forbidden' });
      if (req.method === 'POST' && pathname === '/api/admin/icon') return adminIcon(req, res);
      if (req.method === 'POST' && pathname === '/api/admin/upload/start') return adminUploadStart(req, res, query);
      let m = /^\/api\/admin\/upload\/([a-f0-9]{16})$/.exec(pathname);
      if (m && req.method === 'PUT') return adminUploadChunk(req, res, m[1], query);
      m = /^\/api\/admin\/upload\/([a-f0-9]{16})\/finish$/.exec(pathname);
      if (m && req.method === 'POST') return adminUploadFinish(req, res, m[1]);
      m = /^\/api\/admin\/upload\/([a-f0-9]{16})\/cancel$/.exec(pathname);
      if (m && req.method === 'POST') return adminUploadCancel(req, res, m[1]);
      m = /^\/api\/admin\/files\/([a-f0-9]{16})$/.exec(pathname);
      if (m && req.method === 'POST') return adminFileUpdate(req, res, m[1]);
      m = /^\/api\/admin\/files\/([a-f0-9]{16})\/delete$/.exec(pathname);
      if (m && req.method === 'POST') return adminFileDelete(req, res, m[1]);
      return json(res, 404, { error: 'not_found' });
    }

    if (req.method === 'GET' && pathname.startsWith('/api/icon/')) {
      return serveIcon(req, res, pathname.slice('/api/icon/'.length));
    }

    if (req.method === 'GET' && pathname.startsWith('/dl/')) {
      if (!limiter.hit(`dlget:${ip}`, 120, 60000)) return json(res, 429, { error: 'rate_limited' });
      return serveFile(req, res, pathname.slice(4));
    }

    return json(res, 404, { error: 'not_found' });
  }

  const server = http.createServer((req, res) => {
    handle(req, res).catch((e) => {
      console.error('api error:', e && e.message);
      if (!res.headersSent) json(res, 500, { error: 'server_error' });
      else res.destroy();
    });
  });
  server.headersTimeout = 10000;
  server.requestTimeout = 10 * 60 * 1000; // دفعات الرفع (4MB) تحتاج وقتا على الاتصالات البطيئة
  server.keepAliveTimeout = 5000;
  server.maxConnections = 1000;

  return {
    server,
    start: () =>
      new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(cfg.port, '0.0.0.0', () => resolve(server.address().port));
      }),
    stop: () => new Promise((resolve) => server.close(() => resolve())),
    createSession, // للاختبارات
  };
}

module.exports = { createApi };
