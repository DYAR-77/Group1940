'use strict';
const {
  ActionRowBuilder,
  StringSelectMenuBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  ChannelType,
  PermissionFlagsBits,
  MessageFlags,
} = require('discord.js');
const { statsFor, fmt } = require('./invites');
const { sendLog } = require('./log');

const COLOR = 0x7c3aed;
const GREEN = 0x22c55e;
const RED = 0xef4444;
const EPHEMERAL = MessageFlags.Ephemeral;

const opening = new Set(); // قفل لمنع فتح تذكرتين بنفس اللحظة

function panelPayload(store) {
  const s = store.data.settings;
  const cats = Object.values(store.data.categories);
  if (!cats.length) return null;
  const embed = new EmbedBuilder().setColor(COLOR).setTitle(s.panelTitle).setDescription(s.panelDescription);
  const menu = new StringSelectMenuBuilder()
    .setCustomId('ticket:open')
    .setPlaceholder('اختر القسم')
    .addOptions(
      cats.slice(0, 25).map((c) => {
        const o = { label: c.label.slice(0, 100), value: c.id };
        if (c.description) o.description = c.description.slice(0, 100);
        if (c.emoji) o.emoji = c.emoji;
        return o;
      }),
    );
  return { embeds: [embed], components: [new ActionRowBuilder().addComponents(menu)] };
}

function controlRow({ claimed = false } = {}) {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('ticket:close').setLabel('إغلاق التذكرة').setStyle(ButtonStyle.Danger),
    new ButtonBuilder()
      .setCustomId('ticket:claim')
      .setLabel(claimed ? 'تم الاستلام' : 'استلام')
      .setStyle(ButtonStyle.Success)
      .setDisabled(claimed),
  );
}

function isStaff(member, cfg, store) {
  if (!member) return false;
  if (cfg.ownerIds.includes(member.id)) return true;
  if (member.permissions && member.permissions.has(PermissionFlagsBits.ManageChannels)) return true;
  const roles = store.data.settings.staffRoleIds;
  return roles.some((r) => member.roles && member.roles.cache && member.roles.cache.has(r));
}

function sanitizeName(s) {
  const n = String(s || '')
    .toLowerCase()
    .replace(/[^a-z0-9؀-ۿ]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 20);
  return n || 'user';
}

function gateVars(userId, required, current) {
  return {
    user: `<@${userId}>`,
    required,
    current,
    missing: Math.max(0, required - current),
  };
}

// نتيجة فحص الدعوات لقسم معيّن
function checkGate(store, userId, cat) {
  const stats = statsFor(store.data, userId);
  const required = cat.requiredInvites || 0;
  return { ok: stats.total >= required, stats, required };
}

// رسالة النجاح: النص + الرابط + منشن الروم في النهاية
function passPayload(cat, userId, required, current) {
  const vars = gateVars(userId, required, current);
  const parts = [fmt(cat.message || 'تم التحقق من دعواتك بنجاح.', vars)];
  if (cat.link) parts.push(cat.link);
  if (cat.mentionChannelId) parts.push(`<#${cat.mentionChannelId}>`);
  const embed = new EmbedBuilder().setColor(GREEN).setTitle('تم التحقق').setDescription(parts.join('\n\n'));
  const components = [];
  if (cat.link) {
    components.push(
      new ActionRowBuilder().addComponents(
        new ButtonBuilder().setLabel('فتح الرابط').setStyle(ButtonStyle.Link).setURL(cat.link),
      ),
    );
  }
  return { content: `<@${userId}>`, embeds: [embed], components, allowedMentions: { users: [userId] } };
}

