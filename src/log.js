'use strict';

// إرسال سجل لقناة اللوق (إن تم تحديدها). لا يرمي أخطاء أبدا.
async function sendLog(client, store, payload) {
  const id = store.data.settings.logChannelId;
  if (!id) return;
  try {
    const ch = await client.channels.fetch(id);
    if (ch && ch.isTextBased()) {
      await ch.send({ ...payload, allowedMentions: { parse: [] } });
    }
  } catch {}
}

module.exports = { sendLog };
