'use strict';
const { Events, EmbedBuilder } = require('discord.js');
const { isFakeAccount, statsFor, recordJoin, recordLeave, detectUsedInvite } = require('./invites');
const { sendLog } = require('./log');

// تتبع الدعوات: يقارن عدّادات الاستخدام قبل وبعد دخول كل عضو
class InviteTracker {
  constructor(client, store, cfg) {
    this.client = client;
    this.store = store;
    this.cfg = cfg;
    this.cache = new Map(); // code -> { code, uses, maxUses, inviterId }
    this.queue = Promise.resolve();
    this.canFetch = true;
  }

  static snap(i) {
    return {
      code: i.code,
      uses: i.uses || 0,
      maxUses: i.maxUses || 0,
      inviterId: i.inviterId || (i.inviter && i.inviter.id) || null,
    };
  }

  async refresh(guild) {
    try {
      const invites = await guild.invites.fetch();
      this.cache = new Map([...invites.values()].map((i) => [i.code, InviteTracker.snap(i)]));
      this.canFetch = true;
    } catch (e) {
      this.canFetch = false;
      console.error('تعذر جلب الدعوات (يلزم صلاحية Manage Server):', e.message);
    }
  }

  attach() {
    const { client, cfg } = this;

    client.on(Events.InviteCreate, (inv) => {
      if (inv.guild && inv.guild.id !== cfg.guildId) return;
      this.cache.set(inv.code, InviteTracker.snap(inv));
    });

    client.on(Events.InviteDelete, (inv) => {
      if (inv.guild && inv.guild.id !== cfg.guildId) return;
      // لا نحذفها فورا: قد تكون استُهلكت للتو بدخول عضو ونحتاجها لمعرفة صاحبها
      const t = setTimeout(() => this.cache.delete(inv.code), 15000);
      if (t.unref) t.unref();
    });

    client.on(Events.GuildMemberAdd, (member) => {
      if (member.guild.id !== cfg.guildId) return;
      this.queue = this.queue.then(() => this.onJoin(member)).catch((e) => console.error('join:', e));
    });

    client.on(Events.GuildMemberRemove, (member) => {
      if (member.guild.id !== cfg.guildId) return;
      this.onLeave(member).catch((e) => console.error('leave:', e));
    });
  }

  async onJoin(member) {
    if (member.user.bot) return;
    const { store } = this;

    let used = null;
    if (this.canFetch) {
      try {
        const fresh = await member.guild.invites.fetch();
        const current = [...fresh.values()].map(InviteTracker.snap);
        used = detectUsedInvite(this.cache, current);
        this.cache = new Map(current.map((i) => [i.code, i]));
      } catch (e) {
        console.error('تعذر مقارنة الدعوات:', e.message);
      }
    }

    const fake = isFakeAccount(
      {
        bot: member.user.bot,
        createdTimestamp: member.user.createdTimestamp,
        hasAvatar: !!member.user.avatar,
      },
      store.data.settings,
    );

    const { counted, entry } = recordJoin(store.data, {
      memberId: member.id,
      inviterId: used ? used.inviterId : null,
      code: used ? used.code : null,
      fake,
    });
    store.save();

    if (!counted) return;
    const inviterText = entry.inviterId ? `<@${entry.inviterId}>` : 'غير معروف';
    const total = entry.inviterId ? statsFor(store.data, entry.inviterId).total : null;
    const embed = new EmbedBuilder()
      .setColor(fake ? 0xf59e0b : 0x22c55e)
      .setTitle('عضو جديد')
      .setDescription(
        `العضو: <@${member.id}>\nالداعي: ${inviterText}${total !== null ? `\nإجمالي دعوات الداعي: ${total}` : ''}${
          fake ? '\nتنبيه: الحساب مصنّف كوهمي ولن يُحتسب.' : ''
        }`,
      );
    sendLog(this.client, store, { embeds: [embed] });
  }

  async onLeave(member) {
    const e = recordLeave(this.store.data, member.id);
    if (!e) return;
    this.store.save();
    if (e.inviterId) {
      const total = statsFor(this.store.data, e.inviterId).total;
      const embed = new EmbedBuilder()
        .setColor(0xef4444)
        .setTitle('عضو غادر')
        .setDescription(`العضو: <@${member.id}>\nالداعي: <@${e.inviterId}>\nإجمالي دعوات الداعي الآن: ${total}`);
      sendLog(this.client, this.store, { embeds: [embed] });
    }
  }
}

module.exports = { InviteTracker };
