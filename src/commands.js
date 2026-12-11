'use strict';
const crypto = require('crypto');
const {
  SlashCommandBuilder,
  PermissionFlagsBits,
  ChannelType,
  EmbedBuilder,
  MessageFlags,
} = require('discord.js');
const { statsFor } = require('./invites');
const { panelPayload } = require('./tickets');

const EPHEMERAL = MessageFlags.Ephemeral;
const ADMIN = PermissionFlagsBits.Administrator;
const TEXT_TYPES = [ChannelType.GuildText, ChannelType.GuildAnnouncement];

// خيارات القسم المشتركة بين add و edit
function categoryOptions(sc, { forEdit }) {
  if (forEdit) {
    sc.addStringOption((o) =>
      o.setName('id').setDescription('القسم').setRequired(true).setAutocomplete(true),
    );
    sc.addStringOption((o) => o.setName('name').setDescription('الاسم الجديد').setMaxLength(60));
    sc.addIntegerOption((o) =>
      o.setName('required_invites').setDescription('عدد الدعوات الحقيقية المطلوب (0 = بدون شرط)').setMinValue(0).setMaxValue(10000),
    );
  } else {
    sc.addStringOption((o) => o.setName('name').setDescription('اسم القسم').setRequired(true).setMaxLength(60));
    sc.addIntegerOption((o) =>
      o
        .setName('required_invites')
        .setDescription('عدد الدعوات الحقيقية المطلوب (0 = بدون شرط)')
        .setRequired(true)
        .setMinValue(0)
        .setMaxValue(10000),
    );
  }
  return sc
    .addStringOption((o) => o.setName('link').setDescription('الرابط الذي يرسله البوت عند اكتمال الدعوات').setMaxLength(500))
    .addStringOption((o) =>
      o
        .setName('message')
        .setDescription('الرسالة (استخدم \\n لسطر جديد، ويمكنك استخدام {user} {required} {current})')
        .setMaxLength(1500),
    )
    .addChannelOption((o) =>
      o.setName('mention_channel').setDescription('روم يُمنشن في نهاية الرسالة').addChannelTypes(...TEXT_TYPES),
    )
    .addStringOption((o) => o.setName('emoji').setDescription('إيموجي القسم').setMaxLength(60))
    .addStringOption((o) => o.setName('description').setDescription('وصف القسم في القائمة').setMaxLength(100))
    .addStringOption((o) =>
      o.setName('low_message').setDescription('رسالة عدم كفاية الدعوات (اتركه للافتراضي)').setMaxLength(1500),
    )
    .addChannelOption((o) =>
      o.setName('parent').setDescription('كاتيجوري فتح التذاكر لهذا القسم').addChannelTypes(ChannelType.GuildCategory),
    );
}