function failPayload(store, cat, userId, stats, required) {
  const vars = gateVars(userId, required, stats.total);
  const text = fmt(cat.lowMessage || store.data.settings.lowMessage, vars);
  const embed = new EmbedBuilder()
    .setColor(RED)
    .setTitle('الدعوات غير كافية')
    .setDescription(text)
    .addFields(
      { name: 'دعوات حقيقية', value: String(stats.real), inline: true },
      { name: 'غادروا', value: String(stats.left), inline: true },
      { name: 'حسابات وهمية', value: String(stats.fake), inline: true },
    );
  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('ticket:recheck').setLabel('تحقق مرة أخرى').setStyle(ButtonStyle.Primary),
  );
  return { content: `<@${userId}>`, embeds: [embed], components: [row], allowedMentions: { users: [userId] } };
}

async function handleOpen(interaction, { client, cfg, store }) {
  await interaction.deferReply({ flags: EPHEMERAL });
  const userId = interaction.user.id;
  const cat = store.data.categories[interaction.values[0]];
  if (!cat) return interaction.editReply({ content: 'هذا القسم لم يعد متاحا.' });
  if (opening.has(userId)) return interaction.editReply({ content: 'يرجى الانتظار قليلا.' });

  const max = store.data.settings.maxOpenTicketsPerUser;
  const mine = Object.entries(store.data.tickets).filter(([, t]) => t.userId === userId);
  if (max > 0 && mine.length >= max) {
    return interaction.editReply({ content: `لديك تذكرة مفتوحة بالفعل: <#${mine[0][0]}>` });
  }

  opening.add(userId);
  try {
    const guild = interaction.guild;
    const settings = store.data.settings;
    const everyone = guild.roles.everyone.id;
    const staffRoles = settings.staffRoleIds.filter((r) => guild.roles.cache.has(r));

    const overwrites = [
      { id: everyone, deny: [PermissionFlagsBits.ViewChannel] },
      {
        id: userId,
        allow: [
          PermissionFlagsBits.ViewChannel,
          PermissionFlagsBits.SendMessages,
          PermissionFlagsBits.ReadMessageHistory,
          PermissionFlagsBits.AttachFiles,
          PermissionFlagsBits.EmbedLinks,
        ],
      },
      {
        id: client.user.id,
        allow: [
          PermissionFlagsBits.ViewChannel,
          PermissionFlagsBits.SendMessages,
          PermissionFlagsBits.ReadMessageHistory,
          PermissionFlagsBits.EmbedLinks,
          PermissionFlagsBits.ManageChannels,
        ],
      },
      ...staffRoles.map((id) => ({
        id,
        allow: [
          PermissionFlagsBits.ViewChannel,
          PermissionFlagsBits.SendMessages,
          PermissionFlagsBits.ReadMessageHistory,
          PermissionFlagsBits.AttachFiles,
        ],
      })),
    ];

    const parentId = cat.parentId || settings.ticketParentId || null;
    const channel = await guild.channels.create({
      name: `ticket-${sanitizeName(interaction.user.username)}`,
      type: ChannelType.GuildText,
      parent: parentId && guild.channels.cache.has(parentId) ? parentId : undefined,
      topic: `${cat.label} | ${interaction.user.id}`,
      permissionOverwrites: overwrites,
      reason: `Ticket by ${interaction.user.tag || interaction.user.username}`,
    });

    store.data.tickets[channel.id] = {
      userId,
      categoryId: cat.id,
      createdAt: Date.now(),
      claimedBy: null,
    };
    store.save();

    const welcome = new EmbedBuilder()
      .setColor(COLOR)
      .setTitle(`${cat.emoji ? cat.emoji + ' ' : ''}${cat.label}`)
      .setDescription('أهلا بك. سيتم التحقق من دعواتك تلقائيا إن كان القسم يتطلب ذلك، وسيرد عليك الفريق قريبا.');
    const staffPing = staffRoles.map((r) => `<@&${r}>`).join(' ');
    await channel.send({
      content: `<@${userId}>${staffPing ? ' ' + staffPing : ''}`,
      embeds: [welcome],
      components: [controlRow()],
      allowedMentions: { users: [userId], roles: staffRoles },
    });

    if (cat.requiredInvites > 0) {
      const g = checkGate(store, userId, cat);
      await channel.send(
        g.ok
          ? passPayload(cat, userId, g.required, g.stats.total)
          : failPayload(store, cat, userId, g.stats, g.required),
      );
    }

    await interaction.editReply({ content: `تم فتح تذكرتك: <#${channel.id}>` });
    // إعادة تعيين القائمة حتى لا يبقى القسم المختار ظاهرا
    const fresh = panelPayload(store);
    if (fresh && interaction.message) interaction.message.edit(fresh).catch(() => {});

    sendLog(client, store, {
      embeds: [
        new EmbedBuilder()
          .setColor(COLOR)
          .setTitle('تذكرة جديدة')
          .setDescription(`القسم: ${cat.label}\nالعضو: <@${userId}>\nالقناة: <#${channel.id}>`),
      ],
    });
  } catch (e) {
    console.error('فتح تذكرة:', e);
    await interaction
      .editReply({ content: 'تعذر فتح التذكرة. تأكد أن البوت يملك صلاحية Manage Channels.' })
      .catch(() => {});
  } finally {
    opening.delete(userId);
  }
}

