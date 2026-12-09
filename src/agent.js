// Alfred's brain. Every chat app hands messages here; Alfred decides whether
// to answer, reads any images, thinks with the local model, uses tools, replies.
const fs = require('fs');
const path = require('path');
const config = require('./config');
const llm = require('./llm');
const tools = require('./tools');

const CHATS_DIR = path.join(config.DATA_DIR, 'chats');
const HISTORY_KEEP = 24;     // messages remembered per chat
const MAX_STEPS = 8;         // tool rounds per request
const BACKLOG_KEEP = 15;     // unaddressed group messages kept for context

fs.mkdirSync(CHATS_DIR, { recursive: true });

// ---------- per-chat history ----------

const fileFor = key => path.join(CHATS_DIR, key.replace(/[^a-zA-Z0-9_.-]/g, '_') + '.json');

function loadChat(key) {
  try { return JSON.parse(fs.readFileSync(fileFor(key), 'utf8')); } catch { return { history: [], backlog: [] }; }
}
function saveChat(key, chat) {
  chat.history = chat.history.slice(-HISTORY_KEEP);
  chat.backlog = (chat.backlog || []).slice(-BACKLOG_KEEP);
  fs.writeFileSync(fileFor(key), JSON.stringify(chat));
}

// ---------- one request at a time (a laptop runs one model at a time anyway) ----------

let chain = Promise.resolve();
const serial = fn => (chain = chain.then(fn, fn));

// ---------- images ----------

async function describeImage(buf) {
  const { visionModel } = config.get();
  if (!visionModel) return '(An image was sent, but no image-reading model is set up in the Alfred dashboard.)';
  const msg = await llm.chat({
    model: visionModel,
    messages: [{
      role: 'user',
      content: 'Transcribe everything in this image exactly: all text, numbers, dates and tables (one line per row). ' +
        'If it is a payment screenshot or receipt, list for each payment: payee name, amount, date/time, UPI ID, ' +
        'transaction/UTR/reference number and status. Do not guess missing values.',
      images: [buf.toString('base64')]
    }]
  });
  return (msg.content || '').trim();
}

async function textWithImages(m) {
  let text = m.text || '';
  for (let i = 0; i < (m.images || []).length; i++) {
    const desc = await describeImage(m.images[i]).catch(err => `(Couldn't read the image: ${err.message})`);
    text += `\n[Image${m.images.length > 1 ? ` ${i + 1}` : ''} contents]\n${desc}`;
  }
  return text.trim();
}

// ---------- prompt ----------

function systemPrompt({ isGroup, chatTitle, sender }) {
  const cfg = config.get();
  const mem = tools.memories();
  const now = new Date();
  const recentFiles = [...new Set(tools.recentActivity(40).map(a => a.file).filter(Boolean))].slice(0, 6);
  return [
    `You are ${cfg.assistantName}, a helpful assistant that runs privately on the owner's own computer and chats over ${isGroup ? `the group "${chatTitle}"` : 'a private chat'}.`,
    `Today is ${now.toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}.`,
    `You're talking to ${sender.name}${sender.owner ? ' (the owner)' : ''}.`,
    '',
    'You can work with files in the owner\'s Alfred folder: read and add rows to Excel/CSV sheets, read and write notes, and list files.',
    'Rules:',
    '- When asked to record things (payments, expenses, orders, attendance…), use add_rows with one row per item. If the sheet already exists, call read_spreadsheet first and reuse its exact column names.',
    '- Copy EVERY detail given for each item into its row, especially who was paid and who paid. Never drop a name.',
    '- For a new payments sheet use exactly these columns: Date, Paid To, Amount, UPI Ref, Paid By, Notes. ("Paid By" = who reported it, if known.)',
    `- Write dates as YYYY-MM-DD. "today" = ${now.toISOString().slice(0, 10)}, "yesterday" = ${new Date(now - 864e5).toISOString().slice(0, 10)}. A date without a year is this year.`,
    '- Amounts are plain numbers (no ₹ or commas).',
    '- For any total, count, average or "who the most" question, use the calculate tool. Never add numbers up yourself.',
    '- Never invent values. If something needed is missing or unclear, ask a short question instead of guessing.',
    '- If no file name is given and nothing is remembered about where things go, pick a sensible one (e.g. "UPI Payments.xlsx") and say which.',
    '- After changing a file, reply with a short confirmation of what you added and where, copying amountAddedExact from the tool result for the total (e.g. "Added 4 payments (₹12,300) to UPI Payments.xlsx").',
    '- Use remember when someone tells you a lasting preference.',
    '- Keep replies short and plain, because this is a chat app. No markdown tables or headings. Never use em dashes.',
    ...(mem.length ? ['', 'Things you remember:', ...mem.map(m => `- ${m.fact}`)] : []),
    ...(recentFiles.length ? ['', `Files recently used: ${recentFiles.join(', ')}. Reuse these exact paths when the request is about the same thing.`] : [])
  ].join('\n');
}