const definitions = [
  new SlashCommandBuilder()
    .setName('invites')
    .setDescription('عرض إحصائيات الدعوات')
    .addUserOption((o) => o.setName('user').setDescription('العضو (اختياري)')),

  new SlashCommandBuilder()
    .setName('panel')
    .setDescription('إرسال لوحة فتح التذاكر')
    .setDefaultMemberPermissions(ADMIN)
    .addChannelOption((o) => o.setName('channel').setDescription('القناة (الحالية افتراضيا)').addChannelTypes(...TEXT_TYPES)),

  new SlashCommandBuilder()
    .setName('category')
    .setDescription('إدارة أقسام التذاكر')
    .setDefaultMemberPermissions(ADMIN)
    .addSubcommand((sc) => categoryOptions(sc.setName('add').setDescription('إضافة قسم'), { forEdit: false }))
    .addSubcommand((sc) => categoryOptions(sc.setName('edit').setDescription('تعديل قسم'), { forEdit: true }))
    .addSubcommand((sc) =>
      sc
        .setName('remove')
        .setDescription('حذف قسم')
        .addStringOption((o) => o.setName('id').setDescription('القسم').setRequired(true).setAutocomplete(true)),
    )
    .addSubcommand((sc) => sc.setName('list').setDescription('عرض الأقسام')),

  new SlashCommandBuilder()
    .setName('site')
    .setDescription('إعدادات الموقع (شرط التنزيل)')
    .setDefaultMemberPermissions(ADMIN)
    .addSubcommand((sc) =>
      sc
        .setName('set')
        .setDescription('تعديل إعدادات الموقع')
        .addIntegerOption((o) =>
          o.setName('required_invites').setDescription('عدد الدعوات المطلوب للتنزيل').setMinValue(0).setMaxValue(10000),
        )
        .addStringOption((o) =>
          o
            .setName('not_enough_message')
            .setDescription('رسالة عدم الكفاية ({required} {current} {missing})')
            .setMaxLength(1000),
        )
        .addStringOption((o) => o.setName('success_message').setDescription('رسالة نجاح التنزيل').setMaxLength(500))
        .addStringOption((o) => o.setName('file_name').setDescription('اسم الملف عند التنزيل').setMaxLength(100))
        .addBooleanOption((o) => o.setName('enabled').setDescription('تشغيل أو إيقاف التنزيل')),
    )
    .addSubcommand((sc) => sc.setName('show').setDescription('عرض إعدادات الموقع')),

  new SlashCommandBuilder()
    .setName('settings')
    .setDescription('إعدادات البوت العامة')
    .setDefaultMemberPermissions(ADMIN)
    .addSubcommand((sc) =>
      sc
        .setName('set')
        .setDescription('تعديل الإعدادات')
        .addIntegerOption((o) =>
          o.setName('fake_min_age_days').setDescription('أقل عمر حساب (بالأيام) ليُحتسب حقيقيا').setMinValue(0).setMaxValue(365),
        )
        .addBooleanOption((o) => o.setName('require_avatar').setDescription('اعتبار الحساب بلا صورة وهميا'))
        .addChannelOption((o) => o.setName('log_channel').setDescription('قناة السجلات').addChannelTypes(...TEXT_TYPES))
        .addChannelOption((o) =>
          o.setName('ticket_parent').setDescription('كاتيجوري التذاكر الافتراضي').addChannelTypes(ChannelType.GuildCategory),
        )
        .addIntegerOption((o) =>
          o.setName('max_open_tickets').setDescription('أقصى عدد تذاكر مفتوحة للعضو (0 = بلا حد)').setMinValue(0).setMaxValue(20),
        )
        .addRoleOption((o) => o.setName('add_staff_role').setDescription('إضافة رتبة طاقم'))
        .addRoleOption((o) => o.setName('remove_staff_role').setDescription('إزالة رتبة طاقم'))
        .addStringOption((o) => o.setName('panel_title').setDescription('عنوان لوحة التذاكر').setMaxLength(100))
        .addStringOption((o) => o.setName('panel_description').setDescription('وصف لوحة التذاكر').setMaxLength(1000))
        .addStringOption((o) =>
          o.setName('low_message').setDescription('رسالة عدم الكفاية الافتراضية للتذاكر').setMaxLength(1000),
        ),
    )
    .addSubcommand((sc) => sc.setName('show').setDescription('عرض الإعدادات')),

  new SlashCommandBuilder()
    .setName('invites-adjust')
    .setDescription('تعديل يدوي لرصيد دعوات عضو')
    .setDefaultMemberPermissions(ADMIN)
    .addSubcommand((sc) =>
      sc
        .setName('add')
        .setDescription('إضافة رصيد')
        .addUserOption((o) => o.setName('user').setDescription('العضو').setRequired(true))
        .addIntegerOption((o) => o.setName('amount').setDescription('العدد').setRequired(true).setMinValue(1).setMaxValue(100000)),
    )
    .addSubcommand((sc) =>
      sc
        .setName('remove')
        .setDescription('خصم رصيد')
        .addUserOption((o) => o.setName('user').setDescription('العضو').setRequired(true))
        .addIntegerOption((o) => o.setName('amount').setDescription('العدد').setRequired(true).setMinValue(1).setMaxValue(100000)),
    )
    .addSubcommand((sc) =>
      sc
        .setName('reset')
        .setDescription('تصفير التعديل اليدوي لعضو')
        .addUserOption((o) => o.setName('user').setDescription('العضو').setRequired(true)),
    ),
].map((d) => d.toJSON());

