const { exec, spawn } = require('child_process');
const llm = require('./llm');
const config = require('./config');
const server = require('./server');
const telegram = require('./channels/telegram');
const whatsapp = require('./channels/whatsapp');

async function main() {
  const cfg = config.load();
  const channels = { telegram, whatsapp };

  try {
    await server.start(channels);
  } catch (err) {
    if (err.code === 'EADDRINUSE') {
      console.error(`Port ${cfg.port} is busy. Alfred may already be running. Set PORT=<another number> to use a different one.`);
      process.exit(1);
    }
    throw err;
  }

  // If Ollama is installed but not running, start it so non-technical users don't have to.
  if (!config.IN_DOCKER && !(await llm.status()).ok) {
    try {
      spawn('ollama', ['serve'], { detached: true, stdio: 'ignore' }).on('error', () => {}).unref();
    } catch {}
  }

  for (const [name, ch] of Object.entries(channels)) {
    ch.start().catch(err => console.error(`${name} didn't start:`, err.message));
  }

  const host = cfg.host === '0.0.0.0' ? 'localhost' : cfg.host;
  const origin = (process.env.PUBLIC_URL || (process.env.DOMAIN && `https://${process.env.DOMAIN}`) || `http://${host}:${cfg.port}`).replace(/\/+$/, '');
  const link = `${origin}/#token=${cfg.adminToken}`;
  console.log(config.IN_DOCKER ? '\n  Alfred is running.' : '\n  Alfred is running on this computer.');
  console.log(`  Open your dashboard: ${link}\n`);

  if (!process.env.NO_OPEN && process.stdout.isTTY) {
    const opener = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'start ""' : 'xdg-open';
    exec(`${opener} "${link}"`, () => {});
  }

  const shutdown = async () => {
    await Promise.allSettled(Object.values(channels).map(c => c.stop()));
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
