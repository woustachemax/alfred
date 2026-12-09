// Telegram: a bot you create with @BotFather. Add it to groups and say
// "alfred join" there (as an owner) to switch it on.
const TelegramBot = require('node-telegram-bot-api');
const config = require('../config');
const agent = require('../agent');

let bot = null;
let me = null;
let status = { state: 'off', detail: '' };

function displayName(from) {
  if (!from) return 'someone';
  return [from.first_name, from.last_name].filter(Boolean).join(' ') || (from.username ? `@${from.username}` : `user ${from.id}`);
}

async function start() {
  await stop();
  const { telegram } = config.get();
  if (!telegram.enabled || !telegram.token) return;
  const b = new TelegramBot(telegram.token, { polling: true });
  bot = b;
  status = { state: 'connecting', detail: '' };
  b.getMe()
    .then(info => { me = info; status = { state: 'connected', detail: `@${info.username}` }; })
    .catch(err => (status = { state: 'error', detail: err.message }));
  b.on('polling_error', err => (status = { state: 'error', detail: err.message }));
  b.on('message', msg => handleMessage(b, msg).catch(err => console.error('Telegram:', err)));
}

async function handleMessage(b, msg) {
  const cfg = config.get();
  const text = msg.text || msg.caption || '';
  const chatId = msg.chat.id;
  const from = msg.from || {};
  const isGroup = msg.chat.type !== 'private';
  const owner = cfg.telegram.ownerIds.map(String).includes(String(from.id));
  const allowedUsers = cfg.telegram.allowedUsers.map(u => String(u).replace(/^@/, '').toLowerCase());
  const allowed = owner || allowedUsers.includes(String(from.id)) || (from.username && allowedUsers.includes(from.username.toLowerCase()));
  const groupKey = `telegram:${chatId}`;

  // Pairing: the dashboard shows a code; sending it to the bot makes you an owner.
  const pair = text.trim().match(/^\/?pair\s+(\d{6})$/i);
  if (pair && !isGroup) {
    if (cfg.telegram.pairCode && pair[1] === cfg.telegram.pairCode && Date.now() - (cfg.telegram.pairCodeAt || 0) < 15 * 60e3) {
      config.update({ telegram: { ownerIds: [...new Set([...cfg.telegram.ownerIds.map(String), String(from.id)])], pairCode: '' } });
      return b.sendMessage(chatId, `Paired ✅ You're now my owner, ${displayName(from)}. Message me anything, or add me to a group and say "alfred join" there.`);
    }
    return b.sendMessage(chatId, 'That code doesn\'t match. Get a fresh one from the Alfred dashboard.');
  }

  if (/^\/(chatid|myid)/.test(text)) {
    return b.sendMessage(chatId, `Chat ID: ${chatId}\nYour user ID: ${from.id}`);
  }

  if (isGroup) {
    const cmd = text.trim().toLowerCase().replace(/@\w+/g, '').trim();
    if (owner && /^\/?(alfred\s+)?(join|leave)$/.test(cmd.replace(cfg.assistantName.toLowerCase(), 'alfred'))) {
      const joining = cmd.endsWith('join');
      if (joining) config.addGroup(groupKey, msg.chat.title); else config.removeGroup(groupKey);
      return b.sendMessage(chatId, joining
        ? `Hi everyone 👋 I'm ${cfg.assistantName}. I run privately on my owner's computer. Start a message with "${cfg.assistantName}" or reply to me and I'll help.`
        : 'Okay, I\'ll stay quiet here.');
    }
    if (!config.groupOn(groupKey)) return;
  } else if (!allowed) {
    return b.sendMessage(chatId, `Sorry, I only work for people my owner has allowed. Your user ID is ${from.id}. Send it to them.`);
  }

  const mentioned = me && new RegExp(`@${me.username}\\b`, 'i').test(text);
  const repliedToMe = me && msg.reply_to_message && msg.reply_to_message.from && msg.reply_to_message.from.id === me.id;
  const addressed = !isGroup || mentioned || repliedToMe || config.calledByName(text);

  const images = [];
  if (msg.photo && msg.photo.length) {
    try {
      const largest = msg.photo[msg.photo.length - 1];
      const url = await b.getFileLink(largest.file_id);
      images.push(Buffer.from(await (await fetch(url)).arrayBuffer()));
    } catch (err) {
      console.error('Telegram photo download failed:', err.message);
    }
  }
  if (!text && !images.length) return;

  if (addressed) b.sendChatAction(chatId, 'typing').catch(() => {});
  await agent.handle({
    chatKey: `telegram_${chatId}`,
    text: me ? text.replace(new RegExp(`@${me.username}\\b`, 'ig'), '').trim() : text,
    images,
    isGroup,
    chatTitle: isGroup ? msg.chat.title : displayName(from),
    addressed,
    sender: { id: String(from.id), name: displayName(from), owner }
  }, reply => b.sendMessage(chatId, reply, { reply_to_message_id: msg.message_id }));
}

async function stop() {
  if (bot) {
    const b = bot;
    bot = null;
    await b.stopPolling().catch(() => {});
  }
  status = { state: 'off', detail: '' };
}

module.exports = { start, stop, status: () => status };