// ---------- أدوات ----------

const nl = (s) => (s == null ? s : String(s).replace(/\\n/g, '\n'));

function validUrl(s) {
  try {
    const u = new URL(s);
    return u.protocol === 'https:' || u.protocol === 'http:';
  } catch {
    return false;
  }
}

function validEmoji(s) {
  if (/^<a?:\w{2,32}:\d{15,25}>$/.test(s)) return true;
  return /^\p{Extended_Pictographic}/u.test(s);
}

function ownerOnly(i, cfg) {
  if (cfg.ownerIds.includes(i.user.id)) return true;
  i.reply({ content: 'هذا الأمر للمالكين فقط.', flags: EPHEMERAL }).catch(() => {});
  return false;
}

function reply(i, content) {
  return i.reply({ content, flags: EPHEMERAL });
}

// ---------- المعالجات ----------

async function handleInvites(i, { store }) {
  const target = i.options.getUser('user') || i.user;
  const s = statsFor(store.data, target.id);
  const embed = new EmbedBuilder()
    .setColor(0x7c3aed)
    .setTitle(`دعوات ${target.username}`)
    .addFields(
      { name: 'الإجمالي المحتسب', value: String(s.total), inline: true },
      { name: 'دعوات حقيقية', value: String(s.real), inline: true },
      { name: 'تعديل يدوي', value: String(s.bonus), inline: true },
      { name: 'دخلوا عبره', value: String(s.joined), inline: true },
      { name: 'غادروا', value: String(s.left), inline: true },
      { name: 'حسابات وهمية', value: String(s.fake), inline: true },
    );
  return i.reply({ embeds: [embed], flags: EPHEMERAL });
}

async function handlePanel(i, ctx) {
  if (!ownerOnly(i, ctx.cfg)) return;
  const payload = panelPayload(ctx.store);
  if (!payload) return reply(i, 'أضف قسما واحدا على الأقل أولا باستخدام /category add');
  const ch = i.options.getChannel('channel') || i.channel;
  await i.deferReply({ flags: EPHEMERAL });
  try {
    await ch.send(payload);
    return i.editReply({ content: `تم إرسال اللوحة في <#${ch.id}>` });
  } catch {
    return i.editReply({ content: 'تعذر الإرسال. تأكد من صلاحيات البوت في القناة.' });
  }
}

function readCategoryFields(i, current) {
  const out = {};
  const name = i.options.getString('name');
  if (name) out.label = name;
  const req = i.options.getInteger('required_invites');
  if (req !== null) out.requiredInvites = req;

  const link = i.options.getString('link');
  if (link !== null) {
    if (link === '-' ) out.link = null;
    else if (!validUrl(link)) return { error: 'الرابط غير صحيح (يجب أن يبدأ بـ https://). اكتب - لإزالته.' };
    else out.link = link;
  }
  const msg = i.options.getString('message');
  if (msg !== null) out.message = nl(msg);
  const low = i.options.getString('low_message');
  if (low !== null) out.lowMessage = nl(low);
  const emoji = i.options.getString('emoji');
  if (emoji !== null) {
    if (emoji === '-') out.emoji = null;
    else if (!validEmoji(emoji)) return { error: 'الإيموجي غير صحيح.' };
    else out.emoji = emoji;
  }
  const desc = i.options.getString('description');
  if (desc !== null) out.description = desc;
  const mention = i.options.getChannel('mention_channel');
  if (mention) out.mentionChannelId = mention.id;
  const parent = i.options.getChannel('parent');
  if (parent) out.parentId = parent.id;
  return { fields: out };
}

