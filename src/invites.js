'use strict';

// منطق حساب الدعوات (بدون أي اعتماد على ديسكورد، لسهولة الفحص)

const DAY = 86400000;

// الحساب الوهمي: بوت، أو عمره أقل من الحد، أو بلا صورة (إذا فعّلت الخيار)
function isFakeAccount(user, settings, now = Date.now()) {
  if (user.bot) return true;
  const ageDays = (now - user.createdTimestamp) / DAY;
  if (ageDays < settings.fakeMinAgeDays) return true;
  if (settings.requireAvatar && !user.hasAvatar) return true;
  return false;
}

// إحصائيات شخص معيّن.
// real = من دخلوا عبر دعوته وما زالوا بالسيرفر وحساباتهم غير وهمية (+ التعديل اليدوي)
function statsFor(db, uid) {
  let joined = 0;
  let left = 0;
  let fake = 0;
  let real = 0;
  for (const m of Object.values(db.members)) {
    if (m.inviterId !== uid) continue;
    joined++;
    if (m.fake) fake++;
    else if (m.left) left++;
    else real++;
  }
  const bonus = Number(db.bonus[uid]) || 0;
  return { joined, left, fake, real, bonus, total: Math.max(0, real + bonus) };
}

// تسجيل دخول عضو. أول من دعاه هو من يُحسب له، والدخول المتكرر لا يُحسب مرتين.
function recordJoin(db, { memberId, inviterId, code, fake, now = Date.now() }) {
  const existing = db.members[memberId];
  if (existing) {
    existing.left = false;
    existing.rejoinedAt = now;
    return { counted: false, entry: existing };
  }
  const entry = {
    inviterId: inviterId && inviterId !== memberId ? inviterId : null,
    code: code || null,
    joinedAt: now,
    left: false,
    fake: !!fake,
  };
  db.members[memberId] = entry;
  return { counted: true, entry };
}

function recordLeave(db, memberId, now = Date.now()) {
  const e = db.members[memberId];
  if (!e) return null;
  e.left = true;
  e.leftAt = now;
  return e;
}

// تحديد الدعوة المستخدمة بمقارنة العدّادات قبل وبعد الدخول
function detectUsedInvite(prev, current) {
  const cur = new Map(current.map((i) => [i.code, i]));
  const bumped = [];
  for (const i of current) {
    const before = prev.get(i.code);
    const beforeUses = before ? before.uses : 0;
    if (i.uses > beforeUses) bumped.push(i);
  }
  if (bumped.length === 1) return bumped[0];
  if (bumped.length > 1) return null; // غامض (دخول متزامن)
  // دعوة وصلت للحد الأقصى فاختفت
  const gone = [...prev.values()].filter((p) => !cur.has(p.code) && p.maxUses > 0 && p.uses + 1 >= p.maxUses);
  if (gone.length === 1) return gone[0];
  return null;
}

// استبدال {key} داخل النصوص
function fmt(template, vars) {
  return String(template).replace(/\{(\w+)\}/g, (m, k) => (k in vars ? String(vars[k]) : m));
}

module.exports = { isFakeAccount, statsFor, recordJoin, recordLeave, detectUsedInvite, fmt };
