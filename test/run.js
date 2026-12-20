// Runs the automated tests in a real browser against a real (test) database.
//   npm test                 everything
//   npm test -- site app     just some groups (site, app, posts, chat, security, admin, calls)
// Needs: a Postgres database only for tests (TEST_DATABASE_URL, its name must
// contain "test") and Playwright's Chromium (npx playwright install chromium).
require('dotenv').config({ quiet: true }); // TEST_DATABASE_URL can live in .env
const fs = require('fs');
const { Pool } = require('pg');
const h = require('./harness');

// Each group starts with an empty database and a freshly started site.
// The backup checks reuse what the site checks created.
const GROUPS = [
  { name: 'site', suites: ['site', 'backup'] },
  { name: 'app', suites: ['app'] },
  { name: 'posts', suites: ['posts'] },
  { name: 'chat', suites: ['chat'] },
  { name: 'security', suites: ['security'] },
  { name: 'admin', suites: ['admin'] },
  { name: 'calls', suites: ['calls'], fakeMedia: true },
];

async function main() {
  let chromium;
  try {
    ({ chromium } = require('playwright'));
  } catch {
    console.error('Playwright is missing. Run "npm install", then "npx playwright install chromium".');
    process.exit(1);
  }
  const databaseUrl = h.testDatabaseUrl();
  const wanted = process.argv.slice(2);
  const unknown = wanted.filter((w) => !GROUPS.some((g) => g.name === w));
  if (unknown.length) {
    console.error(`Unknown test group: ${unknown.join(', ')}. Pick from: ${GROUPS.map((g) => g.name).join(', ')}.`);
    process.exit(1);
  }
  const groups = wanted.length ? GROUPS.filter((g) => wanted.includes(g.name)) : GROUPS;
  const dir = h.makeTempDir();
  const { results, check } = h.tally();
  const started = Date.now();
  const plainBrowser = await chromium.launch();
  // The call tests get their own browser with a pretend camera and microphone (a test
  // pattern and a beep), allowed without asking. The other tests don't need them.
  let mediaBrowser = null;
  const browserFor = async (group) => {
    if (!group.fakeMedia) return plainBrowser;
    if (!mediaBrowser) mediaBrowser = await chromium.launch({ args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] });
    return mediaBrowser;
  };

  try {
    for (const group of groups) {
      await h.resetDatabase(databaseUrl);
      const site = await h.startSite({ databaseUrl, dir });
      const db = new Pool({ connectionString: databaseUrl });
      const browser = await browserFor(group);
      try {
        for (const suite of group.suites) {
          console.log(`\n${suite}`);
          try {
            await require(`./${suite}.test.js`)({
              base: site.base, db, browser, check, dir, databaseUrl, root: h.ROOT, fixture: h.fixture,
            });
          } catch (err) {
            check(false, `${suite} checks stopped early: ${err.stack || err.message}`);
            break; // later suites in the group depend on this one
          } finally {
            // Close the suite's pages, so open chats stop changing the data.
            await Promise.all(browser.contexts().map((c) => c.close()));
          }
        }
      } finally {
        await db.end();
        await site.stop();
      }
    }
  } finally {
    await plainBrowser.close();
    if (mediaBrowser) await mediaBrowser.close();
  }

  const seconds = Math.round((Date.now() - started) / 1000);
  console.log(`\n${results.passed} passed, ${results.failed.length} failed (${seconds}s)`);
  if (results.failed.length) {
    console.log('\nFailed:');
    for (const name of results.failed) console.log(`  - ${name.split('\n')[0]}`);
    console.log(`\nSite logs and test files are in ${dir}`);
    process.exit(1);
  }
  fs.rmSync(dir, { recursive: true, force: true });
}

main().catch((err) => {
  console.error(err.message || err);
  process.exit(1);
});
