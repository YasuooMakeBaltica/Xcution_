// Admin panel: members' IP addresses and invite codes, bans (timed, with IP
// blocks), logging members out everywhere, cancelling invite codes, and who
// may do all that. Runs on an empty database (see run.js).
//
// Each browser below pretends to come from its own address by sending an
// X-Forwarded-For header, the way Render's proxy and Cloudflare do.
const { SETUP_CODE, browserTools } = require('./harness');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

module.exports = async function adminTests({ base, db, browser, check }) {
  const { errors, newPage, alertText, csrfOf, signup, login } = browserTools(browser, base);
  const from = (ip) => newPage({ extraHTTPHeaders: { 'X-Forwarded-For': ip } });
  const ids = async () => Object.fromEntries((await db.query('SELECT id, username FROM users')).rows.map((r) => [r.username, r.id]));
  const sessionsOf = async (userId) =>
    (await db.query(`SELECT COUNT(*)::int AS n FROM "session" WHERE sess->>'userId' = $1`, [String(userId)])).rows[0].n;
  const userRow = async (name) => (await db.query('SELECT * FROM users WHERE username = $1', [name])).rows[0];
  const waitFor = async (fn, ms = 4000) => {
    const start = Date.now();
    while (Date.now() - start < ms) {
      if (await fn()) return true;
      await sleep(50);
    }
    return false;
  };

  const boss = await from('192.0.2.10');
  await signup(boss, 'Boss', 'password123', SETUP_CODE);
  const invite = async (p = boss) => {
    await p.goto(`${base}/admin`);
    await p.click('text=Generate code');
    return (await p.textContent('#new-code')).trim();
  };
  const card = (name) => boss.locator(`.member[data-member="${name}"]`);
  const openAdmin = () => boss.goto(`${base}/admin`);
  const press = async (name, text) => {
    await openAdmin();
    await Promise.all([boss.waitForEvent('load'), card(name).locator('button', { hasText: text }).first().click()]);
    return alertText(boss);
  };
  const ban = async (name, { duration = '1d', reason = '', blockIp = true } = {}) => {
    await openAdmin();
    await card(name).locator('.ban-pick summary').click();
    await card(name).locator('select[name=duration]').selectOption(duration);
    if (reason) await card(name).locator('input[name=reason]').fill(reason);
    const box = card(name).locator('input[name=block_ip]');
    if (await box.isEnabled()) await box.setChecked(blockIp);
    await Promise.all([boss.waitForEvent('load'), card(name).locator('.ban-form button').click()]);
    return alertText(boss);
  };

  // ---------- Addresses and invite codes ----------
  const rookCode = await invite();
  const rook = await from('203.0.113.7');
  await signup(rook, 'Rook', 'password123', rookCode);
  await openAdmin();
  check((await card('Rook').locator('.ip-signup code').textContent()) === '203.0.113.7' &&
    (await card('Rook').locator('.ip-last code').textContent()) === '203.0.113.7', 'sign-up and latest IP saved when joining');
  check((await card('Rook').locator('.fact-code').textContent()).includes(rookCode) &&
    (await card('Rook').locator('.fact-code').textContent()).includes('from Boss'), 'shows the invite code they used and who made it');
  check((await card('Boss').locator('.fact-code').textContent()).includes('Setup code'), 'first admin shows the setup code');
  check((await boss.locator('.admin-note code').first().textContent()) === '192.0.2.10', 'admin sees their own address');

  // Made-up entries at the start of the header are ignored; Cloudflare and Render's own entries are skipped.
  const rookPhone = await from('6.6.6.6, 198.51.100.40');
  await login(rookPhone, 'Rook', 'password123');
  check((await userRow('Rook')).last_ip === '198.51.100.40', 'a faked address in front of the real one is ignored');
  const rookLaptop = await from('198.51.100.41, 162.158.10.1, 10.0.0.5');
  await login(rookLaptop, 'Rook', 'password123');
  check((await userRow('Rook')).last_ip === '198.51.100.41', "Cloudflare's and Render's own addresses are skipped");
  await rookPhone.goto(`${base}/`);
  check(await waitFor(async () => (await userRow('Rook')).last_ip === '198.51.100.40'), 'latest IP follows each visit');
  check((await userRow('Rook')).signup_ip === '203.0.113.7', 'sign-up IP stays the same');

  const pawn = await from('203.0.113.7');
  await signup(pawn, 'Pawn', 'password123', await invite());
  const pawnPhone = await from('203.0.113.7');
  await login(pawnPhone, 'Pawn', 'password123');
  await openAdmin();
  check((await card('Rook').locator('.same-ip').textContent()).includes('Pawn') &&
    (await card('Pawn').locator('.same-ip').textContent()).includes('Rook'), 'members sharing an IP are pointed out');

  // Searching by name, IP or code.
  const filter = boss.locator('.member-filter');
  await filter.fill('203.0.113.7');
  const shown = async () => (await boss.locator('.member:visible').evaluateAll((els) => els.map((e) => e.dataset.member))).join(',');
  check(await shown() === 'Rook,Pawn', `searching an IP finds everyone who used it (${await shown()})`);
  await filter.fill(rookCode.toLowerCase());
  check(await shown() === 'Rook', 'searching an invite code finds who used it');
  await filter.fill('nobody-here');
  check(await shown() === '' && await boss.locator('.filter-empty').isVisible(), 'no match says so');
  await filter.fill('');

  const visitor = await newPage();
  await visitor.goto(`${base}/signup`);
  check((await visitor.textContent('.fine-print')).includes('IP address'), 'sign-up page says admins can see IP addresses');

  // ---------- Banning ----------
  await openAdmin();
  await card('Pawn').locator('.ban-pick summary').click();
  check((await card('Pawn').locator('.shared-warn').textContent()).includes('Rook'), 'ban form warns who else uses the IP');
  check((await card('Pawn').locator('select[name=duration] option').allTextContents()).join(',') === '1 hour,1 day,3 days,1 week,30 days,Forever', 'ban lengths to pick from');
  const pawnId = (await ids()).Pawn;
  check(await sessionsOf(pawnId) === 2, 'Pawn is logged in on two devices');
  const banned = await ban('Pawn', { duration: '1d', reason: 'Spamming the chat' });
  check(banned.includes('Pawn is banned for 1 day') && banned.includes('Blocked 203.0.113.7'), `ban confirmed: ${banned}`);
  check(await sessionsOf(pawnId) === 0, 'banned member is logged out of every device');
  await pawnPhone.goto(`${base}/`);
  check(!pawnPhone.url().endsWith(`${base}/`) && /\/(signup|login)/.test(pawnPhone.url()), 'their open app is logged out');
  check((await card('Pawn').locator('.tag-banned').textContent()).startsWith('Banned') &&
    (await card('Pawn').locator('.ban-note').textContent()).includes('Spamming the chat'), 'admin page shows the ban and reason');
  check(await card('Pawn').locator('.ip-signup .ip-blocked').count() === 1, 'blocked addresses are marked');
  check((await boss.locator('#blocked').textContent()).includes('203.0.113.7') && (await boss.locator('#blocked').textContent()).includes('banning Pawn'), 'blocked IP listed');

  const elsewhere = await from('198.51.100.77');
  await login(elsewhere, 'Pawn', 'wrong-password');
  check((await alertText(elsewhere)).includes('Wrong username or password'), 'a wrong password never reveals the ban');
  await login(elsewhere, 'Pawn', 'password123');
  const banText = await alertText(elsewhere);
  check(/banned for 2[34] more hours/.test(banText) && banText.includes('Reason: Spamming the chat'), `banned member sees how long and why: ${banText}`);
  await elsewhere.goto(`${base}/`);
  check(/\/(signup|login)/.test(elsewhere.url()), 'and stays logged out');

  // The blocked address: no new accounts, no logins.
  const altCode = await invite();
  const alt = await from('203.0.113.7');
  const altSignup = await signup(alt, 'PawnAlt', 'password123', altCode);
  check(altSignup.includes('Sign-ups from your network are blocked'), 'no new accounts from a blocked IP');
  check((await db.query('SELECT used_by FROM invite_codes WHERE code = $1', [altCode])).rows[0].used_by === null, 'the invite code is not used up');
  const rookAtPawns = await from('203.0.113.7');
  await login(rookAtPawns, 'Rook', 'password123');
  check((await alertText(rookAtPawns)).includes('Logins from your network are blocked'), 'no logins from a blocked IP');
  await rookPhone.goto(`${base}/`);
  check(rookPhone.url() === `${base}/`, 'other members stay logged in elsewhere');
  const newcomer = await from('198.51.100.88');
  check(!(await signup(newcomer, 'Newbie', 'password123', altCode)).includes('blocked'), 'the same code still works from another network');
  check(newcomer.url() === `${base}/`, 'and the newcomer gets in');

  // Admins can't lock themselves out.
  const meBan = await boss.request.post(`${base}/admin/members/${(await ids()).Boss}/ban`, { form: { _csrf: await csrfOf(boss), duration: '1d' } });
  check((await meBan.text()).includes('ban yourself') && !(await userRow('Boss')).banned_until, "can't ban yourself");
  const ghost = await from('192.0.2.10');
  await signup(ghost, 'Ghost', 'password123', await invite());
  const ghostBan = await ban('Ghost', { duration: 'forever' });
  check(ghostBan.includes('banned for good') && ghostBan.includes("Didn't block 192.0.2.10 because an admin uses it"), `an admin's address is never blocked: ${ghostBan}`);
  const bossAgain = await from('192.0.2.10');
  await login(bossAgain, 'Boss', 'password123');
  check(bossAgain.url() === `${base}/`, 'the admin can still log in from there');
  check((await card('Ghost').locator('.tag-banned').textContent()).trim() === 'Banned for good', 'forever ban shown as "for good"');
  const ghostTry = await from('198.51.100.90');
  await login(ghostTry, 'Ghost', 'password123');
  check((await alertText(ghostTry)) === 'This account is banned.', 'forever ban message has no end date');

  // Unban: the account and its blocked addresses open up again.
  const unbanned = await press('Ghost', 'Unban');
  check(unbanned.includes('Ghost is unbanned'), 'Unban works');
  await login(ghostTry, 'Ghost', 'password123');
  check(ghostTry.url() === `${base}/`, 'unbanned member can log in');
  const unbanPawn = await press('Pawn', 'Unban');
  check(unbanPawn.includes('their addresses are unblocked') && (await boss.locator('#blocked').textContent()).includes('None'), 'unbanning lifts their IP block too');
  await login(rookAtPawns, 'Rook', 'password123');
  check(rookAtPawns.url() === `${base}/`, 'that address works again');

  // A timed ban runs out by itself.
  await ban('Pawn', { duration: '1h' });
  await login(elsewhere, 'Pawn', 'password123');
  check(/banned for (59|60) more minutes|banned for 1 more hour/.test(await alertText(elsewhere)), `1-hour ban: ${await alertText(elsewhere)}`);
  await db.query("UPDATE users SET banned_until = NOW() - INTERVAL '1 minute' WHERE username = 'Pawn'");
  await db.query("UPDATE ip_blocks SET until = NOW() - INTERVAL '1 minute'");
  await login(elsewhere, 'Pawn', 'password123');
  check(elsewhere.url() === `${base}/`, 'when the time is up they can log in again');
  const pawnAgain = await from('203.0.113.7');
  await login(pawnAgain, 'Pawn', 'password123');
  check(pawnAgain.url() === `${base}/`, 'and the address block runs out too');
  await openAdmin();
  check(await card('Pawn').locator('.tag-banned').count() === 0 && (await boss.locator('#blocked').textContent()).includes('None'), 'expired ban no longer shown');

  // Unblocking just the address keeps the ban. (Ghost last came from 198.51.100.90, when logging in above.)
  const ghostAgain = await ban('Ghost', { duration: '7d' });
  check(ghostAgain.includes('Blocked 198.51.100.90') && ghostAgain.includes("Didn't block 192.0.2.10"), `blocks their latest address, not the admin's: ${ghostAgain}`);
  await Promise.all([boss.waitForEvent('load'), boss.locator('#blocked li', { hasText: '198.51.100.90' }).locator('button', { hasText: 'Unblock' }).click()]);
  check((await alertText(boss)).includes('198.51.100.90 is unblocked') && await card('Ghost').locator('.tag-banned').count() === 1, 'unblocking an address keeps the ban');
  await press('Ghost', 'Unban');

  // ---------- Log out everywhere ----------
  const rookId = (await ids()).Rook;
  check(await sessionsOf(rookId) >= 3, 'Rook is logged in on several devices');
  const out = await press('Rook', 'Log out everywhere');
  check(out.includes('Rook is logged out everywhere') && await sessionsOf(rookId) === 0, `logs them out of every device: ${out}`);
  await rookLaptop.goto(`${base}/`);
  check(/\/(signup|login)/.test(rookLaptop.url()), 'their open pages are logged out');
  await login(rookLaptop, 'Rook', 'password123');
  check(rookLaptop.url() === `${base}/`, 'they can log back in with their password');
  const mine = await press('Boss', 'Log out my other devices');
  await bossAgain.goto(`${base}/`);
  check(mine.includes('other device') && /\/(signup|login)/.test(bossAgain.url()), "admin's own other devices are logged out");
  await boss.goto(`${base}/admin`);
  check(boss.url() === `${base}/admin`, 'but not the one they used');

  // ---------- Invite codes a member made ----------
  await press('Rook', 'Make admin');
  const rookCodes = [await invite(rookLaptop), await invite(rookLaptop)];
  await openAdmin();
  check((await card('Rook').locator('button', { hasText: 'unused code' }).textContent()).includes('2 unused codes'), 'shows how many unused codes they made');
  const cancelled = await press('Rook', 'unused code');
  const revoked = (await db.query('SELECT bool_and(revoked) AS all FROM invite_codes WHERE code = ANY($1)', [rookCodes])).rows[0].all;
  check(cancelled.includes('Cancelled 2 unused invite codes made by Rook') && revoked, 'cancels their unused codes');
  check((await signup(await from('198.51.100.92'), 'Late', 'password123', rookCodes[0])).includes('invalid or has already been used'), 'a cancelled code no longer works');
  const lastCode = await invite(rookLaptop);
  const banAdmin = await ban('Rook', { duration: '1h', blockIp: false });
  check(banAdmin.includes('Cancelled 1 unused invite code') &&
    (await db.query('SELECT revoked FROM invite_codes WHERE code = $1', [lastCode])).rows[0].revoked, 'banning someone cancels the codes they made');
  check(!banAdmin.includes('Blocked'), 'IP block is optional');
  await press('Rook', 'Unban');

  // ---------- A done-note waits for the next page ----------
  const noted = await boss.request.post(`${base}/admin/members/${rookId}/logout`, { form: { _csrf: await csrfOf(boss) }, maxRedirects: 0 });
  const background = await boss.request.get(`${base}/admin`, { headers: { 'Sec-Fetch-Mode': 'cors' } });
  await openAdmin();
  check(noted.status() === 302 && !(await background.text()).includes('Rook is logged out') &&
    (await alertText(boss)).includes('Rook is logged out everywhere'), "a page's background requests don't use up the note for the next page");

  // ---------- Only admins ----------
  const member = rookPhone; // Rook is an admin now, so use a plain member
  await login(member, 'Newbie', 'password123');
  const token = await csrfOf(member);
  const forbidden = [];
  for (const path of [`members/${pawnId}/ban`, `members/${pawnId}/unban`, `members/${pawnId}/logout`, `members/${pawnId}/codes/cancel`, 'ip-blocks/1/delete']) {
    const res = await member.request.post(`${base}/admin/${path}`, { form: { _csrf: token, duration: '1d' } });
    if (res.status() !== 403) forbidden.push(`${path}: ${res.status()}`);
  }
  check(forbidden.length === 0, `members can't use any of it ${forbidden.join(', ')}`);
  const page = await member.request.get(`${base}/admin`);
  check(page.status() === 403 && !(await page.text()).includes('203.0.113.7'), "members can't see anyone's IP");
  const noToken = await boss.request.post(`${base}/admin/members/${pawnId}/ban`, { form: { duration: '1d' }, maxRedirects: 0 });
  const pawnNow = await userRow('Pawn');
  check(noToken.status() === 403 && !(pawnNow.banned_until > new Date()), 'bans need the form token');

  // ---------- Backups keep it all ----------
  await ban('Pawn', { duration: '7d', reason: 'Back again' });
  const file = await (await boss.request.post(`${base}/admin/backup`, { form: { _csrf: await csrfOf(boss) } })).json();
  const cols = file.tables.users.columns;
  check(['signup_ip', 'last_ip', 'banned_until', 'ban_reason'].every((c) => cols.includes(c)) && file.tables.ip_blocks.rows.length === 1, 'backup includes addresses, bans and blocked IPs');

  check(errors.length === 0, `no browser errors${errors.length ? `: ${errors.join(' | ')}` : ''}`);
};