async function handleCategory(i, ctx) {
  if (!ownerOnly(i, ctx.cfg)) return;
  const { store } = ctx;
  const sub = i.options.getSubcommand();
  const cats = store.data.categories;

  if (sub === 'list') {
    const list = Object.values(cats);
    if (!list.length) return reply(i, 'لا توجد أقسام بعد.');
    const text = list
      .map(
        (c) =>
          `**${c.emoji ? c.emoji + ' ' : ''}${c.label}** — الدعوات المطلوبة: ${c.requiredInvites}${
            c.link ? ' — برابط' : ''
          }${c.mentionChannelId ? ` — منشن <#${c.mentionChannelId}>` : ''}`,
      )
      .join('\n');
    return reply(i, text);
  }

  if (sub === 'remove') {
    const id = i.options.getString('id');
    if (!cats[id]) return reply(i, 'القسم غير موجود.');
    const label = cats[id].label;
    delete cats[id];
    store.save();
    return reply(i, `تم حذف القسم: ${label}`);
  }

  if (sub === 'add') {
    if (Object.keys(cats).length >= 25) return reply(i, 'الحد الأقصى 25 قسما.');
    const r = readCategoryFields(i);
    if (r.error) return reply(i, r.error);
    const id = 'c' + crypto.randomBytes(4).toString('hex');
    cats[id] = {
      id,
      label: 'قسم',
      requiredInvites: 0,
      link: null,
      message: null,
      lowMessage: null,
      emoji: null,
      description: null,
      mentionChannelId: null,
      parentId: null,
      ...r.fields,
    };
    store.save();
    return reply(i, `تمت إضافة القسم **${cats[id].label}**. أرسل اللوحة بالأمر /panel`);
  }

  if (sub === 'edit') {
    const id = i.options.getString('id');
    if (!cats[id]) return reply(i, 'القسم غير موجود.');
    const r = readCategoryFields(i);
    if (r.error) return reply(i, r.error);
    Object.assign(cats[id], r.fields);
    store.save();
    return reply(i, `تم تعديل القسم **${cats[id].label}**. أعد إرسال اللوحة بالأمر /panel لتحديث القائمة.`);
  }
}

