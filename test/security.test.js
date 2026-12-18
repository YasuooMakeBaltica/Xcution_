// Security checks: safe headers, redirects after login stay on this site,
// logins end when they should (logout, password change, removed member),
// floods get slowed down, and drive-by visitors get short sessions.
// Runs on an empty database (see run.js).
const http = require('http');
const { SETUP_CODE, browserTools } = require('./harness');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

module.exports = async function securityTests({ base, db, browser, check }) {
  const { errors, newPage, alertText, csrfOf, signup, login } = browserTools(browser, base);

  const waitFor = async (fn, ms = 4000) => {
    const start = Date.now();
    while (Date.now() - start < ms) {
      if (await fn()) return true;
      await sleep(50);
    }
    return false;
  };
  const cookieOf = async (p) => (await p.context().cookies()).map((c) => `${c.name}=${c.value}`).join('; ');
  const sessionsOf = async (userId) =>
    (await db.query(`SELECT COUNT(*)::int AS n FROM "session" WHERE sess->>'userId' = $1`, [String(userId)])).rows[0].n;

  // A chat's live stream, opened the way a chat page does it.
  const openStream = (cookie, chatId) => new Promise((resolve) => {
    const stream = { events: [], status: 0, ended: false };
    stream.gone = () => stream.events.find((e) => e.event === 'gone');
    const req = http.get(`${base}/chats/${chatId}/stream`, { headers: { Cookie: cookie, Accept: 'text/event-stream' } }, (res) => {
      stream.status = res.statusCode;
      let buffer = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => {
        buffer += chunk;
        let cut;
        while ((cut = buffer.indexOf('\n\n')) >= 0) {
          const block = buffer.slice(0, cut);
          buffer = buffer.slice(cut + 2);
          const event = /^event: (.+)$/m.exec(block);
          const data = /^data: (.+)$/m.exec(block);
          if (event) stream.events.push({ event: event[1], data: data ? JSON.parse(data[1]) : null });
        }
      });
      res.on('end', () => { stream.ended = true; });
      resolve(stream);
    });
    req.on('error', () => { stream.ended = true; resolve(stream); });
    stream.close = () => req.destroy();
  });

  // ---------- People ----------
  const boss = await newPage();
  await signup(boss, 'Boss', 'password123', SETUP_CODE);
  const invite = async () => {
    await boss.goto(`${base}/admin`);
    await boss.click('text=Generate code');
    return (await boss.textContent('#new-code')).trim();
  };
  const ids = async () => Object.fromEntries((await db.query('SELECT username, id FROM users')).rows.map((r) => [r.username, r.id]));

  // ---------- Headers and cookies ----------
  const first = await fetch(`${base}/signup`);
  const csp = first.headers.get('content-security-policy') || '';
  check(csp.includes("script-src 'self'") && csp.includes("frame-ancestors 'none'") && !csp.includes('unsafe-inline'),
    'strict Content Security Policy (no inline scripts, no framing)');
  check(first.headers.get('x-content-type-options') === 'nosniff', 'browsers may not guess file types');
  const cookie = first.headers.get('set-cookie') || '';
  check(/HttpOnly/i.test(cookie) && /SameSite=Lax/i.test(cookie), 'login cookie is HttpOnly and SameSite');

  const visitor = await newPage();
  await visitor.goto(`${base}/signup`);
  const visitorCookie = (await visitor.context().cookies()).find((c) => c.name === 'xc.sid');
  const visitorDays = (visitorCookie.expires - Date.now() / 1000) / 86400;
  check(visitorDays > 0.9 && visitorDays < 1.1, `logged-out visitors get a 1-day session (${visitorDays.toFixed(2)} days)`);
  const bossCookie = (await boss.context().cookies()).find((c) => c.name === 'xc.sid');
  const bossDays = (bossCookie.expires - Date.now() / 1000) / 86400;
  check(bossDays > 29 && bossDays < 31, `members stay logged in for 30 days (${bossDays.toFixed(1)} days)`);

  // ---------- Redirects after logging in ----------
  const rook = await newPage();
  await signup(rook, 'Rook', 'password123', await invite());
  const tryNext = async (next) => {
    const p = await newPage();
    await p.goto(`${base}/login`);
    const res = await p.request.post(`${base}/login`, {
      form: { _csrf: await csrfOf(p), username: 'Boss', password: 'password123', next }, maxRedirects: 0,
    });
    await p.context().close();
    return res.headers().location;
  };
  check(await tryNext('/u/Boss') === '/u/Boss', 'login returns to the page you came from');
  const sneaky = ['//evil.example', '/\\evil.example', 'https://evil.example', '/\t/evil.example', ' //evil.example'];
  const landed = [];
  for (const next of sneaky) landed.push(await tryNext(next));
  check(landed.every((l) => l === '/'), `login never sends you to another site (${landed.join(', ')})`);

  // ---------- Live chats end with the login ----------
  const { Rook: rookId, Boss: bossId } = await ids();
  const rookPhone = await newPage();
  await login(rookPhone, 'Rook', 'password123');
  const laptopStream = await openStream(await cookieOf(rook), 1);
  const phoneStream = await openStream(await cookieOf(rookPhone), 1);
  check(laptopStream.status === 200 && phoneStream.status === 200, 'chat streams open for a member');
  const outsider = await openStream(await cookieOf(rook), 2);
  check(outsider.status === 404, "members can't open the Admins chat stream");
  const forgedLogout = await rook.request.post(`${base}/logout`, { form: { _csrf: 'nope' } });
  check(forgedLogout.status() === 403, 'logging out needs the form token');

  await rook.goto(`${base}/`);
  await rook.click('nav button:has-text("Log out")');
  await rook.waitForURL(`${base}/signup`);
  await waitFor(() => laptopStream.ended);
  check(laptopStream.ended && /logged out/.test((laptopStream.gone() || {}).data?.reason || ''), 'logging out closes that device\'s open chats');
  await sleep(300);
  check(!phoneStream.ended && !phoneStream.gone(), '...but not the chats open on other devices');

  // ---------- Changing the password logs out other devices ----------
  await login(rook, 'Rook', 'password123');
  const otherTab = await rook.context().newPage();
  await otherTab.goto(`${base}/account`);
  check(await sessionsOf(rookId) === 2, 'two devices logged in');
  await rook.goto(`${base}/account`);
  await rook.fill('[name=current]', 'password123');
  await rook.fill('form[action="/account/password"] [name=password]', 'newpassword456');
  await rook.fill('form[action="/account/password"] [name=confirm]', 'newpassword456');
  await rook.click('form[action="/account/password"] button');
  check((await alertText(rook)).includes('1 other device was logged out'), `password change says other devices were logged out ("${await alertText(rook)}")`);
  await waitFor(() => phoneStream.ended);
  check(/password was changed/.test((phoneStream.gone() || {}).data?.reason || ''), 'the other device\'s open chat closes right away');
  await rookPhone.goto(`${base}/account`);
  check(rookPhone.url().startsWith(`${base}/signup`), 'the other device has to log in again');
  check(await sessionsOf(rookId) === 1, 'only one login left in the database');
  await otherTab.fill('[name=bio]', 'still here');
  await otherTab.click('text=Save profile');
  check((await alertText(otherTab)).includes('Profile updated'), 'forms in other tabs on the same device keep working');
  await login(rookPhone, 'Rook', 'password123');
  check(rookPhone.url().includes('/login'), 'old password stops working');
  await login(rookPhone, 'Rook', 'newpassword456');
  check(rookPhone.url() === `${base}/`, 'new password works');

  // Guessing the current password is limited.
  await rook.goto(`${base}/account`);
  const rookCsrf = await csrfOf(rook);
  const statuses = [];
  for (let i = 0; i < 11; i++) {
    const res = await rook.request.post(`${base}/account/password`, {
      form: { _csrf: rookCsrf, current: `guess-${i}`, password: 'whatever123', confirm: 'whatever123' },
    });
    statuses.push(res.status());
  }
  check(statuses.slice(0, 10).every((s) => s === 400) && statuses[10] === 429, `guessing the current password gets blocked (${statuses.join(',')})`);

  // ---------- Removed members lose every login ----------
  const pawn = await newPage();
  await signup(pawn, 'Pawn', 'password123', await invite());
  const pawnTablet = await newPage();
  await login(pawnTablet, 'Pawn', 'password123');
  const pawnId = (await ids()).Pawn;
  const pawnStream = await openStream(await cookieOf(pawnTablet), 1);
  check(await sessionsOf(pawnId) === 2, 'member logged in on two devices');
  await boss.goto(`${base}/admin`);
  await boss.locator('#members tr', { has: boss.locator('a:text-is("Pawn")') }).locator('button:has-text("Remove")').last().click();
  await waitFor(() => pawnStream.ended);
  check(await sessionsOf(pawnId) === 0, 'removing a member deletes all their logins');
  check(/removed/.test((pawnStream.gone() || {}).data?.reason || ''), 'their open chats close right away');

  // ---------- Too many open chats ----------
  const bossCookieHeader = await cookieOf(boss);
  const many = [];
  for (let i = 0; i < 13; i++) many.push(await openStream(bossCookieHeader, 1));
  await waitFor(() => many[0].ended);
  check(many[0].ended && /too many tabs/.test((many[0].gone() || {}).data?.reason || '') && many.slice(1).every((s) => !s.ended),
    'one member can keep at most 12 chats open (the oldest closes)');
  for (const s of many) s.close();

  // ---------- Floods ----------
  const spam = await newPage();
  await signup(spam, 'Spammer', 'password123', await invite());
  await spam.goto(`${base}/posts/new`);
  const spamCsrf = await csrfOf(spam);
  const postStatuses = [];
  for (let i = 0; i < 11; i++) {
    const res = await spam.request.post(`${base}/posts`, { multipart: { _csrf: spamCsrf, title: `flood ${i}`, body: 'x' } });
    postStatuses.push(res.status());
  }
  check(postStatuses.slice(0, 10).every((s) => s === 200) && postStatuses[10] === 429, `posting is limited to 10 in 10 minutes (${postStatuses.join(',')})`);
  const { rows: [spamPost] } = await db.query("SELECT id FROM posts WHERE title = 'flood 0'");
  for (let i = 0; i < 32; i++) {
    await spam.request.post(`${base}/posts/${spamPost.id}/comments`, { form: { _csrf: spamCsrf, body: `comment ${i}` } });
  }
  const { rows: [{ n: commentCount }] } = await db.query('SELECT COUNT(*)::int AS n FROM comments WHERE post_id = $1', [spamPost.id]);
  check(commentCount === 30, `commenting is limited to 30 in 5 minutes (${commentCount} saved)`);
  let groupBlocked = '';
  for (let i = 0; i < 11; i++) {
    const res = await spam.request.post(`${base}/chats`, { form: { _csrf: spamCsrf, name: `Group ${i}`, members: String(bossId) } });
    if (res.status() === 400) groupBlocked = `${i}: ${(await res.text()).includes('a lot of groups')}`;
  }
  check(groupBlocked === '10: true', `making groups is limited to 10 an hour (${groupBlocked || 'never blocked'})`);

  // ---------- Guessing invite codes (last: it blocks sign-ups from this address) ----------
  const guesser = await newPage();
  await guesser.goto(`${base}/signup`);
  const guessCsrf = await csrfOf(guesser);
  const answers = [];
  for (let i = 0; i < 21; i++) {
    const res = await guesser.request.post(`${base}/signup`, {
      form: { _csrf: guessCsrf, username: `Guess${i}`, password: 'password123', confirm: 'password123', invite: `XC-AAAA-AAAA-AA${String(i).padStart(2, '2')}` },
    });
    const text = await res.text();
    answers.push(text.includes('Too many wrong invite codes') ? 'blocked' : text.includes('invalid') ? 'invalid' : `other ${res.status()}`);
  }
  check(answers.slice(0, 20).every((a) => a === 'invalid') && answers[20] === 'blocked', `guessing invite codes gets blocked after 20 tries (${answers[20]})`);
  check((await db.query("SELECT COUNT(*)::int AS n FROM users WHERE username LIKE 'Guess%'")).rows[0].n === 0, 'no accounts made by guessing');

  check(errors.length === 0, `no browser errors${errors.length ? `: ${errors.join(' | ')}` : ''}`);
};
