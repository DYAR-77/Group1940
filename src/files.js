'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

// =====================================================================
//  كتالوج الملفات: كل الملفات والأيقونات والإعدادات تُحفظ داخل مجلد data
//  (data/db.json + data/files + data/icons) وتبقى كما هي عند تحديث الموقع أو البوت.
// =====================================================================

const MAX_FILE_BYTES = 10 * 1024 * 1024 * 1024; // 10GB
const MAX_ICON_BYTES = 2 * 1024 * 1024; // 2MB
const CHUNK = 4 * 1024 * 1024; // حجم الدفعة عند الرفع
const MAX_UPLOADS = 3;
const UPLOAD_IDLE_MS = 6 * 60 * 60 * 1000;
const ID_RE = /^[a-f0-9]{16}$/;

const newId = () => crypto.randomBytes(8).toString('hex');

function cleanName(s, fallback = 'file') {
  let n = String(s == null ? '' : s)
    .replace(/[\u0000-\u001f\u007f"\\/<>:|?*]/g, '_')
    .trim()
    .slice(0, 150);
  if (!n || /^\.+$/.test(n)) n = fallback;
  return n;
}

function int(v, min, max, def) {
  const n = Math.floor(Number(v));
  if (!Number.isFinite(n)) return def;
  return Math.min(max, Math.max(min, n));
}

// التعرف على نوع الصورة من محتواها (لا نثق بالامتداد ولا بالـContent-Type)
function sniffImage(buf) {
  if (buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'image/png';
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.length >= 6 && buf.slice(0, 4).toString('latin1') === 'GIF8') return 'image/gif';
  if (buf.length >= 12 && buf.slice(0, 4).toString('latin1') === 'RIFF' && buf.slice(8, 12).toString('latin1') === 'WEBP') return 'image/webp';
  return null;
}

function createCatalog({ cfg, store }) {
  const dataDir = path.dirname(cfg.dataFile);
  const dirs = {
    files: path.join(dataDir, 'files'),
    icons: path.join(dataDir, 'icons'),
    parts: path.join(dataDir, 'uploads'),
  };
  for (const d of Object.values(dirs)) fs.mkdirSync(d, { recursive: true });

  // ملفات رفع غير مكتملة من تشغيل سابق: تُحذف
  for (const f of fs.readdirSync(dirs.parts)) {
    try { fs.unlinkSync(path.join(dirs.parts, f)); } catch {}
  }

  const uploads = new Map(); // uploadId -> { uid, name, size, received, part, busy, last }

  const db = () => store.data;
  const get = (id) => (typeof id === 'string' && ID_RE.test(id) ? db().files[id] || null : null);
  const list = () => Object.values(db().files);
  const filePath = (rec) => rec.legacyPath || path.join(dirs.files, rec.id);
  const iconPath = (iconId) => path.join(dirs.icons, iconId);
  const used = (fileId, uid) => Number((db().fileDl[fileId] || {})[uid]) || 0;

  function addUse(fileId, uid) {
    const rec = get(fileId);
    if (!rec) return;
    const m = db().fileDl[fileId] || (db().fileDl[fileId] = {});
    m[uid] = (Number(m[uid]) || 0) + 1;
    rec.downloads = (Number(rec.downloads) || 0) + 1;
    store.save();
  }

  // تنظيف وفحص بيانات الملف القادمة من المالك
  function sanitizeMeta(m, cur) {
    const out = {};
    out.name = cleanName(m.name, cur ? cur.name : 'file');
    out.desc = String(m.desc == null ? '' : m.desc).replace(/\r\n?/g, '\n').slice(0, 1000);
    out.requiredInvites = int(m.requiredInvites, 0, 100000, cur ? cur.requiredInvites : 0);
    out.maxPerUser = int(m.maxPerUser, 0, 100000, cur ? cur.maxPerUser : 0);
    out.visibility = m.visibility === 'owners' ? 'owners' : 'all';
    out.enabled = m.enabled === false ? false : true;
    return out;
  }

  function validIcon(iconId) {
    return typeof iconId === 'string' && ID_RE.test(iconId) && fs.existsSync(iconPath(iconId));
  }

  function removeIconFile(iconId) {
    if (!iconId) return;
    const stillUsed = list().some((f) => f.iconId === iconId);
    if (!stillUsed) fs.promises.unlink(iconPath(iconId)).catch(() => {});
  }

  // ---------- الأيقونات ----------
  async function saveIcon(buf) {
    if (!buf.length || buf.length > MAX_ICON_BYTES) throw Object.assign(new Error('icon_size'), { code: 'icon_size' });
    const mime = sniffImage(buf);
    if (!mime) throw Object.assign(new Error('icon_type'), { code: 'icon_type' });
    const id = newId();
    await fs.promises.writeFile(iconPath(id), buf);
    db().icons[id] = { mime, at: Date.now() };
    store.save();
    return id;
  }
  const iconMime = (iconId) => (db().icons[iconId] || {}).mime || null;

  // ---------- الرفع على دفعات ----------
  async function startUpload(uid, name, size) {
    if (!Number.isFinite(size) || size < 0 || size > MAX_FILE_BYTES) throw Object.assign(new Error('size'), { code: 'bad_size' });
    if (uploads.size >= MAX_UPLOADS) throw Object.assign(new Error('busy'), { code: 'busy' });
    // فحص المساحة المتاحة
    try {
      if (fs.promises.statfs) {
        const s = await fs.promises.statfs(dirs.parts);
        const free = Number(s.bavail) * Number(s.bsize);
        const pending = [...uploads.values()].reduce((a, u) => a + (u.size - u.received), 0);
        if (free - pending < size + 50 * 1024 * 1024) {
          throw Object.assign(new Error('no_space'), { code: 'no_space', free });
        }
      }
    } catch (e) {
      if (e.code === 'no_space') throw e;
    }
    const id = newId();
    const part = path.join(dirs.parts, `${id}.part`);
    await fs.promises.writeFile(part, '', { flag: 'wx' });
    uploads.set(id, { uid, name: cleanName(name), size, received: 0, part, busy: false, last: Date.now() });
    return { uploadId: id, chunk: CHUNK };
  }

  const getUpload = (id, uid) => {
    const u = uploads.get(id);
    return u && u.uid === uid ? u : null;
  };

  function writeChunk(up, offset, req, len) {
    return new Promise((resolve, reject) => {
      if (up.busy) return reject(Object.assign(new Error('busy'), { code: 'busy' }));
      if (offset !== up.received) return reject(Object.assign(new Error('offset'), { code: 'bad_offset', received: up.received }));
      if (offset + len > up.size) return reject(Object.assign(new Error('overflow'), { code: 'bad_size' }));
      up.busy = true;
      const ws = fs.createWriteStream(up.part, { flags: 'r+', start: offset });
      let got = 0;
      let done = false;
      const fail = (e) => {
        if (done) return;
        done = true;
        up.busy = false;
        try { req.unpipe(ws); } catch {}
        ws.destroy();
        reject(e instanceof Error ? e : new Error('upload_failed'));
      };
      req.on('data', (c) => {
        got += c.length;
        if (got > len) fail(new Error('too_big'));
      });
      req.on('close', () => { if (!req.complete) fail(new Error('aborted')); });
      req.on('error', fail);
      ws.on('error', (e) => fail(Object.assign(e, { code: e.code === 'ENOSPC' ? 'no_space' : e.code })));
      ws.on('finish', () => {
        if (done) return;
        if (got !== len) return fail(new Error('short'));
        done = true;
        up.busy = false;
        up.received = offset + len;
        up.last = Date.now();
        resolve(up.received);
      });
      req.pipe(ws);
    });
  }

  async function finishUpload(uid, uploadId, meta) {
    const up = getUpload(uploadId, uid);
    if (!up) throw Object.assign(new Error('no_upload'), { code: 'no_upload' });
    if (up.busy) throw Object.assign(new Error('busy'), { code: 'busy' });
    if (up.received !== up.size) throw Object.assign(new Error('incomplete'), { code: 'incomplete', received: up.received });
    await fs.promises.truncate(up.part, up.size);
    const id = newId();
    await fs.promises.rename(up.part, path.join(dirs.files, id));
    uploads.delete(uploadId);
    const m = sanitizeMeta({ name: up.name, ...meta }, null);
    const rec = {
      id,
      ...m,
      size: up.size,
      iconId: validIcon(meta.iconId) ? meta.iconId : null,
      createdAt: Date.now(),
      downloads: 0,
    };
    db().files[id] = rec;
    store.save();
    return rec;
  }

  function cancelUpload(uid, uploadId) {
    const up = getUpload(uploadId, uid);
    if (!up) return;
    uploads.delete(uploadId);
    fs.promises.unlink(up.part).catch(() => {});
  }

  // رفع متوقف منذ مدة طويلة: يُحذف
  const sweeper = setInterval(() => {
    const now = Date.now();
    for (const [id, u] of uploads) {
      if (!u.busy && now - u.last > UPLOAD_IDLE_MS) {
        uploads.delete(id);
        fs.promises.unlink(u.part).catch(() => {});
      }
    }
  }, 10 * 60 * 1000);
  if (sweeper.unref) sweeper.unref();

  // ---------- تعديل وحذف ----------
  function update(id, patch) {
    const rec = get(id);
    if (!rec) return null;
    const m = sanitizeMeta({ ...rec, ...patch }, rec);
    Object.assign(rec, m);
    if (patch.clearIcon) {
      const old = rec.iconId;
      rec.iconId = null;
      removeIconFile(old);
    } else if (patch.iconId && validIcon(patch.iconId)) {
      const old = rec.iconId;
      rec.iconId = patch.iconId;
      if (old && old !== patch.iconId) removeIconFile(old);
    }
    store.save();
    return rec;
  }

  function remove(id) {
    const rec = get(id);
    if (!rec) return false;
    delete db().files[id];
    delete db().fileDl[id];
    if (!rec.legacyPath) fs.promises.unlink(path.join(dirs.files, id)).catch(() => {});
    removeIconFile(rec.iconId);
    store.save();
    return true;
  }

  // ترحيل: إن كان عندك ملف التنزيل القديم (DOWNLOAD_FILE) ولا توجد ملفات، نضيفه تلقائيا
  function migrateLegacy() {
    if (list().length) return;
    try {
      const st = fs.statSync(cfg.downloadFile);
      if (!st.isFile()) return;
      const id = newId();
      const site = db().site;
      db().files[id] = {
        id,
        name: cleanName(site.fileName, 'download.zip'),
        desc: '',
        requiredInvites: Number(site.requiredInvites) || 0,
        maxPerUser: 0,
        visibility: 'all',
        enabled: true,
        size: st.size,
        iconId: null,
        legacyPath: cfg.downloadFile,
        createdAt: Date.now(),
        downloads: 0,
      };
      store.save();
    } catch {}
  }
  migrateLegacy();

  // أيقونات غير مستخدمة (أقدم من ساعة): تُحذف
  for (const [iid, meta] of Object.entries(db().icons)) {
    if (!list().some((f) => f.iconId === iid) && Date.now() - (meta.at || 0) > 3600000) {
      delete db().icons[iid];
      fs.promises.unlink(iconPath(iid)).catch(() => {});
    }
  }

  return {
    dirs, CHUNK, MAX_FILE_BYTES, MAX_ICON_BYTES, ID_RE,
    get, list, filePath, used, addUse,
    saveIcon, iconPath, iconMime,
    startUpload, getUpload, writeChunk, finishUpload, cancelUpload,
    update, remove, sanitizeMeta, validIcon,
  };
}

module.exports = { createCatalog, cleanName, sniffImage, MAX_FILE_BYTES, MAX_ICON_BYTES, CHUNK };
