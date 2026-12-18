// Backups: downloading one from the Admin page, refusing bad restores without
// touching anything, restoring exactly, and the npm run backup / restore
// commands. Runs after site.test.js, on the data it made.
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const bcrypt = require('bcryptjs');
const { browserTools } = require('./harness');

module.exports = async function backupTests({ base, db, browser, check, dir, databaseUrl, root }) {
  const { errors, newPage } = browserTools(browser, base);
  const script = (name, ...args) => execFileSync(process.execPath, [path.join('scripts', name), ...args], {
    cwd: root, env: { ...process.env, DATABASE_URL: databaseUrl }, stdio: 'pipe',
  }).toString();

  async function snapshot() {
    const { rows: tables } = await db.query(`SELECT table_name FROM information_schema.tables WHERE table_schema='public' AND table_name <> 'session' ORDER BY 1`);
    const out = {};
    // Rows sorted as a whole: tables like chat_reads have several rows per first column,
    // and their order on disk can change after a restore even though the data is the same.
    for (const { table_name: t } of tables) out[t] = (await db.query(`SELECT * FROM "${t}"`)).rows.map((row) => JSON.stringify(row)).sort().join('\n');
    return out;
  }
  const same = (a, b) => Object.keys(a).length === Object.keys(b).length && Object.keys(a).every((k) => a[k] === b[k]);
  const diff = (a, b) => Object.keys(a).filter((k) => a[k] !== b[k]);

  await db.query(`INSERT INTO users (username, password_hash, is_admin) VALUES ('Keeper', $1, TRUE)`, [bcrypt.hashSync('keeperpass1', 4)]);
  const page = await newPage({ acceptDownloads: true });
  const login = async (p) => {
    await p.goto(base + '/login'); await p.fill('[name=username]', 'Keeper'); await p.fill('[name=password]', 'keeperpass1');
    await p.click('form button.btn-block'); await p.waitForURL(base + '/');
  };
  await login(page);
  const before = await snapshot();
  const counts = Object.fromEntries(await Promise.all(Object.keys(before).map(async (t) => [t, before[t] ? before[t].split('\n').length : 0])));

  // Download
  await page.goto(base + '/admin');
  check(await page.locator('#backup h2').textContent() === 'Backup', 'admin page has Backup section');
  const [dl] = await Promise.all([page.waitForEvent('download'), page.click('#backup button:has-text("Download backup")')]);
  const file = path.join(dir, 'test-backup.json');
  await dl.saveAs(file);
  check(/^xcution-backup-\d{4}-\d{2}-\d{2}-\d{2}-\d{2}\.json$/.test(dl.suggestedFilename()), 'file name ' + dl.suggestedFilename());
  const data = JSON.parse(fs.readFileSync(file, 'utf8'));
  check(data.format === 'xcution-backup' && !data.tables.session, 'backup format ok, logins left out');
  check(Object.keys(counts).every((t) => data.tables[t] && data.tables[t].rows.length === counts[t]), 'every table and row is in the backup');
  check(data.tables.chat_messages.rows.length > 0 && data.tables.chat_keys.rows.length > 0, 'encrypted chats included');

  // Members can't download or restore
  const mp = await newPage();
  await mp.goto(base + '/login'); await mp.fill('[name=username]', 'Ghost'); await mp.fill('[name=password]', 'password123'); await mp.click('form button.btn-block');
  await mp.waitForURL(base + '/');
  const mcsrf = await mp.getAttribute('[name=_csrf]', 'value');
  const r = await mp.request.post(base + '/admin/backup', { form: { _csrf: mcsrf } });
  check(r.status() === 403 && !(r.headers()['content-disposition'] || '').includes('attachment'), 'non-admin cannot download a backup (' + r.status() + ')');
  const noCsrf = await page.request.post(base + '/admin/backup', { form: {} });
  check(noCsrf.status() === 403, 'download needs the form token');

  // Damage the data
  await db.query('DELETE FROM posts');
  await db.query(`UPDATE users SET username = 'Changed' WHERE username = 'Ghost'`);
  await db.query(`INSERT INTO invite_codes (code) VALUES ('XC-JUNK-JUNK-JUNK')`);

  const restore = async (fileToUse, password, confirm) => {
    await page.goto(base + '/admin');
    await page.click('#backup summary');
    await page.setInputFiles('#backup [name=backup]', fileToUse);
    await page.fill('#backup [name=password]', password);
    await page.fill('#backup [name=confirm]', confirm);
    // Wait for the page that comes back (not just the current one), so an old message is never read.
    await Promise.all([page.waitForEvent('load'), page.click('#backup button:has-text("Restore backup")')]);
    return (await page.locator('.alert').first().textContent().catch(() => '')).trim();
  };
  check((await restore(file, 'wrongpass', 'RESTORE')).includes('Wrong password'), 'wrong password: nothing restored');
  check((await db.query('SELECT COUNT(*)::int AS n FROM posts')).rows[0].n === 0, 'database untouched after refusal');
  check((await restore(file, 'keeperpass1', 'restore')).includes('Type RESTORE'), 'must type RESTORE');
  fs.writeFileSync(path.join(dir, 'not-backup.json'), '{"hello": 1}');
  check((await restore(path.join(dir, 'not-backup.json'), 'keeperpass1', 'RESTORE')).includes("isn't an XCUTION backup"), 'other files refused');
  fs.writeFileSync(path.join(dir, 'broken.json'), '{not json');
  check((await restore(path.join(dir, 'broken.json'), 'keeperpass1', 'RESTORE')).includes("isn't an XCUTION backup"), 'broken file refused');
  // Damaged backup: all or nothing
  const bad = JSON.parse(JSON.stringify(data));
  bad.tables.chat_messages.rows.push(bad.tables.chat_messages.rows[0]); // duplicate id -> fails midway
  fs.writeFileSync(path.join(dir, 'bad-backup.json'), JSON.stringify(bad));
  const failedRestore = await restore(path.join(dir, 'bad-backup.json'), 'keeperpass1', 'RESTORE');
  const pc = (await db.query('SELECT COUNT(*)::int AS n FROM posts')).rows[0].n, cc = (await db.query(`SELECT COUNT(*)::int AS n FROM users WHERE username='Changed'`)).rows[0].n;
  check(pc === 0 && cc === 1, 'failed restore leaves everything as it was (' + failedRestore.slice(0, 60) + ')');

  const msg = await restore(file, 'keeperpass1', 'RESTORE');
  check(page.url().startsWith(base + '/login') && msg.includes('Backup restored'), 'restored, sent to log in: ' + msg);
  const after = await snapshot();
  check(same(before, after), 'database exactly as before ' + diff(before, after).join(','));
  await mp.goto(base + '/');
  check(mp.url().includes('/signup'), 'other members logged out too');
  // New rows continue after restored ids
  await login(page);
  const maxPost = (await db.query('SELECT MAX(id)::int AS m FROM posts')).rows[0].m;
  await page.goto(base + '/posts/new'); await page.fill('[name=title]', 'After restore'); await page.fill('[name=body]', 'Numbering check.'); await page.click('form button.btn-block'); await page.waitForURL(/\/posts\/\d+/);
  check(Number(page.url().split('/').pop()) === maxPost + 1, 'new post numbering continues (' + page.url().split('/').pop() + ')');
  await db.query(`DELETE FROM posts WHERE title = 'After restore'`);

  // Command line: backup, then restore into a brand-new empty database
  const cliFile = path.join(dir, 'cli-backup.json');
  script('backup.js', cliFile);
  const cli = JSON.parse(fs.readFileSync(cliFile, 'utf8'));
  check(cli.tables.users.rows.length === counts.users, 'npm run backup saves the same data');
  const snapBefore = await snapshot();
  await db.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  const out = script('restore.js', cliFile, '--yes');
  check(out.includes('Restored'), 'npm run restore into an empty database: ' + out.trim().split('\n').pop());
  const snapAfter = await snapshot();
  check(same(snapBefore, snapAfter), 'empty database now identical ' + diff(snapBefore, snapAfter).join(','));

  check(errors.length === 0, 'no page errors ' + JSON.stringify(errors));
};
