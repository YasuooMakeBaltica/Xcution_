// Shared pieces for the automated tests: a throwaway test database, the site
// running on a spare port, and a tally of passed and failed checks.
const fs = require('fs');
const os = require('os');
const net = require('net');
const path = require('path');
const { spawn } = require('child_process');
const { Pool } = require('pg');

const ROOT = path.join(__dirname, '..');
const SETUP_CODE = 'boss-setup-123';

// The tests wipe the database they use, so they refuse anything that doesn't
// look like a test database.
function testDatabaseUrl() {
  const url = process.env.TEST_DATABASE_URL || 'postgres://localhost:5432/xcution_test';
  let name = '';
  try {
    name = decodeURIComponent(new URL(url).pathname.slice(1));
  } catch {
    throw new Error('TEST_DATABASE_URL is not a valid postgres:// address.');
  }
  if (!/test/i.test(name)) {
    throw new Error(`The tests wipe their database, so its name must contain "test" (got "${name}"). Set TEST_DATABASE_URL.`);
  }
  return url;
}

async function resetDatabase(url) {
  const db = new Pool({ connectionString: url });
  try {
    await db.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  } finally {
    await db.end();
  }
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

// Starts src/server.js against the test database, with files kept in `dir`.
async function startSite({ databaseUrl, dir }) {
  const port = await freePort();
  const logFile = path.join(dir, `server-${port}.log`);
  const log = fs.openSync(logFile, 'a');
  const env = {
    ...process.env,
    NODE_ENV: 'test',
    PORT: String(port),
    DATABASE_URL: databaseUrl,
    ADMIN_SETUP_CODE: SETUP_CODE,
    SESSION_SECRET: 'test-only-session-secret-0123456789abcdef',
    UPLOAD_DIR: path.join(dir, 'uploads'),
    KEEP_AWAKE: 'off',
    CLOUDINARY_URL: '', // never upload test files anywhere real
    DISCORD_URL: '',
  };
  const child = spawn(process.execPath, ['src/server.js'], { cwd: ROOT, env, stdio: ['ignore', log, log] });
  const base = `http://127.0.0.1:${port}`;
  const started = Date.now();
  for (;;) {
    if (child.exitCode !== null) throw new Error(`The site stopped while starting. See ${logFile}`);
    try {
      const res = await fetch(`${base}/healthz`);
      if (res.ok) break;
    } catch { /* not listening yet */ }
    if (Date.now() - started > 30000) {
      child.kill();
      throw new Error(`The site didn't start within 30 seconds. See ${logFile}`);
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  const stop = () => new Promise((resolve) => {
    if (child.exitCode !== null) return resolve();
    child.once('exit', () => resolve());
    child.kill();
  });
  return { base, port, stop, logFile };
}

function tally() {
  const results = { passed: 0, failed: [] };
  const check = (ok, name) => {
    console.log(`${ok ? '  ok  ' : '  FAIL'} ${name}`);
    if (ok) results.passed += 1;
    else results.failed.push(name);
  };
  return { results, check };
}

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'xcution-test-'));
}

const fixture = (name) => path.join(__dirname, 'fixtures', name);

// Browser helpers shared by the suites.
function browserTools(browser, base) {
  const errors = [];
  const watch = (page) => {
    page.on('console', (m) => m.type() === 'error' && !m.text().startsWith('Failed to load resource') && errors.push(m.text()));
    page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
    page.on('dialog', (d) => d.accept());
    return page;
  };
  const newPage = async (options = {}) => watch(await (await browser.newContext(options)).newPage());
  const alertText = async (p) => (await p.locator('.alert').first().textContent().catch(() => '')).trim();
  const csrfOf = (p) => p.getAttribute('[name=_csrf]', 'value');
  const signup = async (p, username, password, code, confirm = password) => {
    await p.goto(`${base}/signup`);
    await p.fill('[name=invite]', code);
    await p.fill('[name=username]', username);
    await p.fill('[name=password]', password);
    await p.fill('[name=confirm]', confirm);
    await p.click('form button.btn-block');
    return alertText(p);
  };
  const login = async (p, username, password) => {
    await p.goto(`${base}/login`);
    await p.fill('[name=username]', username);
    await p.fill('[name=password]', password);
    await p.click('form button.btn-block');
    await p.waitForLoadState();
  };
  return { errors, watch, newPage, alertText, csrfOf, signup, login };
}

module.exports = {
  ROOT, SETUP_CODE, testDatabaseUrl, resetDatabase, startSite, tally, makeTempDir, fixture, browserTools,
};