async function handleSite(i, ctx) {
  if (!ownerOnly(i, ctx.cfg)) return;
  const { store } = ctx;
  const site = store.data.site;
  if (i.options.getSubcommand() === 'show') {
    return reply(
      i,
      [
        `الحالة: ${site.enabled ? 'يعمل' : 'متوقف'}`,
        `الدعوات المطلوبة: ${site.requiredInvites}`,
        `اسم الملف: ${site.fileName}`,
        `رسالة عدم الكفاية: ${site.notEnoughMessage}`,
        `رسالة النجاح: ${site.successMessage}`,
        `إجمالي التنزيلات: ${store.data.downloads.total}`,
      ].join('\n'),
    );
  }
  const req = i.options.getInteger('required_invites');
  if (req !== null) site.requiredInvites = req;
  const ne = i.options.getString('not_enough_message');
  if (ne !== null) site.notEnoughMessage = nl(ne);
  const ok = i.options.getString('success_message');
  if (ok !== null) site.successMessage = nl(ok);
  const fn = i.options.getString('file_name');
  if (fn !== null) site.fileName = fn.replace(/[\r\n"\\/]/g, '_').slice(0, 100) || site.fileName;
  const en = i.options.getBoolean('enabled');
  if (en !== null) site.enabled = en;
  store.save();
  return reply(i, 'تم حفظ إعدادات الموقع.');
}

async function handleSettings(i, ctx) {
  if (!ownerOnly(i, ctx.cfg)) return;
  const { store } = ctx;
  const s = store.data.settings;
  if (i.options.getSubcommand() === 'show') {
    return reply(
      i,
      [
        `أقل عمر حساب: ${s.fakeMinAgeDays} يوم`,
        `اشتراط الصورة: ${s.requireAvatar ? 'نعم' : 'لا'}`,
        `قناة السجلات: ${s.logChannelId ? `<#${s.logChannelId}>` : 'غير محددة'}`,
        `كاتيجوري التذاكر: ${s.ticketParentId ? `<#${s.ticketParentId}>` : 'غير محدد'}`,
        `أقصى تذاكر للعضو: ${s.maxOpenTicketsPerUser || 'بلا حد'}`,
        `رتب الطاقم: ${s.staffRoleIds.length ? s.staffRoleIds.map((r) => `<@&${r}>`).join(' ') : 'لا يوجد'}`,
      ].join('\n'),
    );
  }
  const age = i.options.getInteger('fake_min_age_days');
  if (age !== null) s.fakeMinAgeDays = age;
  const av = i.options.getBoolean('require_avatar');
  if (av !== null) s.requireAvatar = av;
  const log = i.options.getChannel('log_channel');
  if (log) s.logChannelId = log.id;
  const parent = i.options.getChannel('ticket_parent');
  if (parent) s.ticketParentId = parent.id;
  const max = i.options.getInteger('max_open_tickets');
  if (max !== null) s.maxOpenTicketsPerUser = max;
  const add = i.options.getRole('add_staff_role');
  if (add && !s.staffRoleIds.includes(add.id)) s.staffRoleIds.push(add.id);
  const rem = i.options.getRole('remove_staff_role');
  if (rem) s.staffRoleIds = s.staffRoleIds.filter((r) => r !== rem.id);
  const pt = i.options.getString('panel_title');
  if (pt !== null) s.panelTitle = pt;
  const pd = i.options.getString('panel_description');
  if (pd !== null) s.panelDescription = nl(pd);
  const lm = i.options.getString('low_message');
  if (lm !== null) s.lowMessage = nl(lm);
  store.save();
  return reply(i, 'تم حفظ الإعدادات. ملاحظة: تغيير شرط الحساب الوهمي يسري على الداخلين الجدد فقط.');
}

async function handleAdjust(i, ctx) {
  if (!ownerOnly(i, ctx.cfg)) return;
  const { store } = ctx;
  const sub = i.options.getSubcommand();
  const user = i.options.getUser('user');
  const amount = i.options.getInteger('amount');
  const cur = Number(store.data.bonus[user.id]) || 0;
  if (sub === 'add') store.data.bonus[user.id] = cur + amount;
  else if (sub === 'remove') store.data.bonus[user.id] = cur - amount;
  else delete store.data.bonus[user.id];
  store.save();
  const s = statsFor(store.data, user.id);
  return reply(i, `تم. إجمالي دعوات <@${user.id}> الآن: ${s.total} (تعديل يدوي: ${s.bonus})`);
}

async function handleCommand(i, ctx) {
  switch (i.commandName) {
    case 'invites':
      return handleInvites(i, ctx);
    case 'panel':
      return handlePanel(i, ctx);
    case 'category':
      return handleCategory(i, ctx);
    case 'site':
      return handleSite(i, ctx);
    case 'settings':
      return handleSettings(i, ctx);
    case 'invites-adjust':
      return handleAdjust(i, ctx);
  }
}

async function handleAutocomplete(i, { store, cfg }) {
  if (!cfg.ownerIds.includes(i.user.id)) return i.respond([]);
  const q = String(i.options.getFocused() || '').toLowerCase();
  const list = Object.values(store.data.categories)
    .filter((c) => c.label.toLowerCase().includes(q))
    .slice(0, 25)
    .map((c) => ({ name: c.label.slice(0, 100), value: c.id }));
  return i.respond(list);
}

module.exports = { definitions, handleCommand, handleAutocomplete };
