// Settings live in data/config.json on this machine; the dashboard edits them.
require('dotenv').config();
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const DATA_DIR = process.env.ALFRED_DATA_DIR || path.join(__dirname, '..', 'data');
const CONFIG_PATH = path.join(DATA_DIR, 'config.json');

const list = v => (v || '').split(',').map(s => s.trim()).filter(Boolean);
const newKey = prefix => `${prefix}_${crypto.randomBytes(18).toString('base64url')}`;

// Running in the Docker image (set in the Dockerfile). There's no desktop to open
// folders on, and Ollama is a separate container rather than an app on this machine.
const IN_DOCKER = process.env.ALFRED_DOCKER === '1';

// Settings a server operator pins with environment variables. They win over
// data/config.json and the dashboard can't change them.
function pinned() {
  const env = process.env;
  const out = {};
  if (env.OLLAMA_URL) out.ollamaUrl = env.OLLAMA_URL;
  if (env.WORKSPACE) out.workspace = env.WORKSPACE;
  if (env.ADMIN_TOKEN) out.adminToken = env.ADMIN_TOKEN;
  if (env.PORT) out.port = Number(env.PORT);
  if (env.HOST) out.host = env.HOST;
  return out;
}

function defaults() {
  const env = process.env;
  return {
    port: Number(env.PORT) || 4747,
    host: env.HOST || '127.0.0.1',
    adminToken: newKey('admin'),
    assistantName: 'Alfred',
    ollamaUrl: env.OLLAMA_URL || 'http://127.0.0.1:11434',
    // 8B models are noticeably more reliable with sheets; 3B fits smaller laptops.
    model: env.MODEL || (os.totalmem() >= 15e9 ? 'llama3.1:8b' : 'qwen2.5:3b'),
    visionModel: env.VISION_MODEL || '',
    workspace: env.WORKSPACE || path.join(os.homedir(), 'Alfred'),
    // Groups Alfred has been invited into: [{ key: 'whatsapp:123@g.us', title }]
    groups: [],
    whatsapp: {
      enabled: false,
      // 'own': linked to your personal number. Only answers your "Message yourself"
      //        chat, or people who start a message with "Alfred".
      // 'dedicated': a spare number just for Alfred. Answers allowed people directly.
      mode: 'own',
      allowedNumbers: []
    },
    telegram: {
      enabled: Boolean(env.TELEGRAM_BOT_TOKEN),
      token: env.TELEGRAM_BOT_TOKEN || '',
      ownerIds: list(env.OWNER_IDS),
      allowedUsers: []
    }
  };
}

let current;

function load() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  let saved = {};
  try {
    saved = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
  } catch (err) {
    if (err.code !== 'ENOENT') console.error(`Couldn't read ${CONFIG_PATH}:`, err.message);
  }
  const base = defaults();
  current = {
    ...base,
    ...saved,
    whatsapp: { ...base.whatsapp, ...saved.whatsapp },
    telegram: { ...base.telegram, ...saved.telegram },
    ...pinned()
  };
  save();
  return current;
}

function save() {
  fs.writeFileSync(CONFIG_PATH, JSON.stringify(current, null, 2), { mode: 0o600 });
}

function get() {
  return current || load();
}

function update(patch) {
  const cfg = get();
  for (const [k, v] of Object.entries(patch)) {
    if (k === 'adminToken' || k in pinned()) continue;
    if (v && typeof v === 'object' && !Array.isArray(v) && cfg[k] && typeof cfg[k] === 'object' && !Array.isArray(cfg[k])) {
      cfg[k] = { ...cfg[k], ...v };
    } else {
      cfg[k] = v;
    }
  }
  save();
  return cfg;
}

// ---------- groups ----------

const groupOn = key => get().groups.some(g => g.key === key);
function addGroup(key, title) {
  if (!groupOn(key)) update({ groups: [...get().groups, { key, title: title || key }] });
}
function removeGroup(key) {
  update({ groups: get().groups.filter(g => g.key !== key) });
}

// "alfred", "Alfred,", "@alfred" anywhere as a word
function calledByName(text) {
  const name = get().assistantName.toLowerCase().replace(/[^a-z0-9]/g, '');
  return new RegExp(`(^|[^a-z0-9])@?${name}([^a-z0-9]|$)`, 'i').test(text || '');
}

module.exports = { get, load, save, update, newKey, pinned, IN_DOCKER, DATA_DIR, groupOn, addGroup, removeGroup, calledByName };
