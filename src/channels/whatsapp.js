// WhatsApp: Alfred links to a WhatsApp account as a "linked device" (like
// WhatsApp Web) by scanning a QR code in the dashboard. Messages go straight
// between WhatsApp and this computer, with no Alfred server in the middle.
const path = require('path');
const fs = require('fs');
const QRCode = require('qrcode');
const config = require('../config');
const agent = require('../agent');

const AUTH_DIR = path.join(config.DATA_DIR, 'whatsapp-auth');

let sock = null;
let stopping = false;
let status = { state: 'off', detail: '', qr: null };
let baileys = null;
const sentIds = new Set();
const groupNames = {};

const digits = s => String(s || '').replace(/\D/g, '');
const numberOf = jid => digits(String(jid || '').split('@')[0].split(':')[0]);

async function start() {
  await stop();
  if (!config.get().whatsapp.enabled) return;
  stopping = false;
  await connect();
}

async function connect() {
  baileys = baileys || await import('@whiskeysockets/baileys');
  const makeWASocket = baileys.default;
  const { useMultiFileAuthState, DisconnectReason } = baileys;
  const logger = require('pino')({ level: 'silent' });

  const { state, saveCreds } = await useMultiFileAuthState(AUTH_DIR);
  status = { state: 'connecting', detail: '', qr: null };
  const s = makeWASocket({ auth: state, logger, browser: ['Alfred', 'Desktop', '1.0'] });
  sock = s;
  s.ev.on('creds.update', saveCreds);

  s.ev.on('connection.update', async u => {
    if (u.qr) status = { state: 'scan', detail: 'Scan with WhatsApp → Linked devices', qr: await QRCode.toDataURL(u.qr) };
    if (u.connection === 'open') status = { state: 'connected', detail: `+${numberOf(s.user && s.user.id)}`, qr: null };
    if (u.connection === 'close') {
      const code = u.lastDisconnect && u.lastDisconnect.error && u.lastDisconnect.error.output && u.lastDisconnect.error.output.statusCode;
      if (stopping || sock !== s) return;
      if (code === DisconnectReason.loggedOut) {
        fs.rmSync(AUTH_DIR, { recursive: true, force: true });
        status = { state: 'error', detail: 'Unlinked from the phone. Turn WhatsApp off and on to scan again.', qr: null };
        return;
      }
      setTimeout(() => sock === s && connect().catch(err => (status = { state: 'error', detail: err.message, qr: null })), 2000);
    }
  });

  s.ev.on('messages.upsert', ({ messages, type }) => {
    if (type !== 'notify' && type !== 'append') return;
    const cutoff = Date.now() / 1000 - 60; // skip history replays
    for (const m of messages) {
      if (Number(m.messageTimestamp) >= cutoff) handleMessage(s, m).catch(err => console.error('WhatsApp:', err));
    }
  });
}

