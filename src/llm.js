// Talks to Ollama running on this machine. Nothing here calls the internet
// except pulling a model the owner asked for.
const config = require('./config');

const base = () => (config.get().ollamaUrl || 'http://127.0.0.1:11434').replace(/\/+$/, '');

// Small enough for a normal laptop; all support tool calling. Vision ones can read screenshots.
const RECOMMENDED = [
  { name: 'llama3.1:8b', size: '4.9 GB', use: 'chat', note: 'Best choice with 16 GB RAM or more. Most reliable with sheets and totals.' },
  { name: 'qwen2.5:7b', size: '4.7 GB', use: 'chat', note: 'Also good with 16 GB RAM.' },
  { name: 'qwen2.5:3b', size: '1.9 GB', use: 'chat', note: 'For 8 GB laptops. Fast, but sometimes mis-states totals in its replies.' },
  { name: 'qwen2.5vl:3b', size: '3.2 GB', use: 'vision', note: 'Reads screenshots and receipts.' },
  { name: 'qwen2.5vl:7b', size: '6.0 GB', use: 'vision', note: 'Reads screenshots more accurately, needs 16 GB RAM.' }
];

async function call(path, body, { timeoutMs = 600000 } = {}) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const r = await fetch(base() + path, {
      method: body ? 'POST' : 'GET',
      headers: { 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
      signal: ctrl.signal
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || `Ollama answered ${r.status}`);
    return j;
  } catch (err) {
    const code = err.cause && err.cause.code;
    if (['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'ECONNRESET'].includes(code)) {
      throw new Error(config.IN_DOCKER
        ? `Can't reach Ollama at ${base()}. Check the ollama container: docker compose logs ollama`
        : 'Ollama isn\'t running. Open the Ollama app (or run `ollama serve`).');
    }
    throw err;
  } finally {
    clearTimeout(t);
  }
}

async function chat({ model, messages, tools, options }) {
  const r = await call('/api/chat', { model, messages, tools, stream: false, options: { temperature: 0.2, num_ctx: 8192, ...options } });
  return r.message;
}

async function models() {
  const r = await call('/api/tags', null, { timeoutMs: 4000 });
  return r.models.map(m => ({ name: m.name, size: m.size }));
}

async function status() {
  try {
    const list = await models();
    return { ok: true, models: list };
  } catch (err) {
    return { ok: false, detail: err.message, models: [] };
  }
}

// Model downloads run in the background; the dashboard polls `pulls`.
const pulls = {};
async function pull(name) {
  if (pulls[name] && pulls[name].state === 'downloading') return;
  pulls[name] = { state: 'downloading', percent: 0 };
  try {
    const r = await fetch(base() + '/api/pull', { method: 'POST', body: JSON.stringify({ model: name, stream: true }) });
    if (!r.ok) throw new Error(`Ollama answered ${r.status}`);
    let buf = '';
    for await (const chunk of r.body) {
      buf += Buffer.from(chunk).toString();
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i);
        buf = buf.slice(i + 1);
        if (!line.trim()) continue;
        const ev = JSON.parse(line);
        if (ev.error) throw new Error(ev.error);
        if (ev.total) pulls[name].percent = Math.round((ev.completed || 0) / ev.total * 100);
      }
    }
    pulls[name] = { state: 'done', percent: 100 };
  } catch (err) {
    pulls[name] = { state: 'error', detail: err.message };
  }
}

module.exports = { chat, models, status, pull, pulls, RECOMMENDED };