async function handleButton(interaction, { client, cfg, store }) {
  const ticket = store.data.tickets[interaction.channelId];
  if (!ticket) {
    return interaction.reply({ content: 'هذه ليست تذكرة نشطة.', flags: EPHEMERAL });
  }
  const staff = isStaff(interaction.member, cfg, store);
  const isOwner = interaction.user.id === ticket.userId;

  if (interaction.customId === 'ticket:close') {
    if (!staff && !isOwner) {
      return interaction.reply({ content: 'لا تملك صلاحية إغلاق هذه التذكرة.', flags: EPHEMERAL });
    }
    await interaction.reply({ content: 'سيتم إغلاق التذكرة خلال 5 ثوان...' });
    const channel = interaction.channel;
    delete store.data.tickets[channel.id];
    store.save();
    sendLog(client, store, {
      embeds: [
        new EmbedBuilder()
          .setColor(RED)
          .setTitle('تم إغلاق تذكرة')
          .setDescription(`صاحبها: <@${ticket.userId}>\nأغلقها: <@${interaction.user.id}>`),
      ],
    });
    setTimeout(() => channel.delete('Ticket closed').catch(() => {}), 5000);
    return;
  }

  if (interaction.customId === 'ticket:claim') {
    if (!staff) return interaction.reply({ content: 'هذا الزر للفريق فقط.', flags: EPHEMERAL });
    if (ticket.claimedBy) return interaction.reply({ content: 'التذكرة مستلمة بالفعل.', flags: EPHEMERAL });
    ticket.claimedBy = interaction.user.id;
    store.save();
    await interaction.update({ components: [controlRow({ claimed: true })] });
    await interaction.channel
      .send({ content: `تم استلام التذكرة بواسطة <@${interaction.user.id}>`, allowedMentions: { parse: [] } })
      .catch(() => {});
    return;
  }

  if (interaction.customId === 'ticket:recheck') {
    if (!isOwner) return interaction.reply({ content: 'هذا الزر لصاحب التذكرة فقط.', flags: EPHEMERAL });
    await interaction.deferReply({ flags: EPHEMERAL });
    const cat = store.data.categories[ticket.categoryId];
    if (!cat) return interaction.editReply({ content: 'هذا القسم لم يعد موجودا.' });
    const g = checkGate(store, ticket.userId, cat);
    if (g.ok) {
      await interaction.channel.send(passPayload(cat, ticket.userId, g.required, g.stats.total));
      await interaction.message.edit({ components: [] }).catch(() => {});
      return interaction.editReply({ content: 'تم التحقق بنجاح.' });
    }
    const vars = gateVars(ticket.userId, g.required, g.stats.total);
    return interaction.editReply({ content: fmt(cat.lowMessage || store.data.settings.lowMessage, vars) });
  }
}

module.exports = { panelPayload, handleOpen, handleButton, isStaff };
