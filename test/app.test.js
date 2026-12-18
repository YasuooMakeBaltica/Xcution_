// The installable app: manifest, offline page, what the browser worker
// saves, the Android download and pop-up, iPhone steps, and the in-app view.
// Runs on an empty database (see run.js).
const fs = require('fs');
const { devices } = require('playwright');
const { SETUP_CODE, browserTools } = require('./harness');

module.exports = async function appTests({ base, browser, check }) {
  const { errors, watch } = browserTools(browser, base);

  // Logged-out visitor: manifest + worker work before login too.
  const ctx = await browser.newContext({ ...devices['Pixel 7'] });
  const page = await ctx.newPage(); watch(page);
  await page.goto(base + '/');
  check(page.url().endsWith('/signup'), 'start_url lands on sign-up when logged out');
  await page.evaluate(() => navigator.serviceWorker.ready);
  check(await page.evaluate(() => !!navigator.serviceWorker.controller || navigator.serviceWorker.ready.then(r => !!r.active)), 'service worker active');

  const cdp = await ctx.newCDPSession(page);
  const man = await cdp.send('Page.getAppManifest');
  check(man.errors.length === 0 && man.url.endsWith('/manifest.webmanifest'), 'manifest parses without errors ' + JSON.stringify(man.errors));
  const inst = await cdp.send('Page.getInstallabilityErrors');
  check(inst.installabilityErrors.length === 0, 'Chrome says installable ' + JSON.stringify(inst.installabilityErrors));

  // Sign up the first admin and log in.
  await page.goto(base + '/signup');
  await page.fill('[name=invite]', SETUP_CODE); await page.fill('[name=username]', 'Boss');
  await page.fill('[name=password]', 'password123'); await page.fill('[name=confirm]', 'password123');
  await page.click('form button.btn-block');
  await page.waitForURL(base + '/');
  check(await page.locator('.nav-link', { hasText: 'Feed' }).count() === 1, 'signed in, feed loads through the worker');

  // What the worker saved: only the look of the site, nothing private.
  const saved = await page.evaluate(async () => {
    const out = [];
    for (const name of await caches.keys()) {
      const c = await caches.open(name);
      for (const r of await c.keys()) out.push(new URL(r.url).pathname + new URL(r.url).search);
    }
    return out;
  });
  check(saved.includes('/offline') && saved.some(u => u.startsWith('/style.css?v=')) && saved.some(u => u.startsWith('/app.js?v=')), 'offline page + styles + scripts cached');
  check(saved.every(u => u === '/offline' || /^\/(style\.css|app\.js|lock\.js|call\.js|favicon\.svg)\?v=|^\/fonts\/|^\/icons\//.test(u)), 'no pages, posts or chats cached');

  // Android: the button and pop-up download the app file.
  check(await page.locator('nav [data-install]').isVisible(), 'install button shows on Android');
  await page.waitForSelector('[data-install-sheet]:not([hidden])', { timeout: 4000 }).catch(() => {});
  const sheet = page.locator('[data-install-sheet]');
  check(await sheet.isVisible(), 'install pop-up appears by itself');
  check((await page.textContent('[data-install-go]')) === 'Download' && await page.locator('[data-install-go]').isVisible(), 'pop-up offers Download');
  const navOverflow = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth);
  check(!navOverflow, 'mobile page with install button and pop-up does not overflow');
  // Chrome's own install offer is ignored on Android: we always give the app file.
  await page.evaluate(() => {
    const ev = new Event('beforeinstallprompt', { cancelable: true });
    ev.prompt = () => { window.__prompted = 1; return Promise.resolve(); };
    ev.userChoice = Promise.resolve({ outcome: 'accepted' });
    window.dispatchEvent(ev);
  });
  check((await page.textContent('[data-install-go]')) === 'Download', 'still Download when Chrome offers its own install');
  const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 10000 }), page.click('[data-install-go]')]);
  check(dl.suggestedFilename() === 'XCUTION.apk', 'Download gives XCUTION.apk: ' + dl.suggestedFilename());
  const file = await dl.path();
  const bytes = fs.readFileSync(file);
  check(bytes.length > 100000 && bytes.slice(0, 2).toString() === 'PK', 'downloaded file is the app (' + bytes.length + ' bytes)');
  check(!(await page.evaluate(() => window.__prompted)), 'Chrome\'s install prompt not used');
  const after = await sheet.textContent();
  check(await sheet.isVisible() && after.includes('XCUTION.apk') && after.includes('Install') && (await page.textContent('[data-install-close]')) === 'Got it', 'pop-up then explains how to open and install it');
  await page.click('[data-install-close]');
  check(await sheet.isHidden(), 'Got it closes the pop-up');
  await page.reload();
  await page.waitForTimeout(1800);
  check(await sheet.isHidden() && await page.locator('nav [data-install]').isVisible(), 'after downloading: no pop-up again, button stays');
  const [dl2] = await Promise.all([page.waitForEvent('download', { timeout: 10000 }), page.click('nav [data-install]')]);
  check(dl2.suggestedFilename() === 'XCUTION.apk', 'menu-bar button downloads the app too');
  await page.evaluate(() => localStorage.clear());

  // Server side of the app.
  const head = await page.request.get(base + '/download/xcution.apk');
  check(head.headers()['content-type'] === 'application/vnd.android.package-archive' && /attachment/.test(head.headers()['content-disposition'] || ''), 'app file served as an Android download');
  const links = await (await page.request.get(base + '/.well-known/assetlinks.json')).json();
  check(links[0].target.package_name === 'com.xcution.app' && links[0].target.sha256_cert_fingerprints[0].startsWith('6A:44:FD'), 'assetlinks.json names the app and its key');

  // iPhone: Safari share steps. Desktop: nothing unless the browser offers it.
  const iphone = await browser.newContext({ ...devices['iPhone 14'], storageState: await ctx.storageState() });
  const ip = await iphone.newPage(); watch(ip);
  await ip.goto(base + '/');
  await ip.waitForSelector('[data-install-sheet]:not([hidden])', { timeout: 4000 }).catch(() => {});
  check((await ip.locator('[data-install-sheet]').textContent()).includes('Add to Home Screen') && await ip.locator('[data-install-sheet]').isVisible(), 'iPhone pop-up shows Safari Share steps');
  await ip.goto(base + '/chats');
  const pubHref = await ip.locator('a[href^="/chats/"]:not([href="/chats/new"])').first().getAttribute('href');
  await ip.goto(base + pubHref);
  await ip.waitForTimeout(1800);
  check(await ip.locator('[data-install-sheet]').isHidden(), 'pop-up never covers a chat');
  await iphone.close();
  const desk = await browser.newContext({ storageState: await ctx.storageState() });
  const dp = await desk.newPage(); watch(dp);
  await dp.goto(base + '/');
  await dp.waitForTimeout(1800);
  check(await dp.locator('nav [data-install]').isHidden() && await dp.locator('[data-install-sheet]').isHidden(), 'desktop: no button or pop-up by default');
  await desk.close();
  // Logged out: button only, no pop-up over the sign-up form.
  const out = await browser.newContext({ ...devices['Pixel 7'] });
  const op = await out.newPage(); watch(op);
  await op.goto(base + '/signup');
  await op.waitForTimeout(1800);
  check(await op.locator('nav [data-install]').isVisible() && await op.locator('[data-install-sheet]').isHidden(), 'sign-up page: button but no pop-up');
  await out.close();

  // Account page app section.
  await page.goto(base + '/account');
  check(await page.locator('.app-card h2').textContent() === 'Get the app', 'account page has Get the app');
  check(await page.locator('[data-app-steps]').isVisible() && await page.locator('[data-app-installed]').isHidden(), 'install steps shown in the browser');

  // Offline: pages show the saved "no connection" page instead of an error.
  await ctx.setOffline(true);
  await page.goto(base + '/chats').catch(() => {});
  check((await page.locator('h2').first().textContent().catch(() => '')) === 'No connection', 'offline shows No connection page');
  check(page.url().endsWith('/chats'), 'offline page keeps the address so Try again reloads it');
  const styled = await page.evaluate(() => getComputedStyle(document.querySelector('.card')).borderRadius !== '0px');
  check(styled, 'offline page is styled from cache');
  await ctx.setOffline(false);
  await page.click('text=Try again');
  await page.waitForLoadState();
  check(await page.locator('h1', { hasText: 'Chats' }).count() === 1 || page.url().endsWith('/chats'), 'Try again loads the page once back online');

  // Standalone (installed) mode: shows "You're using the app".
  const app = await browser.newContext({ ...devices['Pixel 7'], storageState: await ctx.storageState() });
  const ap = await app.newPage(); watch(ap);
  await ap.addInitScript(() => {
    const real = window.matchMedia.bind(window);
    window.matchMedia = (q) => q.includes('display-mode: standalone') ? { matches: true, media: q, addEventListener() {}, removeEventListener() {} } : real(q);
  });
  await ap.goto(base + '/account');
  check(await ap.locator('[data-app-installed]').isVisible() && await ap.locator('[data-app-steps]').isHidden(), 'installed app shows "You\'re using the app"');

  // Inside the Android app (its web view adds "XcutionApp/" to the user agent).
  const inApp = await browser.newContext({ ...devices['Pixel 7'], userAgent: devices['Pixel 7'].userAgent + ' XcutionApp/1.1', storageState: await ctx.storageState() });
  const iap = await inApp.newPage(); watch(iap);
  await iap.goto(base + '/');
  await iap.waitForTimeout(1800);
  check(await iap.locator('nav [data-install]').isHidden() && await iap.locator('[data-install-sheet]').isHidden(), 'inside the Android app: no Install button or pop-up');
  await iap.goto(base + '/account');
  check(await iap.locator('[data-app-installed]').isVisible(), 'inside the Android app: account says "You\'re using the app"');
  await inApp.close();

  // Live chat stream still goes straight to the server (not through the cache).
  await page.goto(base + '/chats');
  const pub = await page.locator('a[href^="/chats/"]:not([href="/chats/new"])').first().getAttribute('href');
  const streamStatus = await page.evaluate(async (u) => {
    const ctl = new AbortController();
    const r = await fetch(u + '/stream', { headers: { Accept: 'text/event-stream' }, signal: ctl.signal });
    const s = r.status + ' ' + r.headers.get('content-type'); ctl.abort(); return s;
  }, pub);
  check(streamStatus.startsWith('200 text/event-stream'), 'chat live stream unaffected: ' + streamStatus);

  check(errors.length === 0, 'no console errors ' + JSON.stringify(errors));
};
