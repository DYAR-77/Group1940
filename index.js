'use strict';
const { loadEnv, buildConfig } = require('./src/env');

loadEnv();
let cfg;
try {
  cfg = buildConfig();
} catch (e) {
  console.error('خطأ في ملف .env:\n' + e.message);
  process.exit(1);
}

const {
  Client,
  GatewayIntentBits,
  Events,
  REST,
  Routes,
  MessageFlags,
  EmbedBuilder,
} = require('discord.js');
const { Store } = require('./src/store');
const { statsFor } = require('./src/invites');
const { InviteTracker } = require('./src/tracker');
const tickets = require('./src/tickets');
const commands = require('./src/commands');
const { createApi } = require('./src/api');
const { createCatalog } = require('./src/files');
const { sendLog } = require('./src/log');

const store = new Store(cfg.dataFile).load();
const catalog = createCatalog({ cfg, store });

const client = new Client({
  // Server Members Intent فقط هو المحتاج تفعيله من البوابة
  intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMembers, GatewayIntentBits.GuildInvites],
});

const tracker = new InviteTracker(client, store, cfg);
tracker.attach();

let guild = null;
const ctx = { client, cfg, store };

// ---------- التفاعلات ----------
client.on(Events.InteractionCreate, async (i) => {
  try {
    if (i.guildId !== cfg.guildId) return;
    if (i.isChatInputCommand()) return await commands.handleCommand(i, ctx);
    if (i.isAutocomplete()) return await commands.handleAutocomplete(i, ctx);
    if (i.isStringSelectMenu() && i.customId === 'ticket:open') {
      return await tickets.handleOpen(i, ctx);
    }
    if (i.isButton() && i.customId.startsWith('ticket:')) return await tickets.handleButton(i, ctx);
  } catch (e) {
    console.error('interaction error:', e);
    try {
      const msg = { content: 'حدث خطأ غير متوقع.', flags: MessageFlags.Ephemeral };
      if (i.deferred || i.replied) await i.followUp(msg);
      else if (i.isRepliable && i.isRepliable()) await i.reply(msg);
    } catch {}
  }
});

// تنظيف التذاكر عند حذف القناة يدويا
client.on(Events.ChannelDelete, (ch) => {
  if (store.data.tickets[ch.id]) {
    delete store.data.tickets[ch.id];
    store.save();
  }
});

// ---------- الربط مع الـAPI ----------
const backend = {
  getSiteGate: () => store.data.site,
  getStats: (uid) => statsFor(store.data, uid),
  async isInGuild(uid) {
    if (!guild) return false;
    if (guild.members.cache.has(uid)) return true;
    try {
      await guild.members.fetch(uid);
      return true;
    } catch {
      return false;
    }
  },
  recordDownload(uid, username, fileName) {
    const d = store.data.downloads;
    d.total += 1;
    d.recent.push({ uid, at: Date.now() });
    if (d.recent.length > 200) d.recent.splice(0, d.recent.length - 200);
    store.save();
    sendLog(client, store, {
      embeds: [
        new EmbedBuilder()
          .setColor(0x22c55e)
          .setTitle('تنزيل جديد من الموقع')
          .setDescription(`العضو: <@${uid}> (${username})\nالملف: ${String(fileName || '').slice(0, 100)}\nإجمالي التنزيلات: ${d.total}`),
      ],
    });
  },
};

const api = createApi({ cfg, backend, catalog });

// ---------- التشغيل ----------
client.once(Events.ClientReady, async () => {
  console.log(`البوت يعمل باسم ${client.user.tag}`);
  try {
    guild = await client.guilds.fetch(cfg.guildId);
  } catch {
    console.error('البوت غير موجود في السيرفر المحدد في GUILD_ID. أضف البوت ثم أعد التشغيل.');
    process.exit(1);
  }
  await guild.members.fetch().catch(() => {}); // تعبئة الكاش (يحتاج Server Members Intent)
  await tracker.refresh(guild);

  try {
    const rest = new REST({ version: '10' }).setToken(cfg.token);
    await rest.put(Routes.applicationGuildCommands(cfg.clientId, cfg.guildId), { body: commands.definitions });
    console.log('تم تسجيل الأوامر.');
  } catch (e) {
    console.error('فشل تسجيل الأوامر:', e.message);
  }

  await api.start();
  console.log(`الـAPI يعمل على المنفذ ${cfg.port}`);
});

function shutdown() {
  try {
    store.flush();
  } catch {}
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
process.on('unhandledRejection', (e) => console.error('unhandledRejection:', e));
process.on('uncaughtException', (e) => console.error('uncaughtException:', e));

client.login(cfg.token).catch((e) => {
  console.error('فشل تسجيل الدخول (تحقق من DISCORD_TOKEN):', e.message);
  process.exit(1);
});
