'use strict';
const fs = require('fs');
const path = require('path');

// قراءة ملف .env بدون أي مكتبة خارجية
function loadEnv(file) {
  const f = file || path.join(process.cwd(), '.env');
  if (!fs.existsSync(f)) return;
  for (const raw of fs.readFileSync(f, 'utf8').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq < 1) continue;
    const key = line.slice(0, eq).trim();
    let val = line.slice(eq + 1).trim();
    if (
      val.length >= 2 &&
      ((val[0] === '"' && val[val.length - 1] === '"') || (val[0] === "'" && val[val.length - 1] === "'"))
    ) {
      val = val.slice(1, -1);
    }
    if (process.env[key] === undefined) process.env[key] = val;
  }
}

const ID_RE = /^\d{15,25}$/;
const LOCAL_RE = /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/;

function buildConfig(env = process.env) {
  const errors = [];
  const req = (k) => {
    const v = (env[k] || '').trim();
    if (!v) errors.push(`المتغير ${k} ناقص في ملف .env`);
    return v;
  };

  const token = req('DISCORD_TOKEN');
  const clientId = req('CLIENT_ID');
  const guildId = req('GUILD_ID');
  const clientSecret = req('CLIENT_SECRET');
  const sessionSecret = req('SESSION_SECRET');
  const ownersRaw = req('OWNER_IDS');
  let apiPublicUrl = req('API_PUBLIC_URL').replace(/\/+$/, '');
  const siteUrlRaw = req('SITE_URL');

  if (clientId && !ID_RE.test(clientId)) errors.push('CLIENT_ID غير صحيح');
  if (guildId && !ID_RE.test(guildId)) errors.push('GUILD_ID غير صحيح');
  if (sessionSecret && sessionSecret.length < 32) errors.push('SESSION_SECRET يجب أن يكون 32 حرفا على الأقل');

  const ownerIds = ownersRaw.split(',').map((s) => s.trim()).filter(Boolean);
  for (const id of ownerIds) if (!ID_RE.test(id)) errors.push(`آيدي مالك غير صحيح: ${id}`);

  if (apiPublicUrl && !/^https:\/\/[^/\s]+$/.test(apiPublicUrl) && !LOCAL_RE.test(apiPublicUrl)) {
    errors.push('API_PUBLIC_URL يجب أن يبدأ بـ https:// ويكون بدون مسار (مثل https://api.example.com)');
  }

  let siteUrl = '';
  let siteOrigin = '';
  if (siteUrlRaw) {
    try {
      const u = new URL(siteUrlRaw);
      const ok = u.protocol === 'https:' || LOCAL_RE.test(u.origin);
      if (!ok) errors.push('SITE_URL يجب أن يبدأ بـ https://');
      siteOrigin = u.origin;
      siteUrl = u.origin + (u.pathname.endsWith('/') ? u.pathname : u.pathname + '/');
    } catch {
      errors.push('SITE_URL غير صحيح');
    }
  }

  const port = Number(env.PORT || 3000);
  if (!Number.isInteger(port) || port < 1 || port > 65535) errors.push('PORT غير صحيح');

  if (errors.length) throw new Error(errors.join('\n'));

  return {
    token,
    clientId,
    guildId,
    clientSecret,
    sessionSecret,
    ownerIds,
    port,
    apiPublicUrl,
    siteUrl,
    siteOrigin,
    downloadFile: path.resolve(env.DOWNLOAD_FILE || './private/download.zip'),
    trustProxy: String(env.TRUST_PROXY || '').toLowerCase() === 'true',
    dataFile: path.resolve(env.DATA_FILE || './data/db.json'),
  };
}

module.exports = { loadEnv, buildConfig };
