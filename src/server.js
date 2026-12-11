// The local dashboard: http://localhost:4747 (needs the admin token printed at start).
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFile } = require('child_process');
const config = require('./config');
const llm = require('./llm');
const tools = require('./tools');
const agent = require('./agent');

const PUBLIC_DIR = path.join(__dirname, '..', 'public');
let channels = {};

// Sent with every response. They matter once the dashboard is reachable from the internet.
const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Cache-Control': 'no-store'
};

function send(res, code, body, headers = {}) {
  const isJson = typeof body !== 'string';
  res.writeHead(code, { ...SECURITY_HEADERS, 'Content-Type': isJson ? 'application/json' : 'text/plain', ...headers });
  res.end(isJson ? JSON.stringify(body) : body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', c => {
      data += c;
      if (data.length > 15e6) { reject(new Error('too large')); req.destroy(); }
    });
    req.on('end', () => {
      try { resolve(data ? JSON.parse(data) : {}); } catch { reject(new Error('bad json')); }
    });
  });
}

function isAdmin(req) {
  const given = Buffer.from((req.headers.authorization || '').replace(/^Bearer\s+/i, ''));
  const real = Buffer.from(config.get().adminToken);
  return given.length === real.length && crypto.timingSafeEqual(given, real);
}

function workspaceFiles() {
  try {
    return fs.readdirSync(tools.workspace(), { withFileTypes: true })
      .filter(e => !e.name.startsWith('.') && !e.name.startsWith('~$'))
      .map(e => (e.isDirectory() ? `${e.name}/` : e.name));
  } catch {
    return [];
  }
}

async function state() {
  const cfg = config.get();
  const chStatus = {};
  for (const [name, ch] of Object.entries(channels)) chStatus[name] = ch.status();
  const { pairCode, pairCodeAt, ...telegram } = cfg.telegram;
  return {
    config: { ...cfg, adminToken: undefined, telegram },
    ollama: await llm.status(),
    recommended: llm.RECOMMENDED,
    pulls: llm.pulls,
    channels: chStatus,
    activity: tools.recentActivity(60),
    memories: tools.memories(),
    files: workspaceFiles(),
    platform: process.platform,
    docker: config.IN_DOCKER,
    pinned: Object.keys(config.pinned()).filter(k => k !== 'adminToken')
  };
}

function osascript(script) {
  return new Promise(resolve => {
    if (process.platform !== 'darwin') return resolve(null);
    execFile('osascript', ['-e', script], (err, stdout) => resolve(err ? null : stdout.trim()));
  });
}

async function handleAdmin(req, res, url) {
  if (!isAdmin(req)) return send(res, 401, { error: 'Open Alfred from the link it printed when it started.' });
  const route = `${req.method} ${url.pathname.replace('/api/admin', '')}`;
  const body = req.method === 'POST' ? await readBody(req) : {};

  switch (route) {
    case 'GET /state':
      return send(res, 200, await state());

    case 'POST /config': {
      const allowed = ['assistantName', 'ollamaUrl', 'model', 'visionModel', 'workspace', 'whatsapp', 'telegram'];
      const clean = Object.fromEntries(Object.entries(body).filter(([k]) => allowed.includes(k)));
      if (clean.telegram) { delete clean.telegram.pairCode; delete clean.telegram.pairCodeAt; }
      config.update(clean);
      if (clean.telegram && ('enabled' in clean.telegram || 'token' in clean.telegram)) await channels.telegram.start().catch(e => console.error(e));
      if (clean.whatsapp && 'enabled' in clean.whatsapp) await channels.whatsapp.start().catch(e => console.error(e));
      return send(res, 200, await state());
    }

    case 'POST /pick-folder': {
      if (config.IN_DOCKER) return send(res, 200, { path: null });
      const p = await osascript('POSIX path of (choose folder with prompt "Pick the folder Alfred may use")');
      return send(res, 200, { path: p ? p.replace(/\/$/, '') : null });
    }

    case 'POST /open-folder': {
      if (config.IN_DOCKER) return send(res, 200, { ok: false });
      const opener = { darwin: 'open', win32: 'explorer' }[process.platform] || 'xdg-open';
      execFile(opener, [tools.workspace()], () => {});
      return send(res, 200, { ok: true });
    }

    case 'POST /models/pull':
      llm.pull(String(body.name || ''));
      return send(res, 200, { ok: true });

    case 'POST /whatsapp/logout':
      await channels.whatsapp.logout();
      config.update({ whatsapp: { enabled: false } });
      return send(res, 200, await state());

    case 'POST /telegram/pair': {
      const code = String(crypto.randomInt(100000, 1000000));
      config.update({ telegram: { pairCode: code, pairCodeAt: Date.now() } });
      return send(res, 200, { code });
    }

    case 'POST /groups/remove':
      config.removeGroup(String(body.key));
      return send(res, 200, await state());

    case 'POST /memories/remove':
      tools.saveMemories(tools.memories().filter((_, i) => i !== Number(body.index)));
      return send(res, 200, await state());

    case 'POST /chat': {
      let answer = '';
      await agent.handle({
        chatKey: 'dashboard',
        text: String(body.text || ''),
        images: (body.images || []).map(b64 => Buffer.from(b64, 'base64')),
        isGroup: false,
        chatTitle: 'the dashboard',
        addressed: true,
        sender: { id: 'owner', name: 'the owner', owner: true }
      }, async reply => { if (reply !== 'On it…') answer = reply; });
      return send(res, 200, { answer });
    }
  }
  return send(res, 404, { error: 'not found' });
}

function start(chs) {
  channels = chs;
  const cfg = config.get();
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    try {
      if (url.pathname.startsWith('/api/admin/')) return await handleAdmin(req, res, url);
      // For Docker / load balancer health checks. Says nothing private.
      if (url.pathname === '/healthz') {
        const ollama = await llm.status();
        return send(res, 200, { ok: true, ollama: ollama.ok });
      }
      if (url.pathname === '/' || url.pathname === '/index.html') {
        res.writeHead(200, { ...SECURITY_HEADERS, 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' });
        return res.end(fs.readFileSync(path.join(PUBLIC_DIR, 'index.html')));
      }
      return send(res, 404, 'not found');
    } catch (err) {
      console.error(err);
      if (!res.headersSent) send(res, 500, { error: err.message });
    }
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(cfg.port, cfg.host, () => resolve(server));
  });
}

module.exports = { start };
