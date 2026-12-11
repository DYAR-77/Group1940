'use strict';
const fs = require('fs');
const path = require('path');

const DEFAULTS = () => ({
  version: 1,
  settings: {
    fakeMinAgeDays: 7,
    requireAvatar: false,
    logChannelId: null,
    staffRoleIds: [],
    ticketParentId: null,
    maxOpenTicketsPerUser: 1,
    panelTitle: 'مركز الدعم',
    panelDescription: 'اختر القسم المناسب من القائمة أدناه لفتح تذكرة.',
    lowMessage:
      'لا تملك العدد الكافي من الدعوات.\nالمطلوب: {required} — لديك حاليا: {current} — المتبقي: {missing}.',
  },
  site: {
    enabled: true,
    requiredInvites: 5,
    fileName: 'download.zip',
    notEnoughMessage:
      'ليس لديك العدد الكافي من الدعوات. يجب أن يكون لديك {required} دعوات، ولديك حاليا {current}.',
    successMessage: 'تم التحقق بنجاح، بدأ التنزيل الآن.',
  },
  categories: {},
  members: {}, // memberId -> { inviterId, code, joinedAt, left, fake }
  bonus: {}, // userId -> number (تعديل يدوي)
  tickets: {}, // channelId -> { userId, categoryId, createdAt, claimedBy }
  downloads: { total: 0, recent: [] },
  files: {}, // fileId -> { id, name, desc, size, requiredInvites, maxPerUser, visibility, enabled, iconId, ... }
  fileDl: {}, // fileId -> { userId -> عدد مرات التنزيل المكتملة }
  icons: {}, // iconId -> { mime, at }
});

class Store {
  constructor(file) {
    this.file = file;
    this.data = DEFAULTS();
    this.timer = null;
  }

  load() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tryRead = (f) => {
      try {
        return JSON.parse(fs.readFileSync(f, 'utf8'));
      } catch {
        return null;
      }
    };
    let loaded = null;
    if (fs.existsSync(this.file)) {
      loaded = tryRead(this.file);
      if (!loaded) {
        // الملف تالف: نحفظ نسخة منه ونحاول النسخة الاحتياطية
        try {
          fs.copyFileSync(this.file, `${this.file}.corrupt-${Date.now()}`);
        } catch {}
        loaded = tryRead(`${this.file}.bak`);
      }
    }
    const d = DEFAULTS();
    if (loaded && typeof loaded === 'object') {
      d.settings = { ...d.settings, ...(loaded.settings || {}) };
      d.site = { ...d.site, ...(loaded.site || {}) };
      for (const k of ['categories', 'members', 'bonus', 'tickets', 'files', 'fileDl', 'icons']) {
        if (loaded[k] && typeof loaded[k] === 'object') d[k] = loaded[k];
      }
      if (loaded.downloads && typeof loaded.downloads === 'object') {
        d.downloads = { total: Number(loaded.downloads.total) || 0, recent: loaded.downloads.recent || [] };
      }
    }
    this.data = d;
    return this;
  }

  save() {
    if (this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      try {
        this.flush();
      } catch (e) {
        console.error('فشل حفظ البيانات:', e.message);
      }
    }, 500);
    if (this.timer.unref) this.timer.unref();
  }

  flush() {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    const tmp = `${this.file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.data));
    if (fs.existsSync(this.file)) {
      try {
        fs.copyFileSync(this.file, `${this.file}.bak`);
      } catch {}
    }
    fs.renameSync(tmp, this.file);
  }
}

module.exports = { Store, DEFAULTS };