// ---------- main entry ----------

// msg: { chatKey, text, images: [Buffer], sender: { id, name, owner }, isGroup, chatTitle, addressed }
// addressed: in a group, whether Alfred was called (name/@mention/reply). Unaddressed
// group messages are kept as background so "alfred add the above" works.
function handle(msg, reply) {
  return serial(() => handleNow(msg, reply));
}

async function handleNow(msg, reply) {
  const chat = loadChat(msg.chatKey);
  const cmd = (msg.text || '').trim().toLowerCase().replace(/^@?alfred[,:]?\s*/, '').replace(/^\//, '');

  if (msg.isGroup && !msg.addressed) {
    // Background only: keep text, and the images' raw bytes for later reading.
    chat.backlog = chat.backlog || [];
    chat.backlog.push({ who: msg.sender.name, text: msg.text || '', images: (msg.images || []).map(b => b.toString('base64')), at: Date.now() });
    saveChat(msg.chatKey, chat);
    return;
  }

  if (cmd === 'reset' || cmd === 'forget this chat') {
    saveChat(msg.chatKey, { history: [], backlog: [] });
    return reply('Done. I\'ve cleared this chat\'s history.');
  }
  if (cmd === 'help' || cmd === 'start') {
    return reply(`Hi, I'm ${config.get().assistantName}. I run privately on my owner's computer.\n\n` +
      'Send me lists, screenshots or receipts and tell me what to do, like "add these payments to the sheet". ' +
      'I can also read your sheets back: "how much did we pay Ramesh this month?"\n\n' +
      (msg.isGroup ? 'In this group, start your message with "Alfred" so I know it\'s for me.\n' : '') +
      '"reset" clears this chat\'s memory.');
  }

  const status = setTimeout(() => Promise.resolve(reply('On it…')).catch(() => {}), 8000);
  try {
    // Recent group chatter (and its screenshots) that wasn't addressed to Alfred.
    let context = '';
    const backlog = (chat.backlog || []).filter(b => Date.now() - b.at < 6 * 3600e3);
    if (backlog.length) {
      const lines = [];
      for (const b of backlog) {
        const t = await textWithImages({ text: b.text, images: b.images.map(s => Buffer.from(s, 'base64')) });
        if (t) lines.push(`${b.who}: ${t}`);
      }
      if (lines.length) context = `Earlier messages in this chat (for context):\n${lines.join('\n')}\n\n`;
      chat.backlog = [];
    }

    const userText = await textWithImages(msg);
    const content = context + (msg.isGroup ? `${msg.sender.name}: ` : '') + (userText || '(empty message)');

    const messages = [{ role: 'system', content: systemPrompt(msg) }, ...chat.history, { role: 'user', content }];
    const ctx = {
      sender: msg.sender,
      log: entry => tools.logActivity({ ...entry, who: msg.sender.name, chat: msg.chatTitle || msg.chatKey })
    };

    let answer = '';
    let wrote = false;
    let nudged = false;
    for (let step = 0; step < MAX_STEPS; step++) {
      const out = await llm.chat({ model: config.get().model, messages, tools: tools.toolSpecs() });
      messages.push(out);
      if (!out.tool_calls || !out.tool_calls.length) {
        answer = (out.content || '').trim();
        // Small models sometimes say "Added!" without doing it. Catch that once.
        const claimsWrite = /\b(added|saved|recorded|updated|noted down|wrote|entered)\b/i.test(answer);
        if (!wrote && claimsWrite && nudged) {
          answer = 'Sorry, I wasn\'t able to save that, so nothing was changed. Could you send it again, maybe with the file name?';
          break;
        }
        if (!wrote && claimsWrite) {
          nudged = true;
          messages.push({ role: 'user', content: '(System check: you have not called any tool in this turn, so nothing was saved. Call the right tool now, then confirm.)' });
          answer = '';
          continue;
        }
        break;
      }
      for (const call of out.tool_calls) {
        let args = call.function.arguments;
        if (typeof args === 'string') { try { args = JSON.parse(args); } catch { args = {}; } }
        const result = await tools.runTool(call.function.name, args, ctx);
        if (tools.WRITE_TOOLS.includes(call.function.name) && result && result.ok) wrote = true;
        if (process.env.ALFRED_DEBUG) console.log('  tool', call.function.name, JSON.stringify(args), '→', JSON.stringify(result).slice(0, 300));
        messages.push({ role: 'tool', tool_name: call.function.name, content: JSON.stringify(result).slice(0, 8000) });
      }
    }
    if (!answer) answer = 'I got stuck on that one. Could you say it a different way?';

    chat.history.push({ role: 'user', content }, { role: 'assistant', content: answer });
    saveChat(msg.chatKey, chat);
    clearTimeout(status);
    await reply(answer);
  } catch (err) {
    clearTimeout(status);
    console.error('Agent:', err);
    await reply(`Sorry, something went wrong on my side: ${err.message}`);
  }
}

module.exports = { handle };