// Unwrap the message kinds people actually send: text, captioned images, documents.
function contentOf(m) {
  let msg = m.message || {};
  msg = msg.ephemeralMessage?.message || msg.viewOnceMessage?.message || msg.viewOnceMessageV2?.message || msg.documentWithCaptionMessage?.message || msg;
  const text = msg.conversation || msg.extendedTextMessage?.text || msg.imageMessage?.caption || msg.documentMessage?.caption || '';
  const ctxInfo = msg.extendedTextMessage?.contextInfo || msg.imageMessage?.contextInfo || msg.documentMessage?.contextInfo || {};
  const isImage = Boolean(msg.imageMessage || (msg.documentMessage && /^image\//.test(msg.documentMessage.mimetype || '')));
  return { msg, text, ctxInfo, isImage };
}

async function groupTitle(s, jid) {
  if (!groupNames[jid]) {
    try { groupNames[jid] = (await s.groupMetadata(jid)).subject; } catch { groupNames[jid] = 'a group'; }
  }
  return groupNames[jid];
}

async function handleMessage(s, m) {
  if (!m.message || sentIds.has(m.key.id)) return;
  const { msg, text, ctxInfo, isImage } = contentOf(m);
  if (!text && !isImage) return;

  const cfg = config.get();
  const chatJid = m.key.remoteJid;
  if (chatJid === 'status@broadcast') return;
  const isGroup = chatJid.endsWith('@g.us');
  const me = numberOf(s.user && s.user.id);
  const myLid = numberOf(s.user && s.user.lid);
  const isMe = n => n && (n === me || (myLid && n === myLid));

  // Newer WhatsApp uses private "LID" ids; the phone number is in the *Alt / *Pn fields.
  const senderJid = isGroup ? (m.key.participantAlt || m.key.participantPn || m.key.participant) : (m.key.remoteJidAlt || m.key.senderPn || chatJid);
  const sender = m.key.fromMe ? me : numberOf(senderJid);
  const isSelfChat = m.key.fromMe && !isGroup && [chatJid, m.key.remoteJidAlt].some(j => j && isMe(numberOf(j)));
  const owner = Boolean(m.key.fromMe);
  const allowedNumbers = cfg.whatsapp.allowedNumbers.map(digits);
  const allowed = owner || allowedNumbers.includes(sender);
  const dedicated = cfg.whatsapp.mode === 'dedicated';

  const mentioned = (ctxInfo.mentionedJid || []).some(j => isMe(numberOf(j)));
  const repliedToAlfred = ctxInfo.stanzaId && sentIds.has(ctxInfo.stanzaId);
  const named = config.calledByName(text);
  const groupKey = `whatsapp:${chatJid}`;

  if (isGroup) {
    // The owner turns Alfred on/off per group by typing "alfred join" / "alfred leave" there.
    const cmd = text.trim().toLowerCase();
    if (owner && /^@?alfred,?\s+(join|leave)$/.test(cmd.replace(cfg.assistantName.toLowerCase(), 'alfred'))) {
      const title = await groupTitle(s, chatJid);
      if (cmd.endsWith('join')) config.addGroup(groupKey, title); else config.removeGroup(groupKey);
      return send(s, chatJid, cmd.endsWith('join')
        ? `Hi everyone 👋 I'm ${cfg.assistantName}. I run privately on ${dedicated ? 'my owner\'s' : 'this person\'s'} computer. Start a message with "${cfg.assistantName}" and I'll help. For example: "${cfg.assistantName}, add these payments to the sheet".`
        : 'Okay, I\'ll stay quiet in this group.', m);
    }
    if (!config.groupOn(groupKey)) return;
  } else {
    // Your own chats with friends: ignore unless it's the "Message yourself" chat.
    if (m.key.fromMe && !isSelfChat) return;
    if (!allowed) return; // stay silent to strangers
  }
  if (m.key.fromMe && !isSelfChat && !isGroup) return;

  const addressed = isGroup
    ? named || mentioned || repliedToAlfred
    : isSelfChat || dedicated || named || repliedToAlfred;
  // On your own number, people you allowed still have to say "Alfred" in a DM,
  // so normal conversations with them stay normal.
  if (!isGroup && !addressed) return;

  const images = [];
  if (isImage && (addressed || isGroup)) {
    try {
      images.push(await baileys.downloadMediaMessage({ ...m, message: msg }, 'buffer', {}));
    } catch (err) {
      console.error('WhatsApp image download failed:', err.message);
    }
  }

  await agent.handle({
    chatKey: `whatsapp_${chatJid}`,
    text: text.replace(/@\d+/g, '').trim(),
    images,
    isGroup,
    chatTitle: isGroup ? await groupTitle(s, chatJid) : (isSelfChat ? 'your notes chat' : (m.pushName || `+${sender}`)),
    addressed,
    sender: { id: sender, name: owner ? 'the owner' : (m.pushName || `+${sender}`), owner }
  }, reply => send(s, chatJid, reply, m));
}

async function send(s, jid, text, quoted) {
  // On your own number Alfred's messages look like yours; label them.
  const label = config.get().whatsapp.mode === 'own' ? `*${config.get().assistantName}:* ` : '';
  const sent = await s.sendMessage(jid, { text: label + text }, quoted ? { quoted } : undefined);
  if (sent && sent.key) sentIds.add(sent.key.id);
}

async function stop() {
  stopping = true;
  if (sock) {
    const s = sock;
    sock = null;
    try { s.end(undefined); } catch {}
  }
  status = { state: 'off', detail: '', qr: null };
}

async function logout() {
  if (sock) await sock.logout().catch(() => {});
  await stop();
  fs.rmSync(AUTH_DIR, { recursive: true, force: true });
}

module.exports = { start, stop, logout, status: () => status };
