// Voice and video calls: ringing, joining, real connections between browsers
// (with a pretend camera and microphone), mute and camera, leaving, and who is
// allowed to do what. Runs on an empty database (see run.js).
const bcrypt = require('bcryptjs');
const { SETUP_CODE, browserTools } = require('./harness');

module.exports = async function callTests({ base, db, browser, check }) {
  const { errors, newPage, signup, login } = browserTools(browser, base);
  const PASS = 'harbor lights at nine';
  const wait = (p, fn, arg, timeout = 15000) => p.waitForFunction(fn, arg, { timeout }).then(() => true, () => false);

  // ---------- People and a group ----------
  const boss = await newPage();
  await signup(boss, 'Boss', 'password123', SETUP_CODE);
  const hash = bcrypt.hashSync('password123', 4);
  for (const name of ['Rook', 'Ghost', 'Outsider', 'Extra1', 'Extra2', 'Extra3']) {
    await db.query('INSERT INTO users (username, password_hash) VALUES ($1, $2)', [name, hash]);
  }
  const id = async (name) => (await db.query('SELECT id FROM users WHERE username = $1', [name])).rows[0].id;
  const { rows: [group] } = await db.query("INSERT INTO chats (name, kind, owner_id) VALUES ('Crew', 'group', $1) RETURNING id", [await id('Boss')]);
  for (const name of ['Boss', 'Rook', 'Ghost', 'Extra1', 'Extra2', 'Extra3']) {
    await db.query('INSERT INTO chat_members (chat_id, user_id) VALUES ($1, $2)', [group.id, await id(name)]);
  }
  const chatUrl = `${base}/chats/${group.id}`;
  const page = async (name) => {
    const p = await newPage();
    await login(p, name, 'password123');
    return p;
  };
  const rook = await page('Rook');
  const ghost = await page('Ghost');
  const outsider = await page('Outsider');

  // Nothing to call with until the chat has a passphrase.
  await boss.goto(chatUrl);
  await boss.waitForSelector('.lock-setup:not([hidden])');
  check(await boss.locator('.call-start').isHidden(), 'no call buttons before the chat has a passphrase');
  const early = await boss.evaluate(async (url) => {
    const r = await fetch(`${url}/call/join`, {
      method: 'POST', headers: { Accept: 'application/json' },
      body: new URLSearchParams({ _csrf: document.body.dataset.csrf, tab: window.XCCall.tab }),
    });
    return [r.status, (await r.json()).error];
  }, chatUrl);
  check(early[0] === 409 && early[1].includes('passphrase'), `calls need the passphrase first (${early[0]})`);
  await boss.fill('.lock-setup input[name=pass]', PASS);
  await boss.fill('.lock-setup input[name=pass2]', PASS);
  await boss.click('.lock-setup .lock-submit');
  await boss.waitForSelector('.composer:not([hidden])');
  check(await boss.locator('.call-start').isVisible(), 'call buttons show once the chat is unlocked');
  const unlock = async (p) => {
    await p.goto(chatUrl);
    await p.waitForSelector('.lock-unlock:not([hidden])');
    await p.fill('.lock-unlock input[name=pass]', PASS);
    await p.click('.lock-unlock .lock-submit');
    await p.waitForSelector('.composer:not([hidden])');
  };
  await unlock(rook);
  await unlock(ghost);

  // ---------- Starting a call rings the group ----------
  await rook.goto(`${base}/chats`);
  await ghost.goto(`${base}/`);
  await outsider.goto(`${base}/`);
  await rook.waitForTimeout(300); // their pages are listening
  const signals = [];
  boss.on('request', (r) => { if (r.url().endsWith('/call/signal')) signals.push(r.postData() || ''); });
  await boss.click('.call-start [data-call-join="voice"]');
  await boss.waitForSelector('.call-panel:not([hidden]) .call-tile.call-me', { timeout: 10000 });
  check(await boss.locator('.call-start').isHidden() && await boss.locator('.call-bar').isHidden(), 'starting a call opens the call panel');
  check(await rook.waitForSelector('.ring', { timeout: 5000 }).then(() => true, () => false)
    && (await rook.textContent('.ring')).includes('Boss is calling') && (await rook.textContent('.ring')).includes('Crew'),
  'the call rings on the chat list: ' + (await rook.textContent('.ring').catch(() => '')).trim());
  check(await ghost.waitForSelector('.ring', { timeout: 5000 }).then(() => true, () => false), 'and on the feed');
  await outsider.waitForTimeout(800);
  check(await outsider.locator('.ring').count() === 0, "people who aren't in the group don't hear it");
  check(await wait(boss, () => [...document.querySelectorAll('.msg-note')].some((n) => n.textContent.includes('started a call'))),
    'the chat notes that a call started');
  const listPage = await page('Rook');
  await listPage.goto(`${base}/chats`);
  check((await listPage.textContent(`a[href="/chats/${group.id}"]`)).includes('In call · 1'), 'the chat list shows the call');
  await listPage.context().close();

  // ---------- Joining ----------
  await rook.click('.ring .btn:has-text("Join")');
  await rook.waitForURL(`${chatUrl}`, { timeout: 10000 }).catch(() => {});
  check(await rook.waitForSelector('.call-panel:not([hidden]) .call-tile.call-me', { timeout: 10000 }).then(() => true, () => false),
    '"Join" on the ring opens the chat and joins the call');
  check(!rook.url().includes('#'), 'the #join in the address is cleaned up');
  const connected = (p, name) => wait(p, (n) => {
    const tile = [...document.querySelectorAll('.call-tile')].find((t) => t.querySelector('.call-name span').textContent === n);
    return tile && tile.dataset.state === 'connected';
  }, name);
  check(await connected(boss, 'Rook') && await connected(rook, 'Boss'), 'Boss and Rook are connected to each other');
  const hearing = (p, name) => wait(p, (n) => {
    const tile = [...document.querySelectorAll('.call-tile')].find((t) => t.querySelector('.call-name span').textContent === n);
    const a = tile && tile.querySelector('audio');
    return a && a.srcObject && a.srcObject.getAudioTracks().some((t) => t.readyState === 'live') && !a.paused;
  }, name);
  check(await hearing(boss, 'Rook') && await hearing(rook, 'Boss'), 'each hears the other');
  check(await wait(boss, () => document.querySelector('.call-tile:not(.call-me).speaking'), null, 10000),
    "the ring around a tile shows who's talking");
  check(signals.length > 0 && signals.every((body) => {
    const sent = new URLSearchParams(body).get('body') || '';
    const env = JSON.parse(sent);
    return env.iv && env.ct && !sent.includes('v=0') && !sent.includes('candidate');
  }), `call setup is encrypted before it's sent (${signals.length} messages)`);
  check(await ghost.locator('.ring').count() === 1, 'still ringing for Ghost');
  await ghost.click('.ring .btn:has-text("Decline")');
  check(await wait(boss, () => document.querySelector('.call-note').textContent.includes('Ghost declined'), null, 5000),
    'declining tells the people in the call');

  // ---------- Microphone and camera ----------
  await rook.click('[data-call-mic]');
  check(await wait(boss, () => {
    const t = [...document.querySelectorAll('.call-tile')].find((x) => x.querySelector('.call-name span').textContent === 'Rook');
    return t && t.classList.contains('mic-off');
  }, null, 5000), 'muting shows on the other side');
  check(await rook.evaluate(() => document.querySelector('[data-call-mic]').getAttribute('aria-pressed')) === 'true', 'the mute button shows it is on');
  await rook.click('[data-call-mic]');
  await rook.click('[data-call-cam]');
  check(await wait(boss, () => {
    const t = [...document.querySelectorAll('.call-tile')].find((x) => x.querySelector('.call-name span').textContent === 'Rook');
    const v = t && t.querySelector('video');
    return t.classList.contains('cam-on') && !t.classList.contains('mic-off') && v && v.videoWidth > 0;
  }, null, 15000), "turning the camera on mid-call: Boss sees Rook's video");
  check(await rook.evaluate(() => document.querySelector('.call-me video').videoWidth > 0), 'Rook sees their own camera');

  // ---------- A third person, and the limit of 5 ----------
  await ghost.goto(chatUrl);
  await ghost.waitForSelector('.call-bar:not([hidden])', { timeout: 10000 });
  check((await ghost.textContent('.call-bar-text')).includes('Boss') && (await ghost.textContent('.call-bar-text')).includes('Rook'),
    'the chat shows the call going on and who is in it');
  await ghost.click('.call-bar [data-call-join="video"]');
  check(await connected(ghost, 'Boss') && await connected(ghost, 'Rook') && await connected(boss, 'Ghost') && await connected(rook, 'Ghost'),
    'a third person connects to both');
  check(await wait(rook, () => {
    const t = [...document.querySelectorAll('.call-tile')].find((x) => x.querySelector('.call-name span').textContent === 'Ghost');
    return t && t.classList.contains('cam-on') && t.querySelector('video').videoWidth > 0;
  }), '"Join with video" sends video');
  // Two more join (no camera or mic needed to test the limit), then a sixth is refused.
  const joinFrom = (p) => p.evaluate(async (url) => {
    const r = await fetch(`${url}/call/join`, {
      method: 'POST', headers: { Accept: 'application/json' },
      body: new URLSearchParams({ _csrf: document.body.dataset.csrf, tab: window.XCCall.tab }),
    });
    return [r.status, (await r.json()).error || ''];
  }, chatUrl);
  const extras = [];
  for (const name of ['Extra1', 'Extra2', 'Extra3']) {
    const p = await page(name);
    await p.goto(chatUrl);
    await p.waitForTimeout(300);
    extras.push(p);
  }
  const results = [await joinFrom(extras[0]), await joinFrom(extras[1]), await joinFrom(extras[2])];
  check(results[0][0] === 200 && results[1][0] === 200 && results[2][0] === 409 && results[2][1].includes('full'),
    `a call holds 5 people (${results.map((r) => r[0]).join(',')})`);
  // A page that vanishes without saying goodbye (crash, lost signal) is dropped after 10 seconds.
  await extras[0].close();
  await extras[1].context().close();
  check(!(await wait(boss, () => document.querySelectorAll('.call-tile').length === 3, null, 4000)),
    "a page that drops off isn't removed at once (it may come back)");
  check(await wait(boss, () => document.querySelectorAll('.call-tile').length === 3, null, 12000),
    'but it is removed after a few seconds');

  // ---------- Who can do what ----------
  const { rows: [{ key_version: kv }] } = await db.query('SELECT key_version FROM chats WHERE id = $1', [group.id]);
  const envelope = '{"iv":"AAAAAAAAAAAAAAAA","ct":"QUFBQQ=="}';
  const api = (p, path, fields) => p.evaluate(async ([url, f]) => {
    const r = await fetch(url, {
      method: 'POST', headers: { Accept: 'application/json' },
      body: new URLSearchParams({ _csrf: document.body.dataset.csrf, tab: window.XCCall.tab, ...f }),
    });
    return r.status;
  }, [`${chatUrl}${path}`, fields]);
  check(await api(outsider, '/call/join', {}) === 404, "someone who isn't in the group can't join (404)");
  check(await api(outsider, '/call/signal', { to: String(await id('Boss')), kv: String(kv), body: envelope }) === 404,
    "or send setup messages into the call");
  check(await api(extras[2], '/call/signal', { to: String(await id('Boss')), kv: String(kv), body: envelope }) === 409,
    "a group member who isn't in the call can't either");
  check(await api(rook, '/call/signal', { to: String(await id('Extra3')), kv: String(kv), body: envelope }) === 404,
    "messages only go to people in the call");
  check(await api(rook, '/call/signal', { to: String(await id('Boss')), kv: String(kv), body: 'v=0 plain offer' }) === 400,
    'setup messages must be encrypted');
  check(await api(rook, '/call/signal', { to: String(await id('Boss')), kv: String(kv + 1), body: envelope }) === 409,
    'and use the current passphrase');
  const wrongTab = await rook.evaluate(async (url) => (await fetch(`${url}/call/join`, {
    method: 'POST', headers: { Accept: 'application/json' },
    body: new URLSearchParams({ _csrf: document.body.dataset.csrf, tab: 'not-a-real-tab-id' }),
  })).status, chatUrl);
  check(wrongTab === 409, 'joining needs the chat open in that tab');

  // ---------- Leaving the page, and being removed from the group ----------
  await boss.goto(`${base}/chats`);
  const bossGone = () => ![...document.querySelectorAll('.call-tile .call-name span')].some((s) => s.textContent === 'Boss');
  check(await wait(rook, bossGone, null, 3000), 'leaving the page leaves the call straight away');
  await boss.goto(chatUrl);
  await boss.waitForSelector('.composer:not([hidden])');
  check(await boss.locator('.call-bar').isVisible() && (await boss.textContent('.call-bar-text')).includes('Rook')
    && !(await boss.textContent('.call-bar-text')).includes('you'), 'coming back shows the call without you in it');
  const extra3 = extras[2];
  check((await joinFrom(extra3))[0] === 200 && await wait(rook, () => document.querySelectorAll('.call-tile').length === 3, null, 8000),
    'Extra3 joins');
  await boss.click('.chat-people summary');
  await boss.click(`form[action="/chats/${group.id}/members/${await id('Extra3')}/remove"] button`);
  check(await wait(rook, () => document.querySelectorAll('.call-tile').length === 2, null, 3000),
    'removing someone from the group drops them from the call at once');

  // ---------- Ending ----------
  await ghost.click('[data-call-leave]');
  check(await ghost.locator('.call-panel').isHidden() && await ghost.locator('.call-bar').isVisible(), 'hanging up closes the call panel');
  await rook.click('[data-call-leave]');
  check(await wait(rook, () => document.querySelector('.call-bar').hidden && !document.querySelector('.call-start').hidden, null, 5000),
    'when the last person leaves, the call is over');
  check(await wait(rook, () => [...document.querySelectorAll('.msg-note')].some((n) => n.textContent.includes('ended the call'))),
    'the chat notes that the call ended');
  check(await rook.evaluate(() => document.querySelectorAll('video, audio').length === 0 || [...document.querySelectorAll('video, audio')].every((m) => !m.srcObject)),
    'camera and microphone are let go');

  // A call that ends while still ringing stops ringing.
  await ghost.goto(`${base}/`);
  await ghost.waitForTimeout(300);
  await boss.click('.call-start [data-call-join="voice"]');
  check(await ghost.waitForSelector('.ring', { timeout: 5000 }).then(() => true, () => false), 'a new call rings again');
  await boss.waitForSelector('.call-tile.call-me');
  await boss.click('[data-call-leave]');
  check(await ghost.waitForSelector('.ring', { state: 'detached', timeout: 5000 }).then(() => true, () => false),
    'and stops ringing when the caller hangs up');

  check(errors.length === 0, 'no browser errors ' + JSON.stringify(errors));
};
