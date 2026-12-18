// Chat upgrades: replies, encrypted reactions, "typing…", "Seen by" and
// @mentions in chats. Runs on an empty database (see run.js).
const { SETUP_CODE, browserTools } = require('./harness');

module.exports = async function chatTests({ base, db, browser, check }) {
  const { errors, newPage, csrfOf, signup } = browserTools(browser, base);
  const PASS = 'quiet harbor lights';

  const boss = await newPage();
  await signup(boss, 'Boss', 'password123', SETUP_CODE);
  const invite = async () => {
    await boss.goto(`${base}/admin`);
    await boss.click('text=Generate code');
    return (await boss.textContent('#new-code')).trim();
  };
  const rook = await newPage();
  await signup(rook, 'Rook', 'password123', await invite());
  const ghost = await newPage();
  await signup(ghost, 'Ghost', 'password123', await invite());

  const ready = (p) => p.waitForSelector('.composer:not([hidden])', { timeout: 15000 });
  const unlock = async (p) => {
    await p.waitForSelector('.lock-unlock:not([hidden])', { timeout: 5000 });
    await p.fill('.lock-unlock input[name=pass]', PASS);
    await p.click('.lock-unlock .lock-submit');
    await ready(p);
  };
  const send = async (p, text) => {
    await p.fill('.composer textarea', text);
    await p.press('.composer textarea', 'Enter');
    await p.waitForSelector(`.msg .msg-body:has-text("${text}")`, { timeout: 5000 });
  };
  const msg = (p, text) => p.locator('.msg', { has: p.locator('.msg-body', { hasText: text }) });
  const waitText = (p, selector, text, timeout = 5000) =>
    p.waitForFunction(([sel, t]) => [...document.querySelectorAll(sel)].some((el) => el.textContent.includes(t)), [selector, text], { timeout })
      .then(() => true, () => false);

  await boss.goto(`${base}/chats/1`);
  await boss.waitForSelector('.lock-setup:not([hidden])');
  await boss.fill('.lock-setup input[name=pass]', PASS);
  await boss.fill('.lock-setup input[name=pass2]', PASS);
  await boss.click('.lock-setup .lock-submit');
  await ready(boss);
  await rook.goto(`${base}/chats/1`);
  await unlock(rook);
  await ghost.goto(`${base}/chats/1`);
  await unlock(ghost);

  // ---------- Replies ----------
  await send(boss, 'meet at the docks at nine');
  await rook.waitForSelector('.msg-body:has-text("meet at the docks")', { timeout: 5000 });
  const original = msg(rook, 'meet at the docks');
  await original.hover();
  await original.locator('.tool[data-act="reply"]').click();
  check(await rook.locator('.reply-bar').isVisible() && (await rook.textContent('.reply-bar-name')) === 'Boss'
    && (await rook.textContent('.reply-bar-snippet')).includes('meet at the docks'), 'Reply shows who and what you are answering');
  await rook.press('.composer textarea', 'Escape');
  check(await rook.locator('.reply-bar').isHidden(), 'Escape cancels the reply');
  await original.hover();
  await original.locator('.tool[data-act="reply"]').click();
  await send(rook, 'on my way');
  check(await rook.locator('.reply-bar').isHidden(), 'reply bar closes after sending');
  const replyOnBoss = msg(boss, 'on my way');
  await boss.waitForSelector('.msg:has-text("on my way") .msg-quote .quote-text:has-text("meet at the docks")', { timeout: 5000 }).catch(() => {});
  check((await replyOnBoss.locator('.msg-quote .quote-name').textContent()) === 'Boss'
    && (await replyOnBoss.locator('.msg-quote .quote-text').textContent()).includes('meet at the docks at nine'), 'the reply arrives live with the quote decrypted');
  const { rows: [stored] } = await db.query("SELECT body, reply_to FROM chat_messages WHERE reply_to IS NOT NULL");
  const { rows: [first] } = await db.query('SELECT id FROM chat_messages WHERE chat_id = 1 AND NOT system ORDER BY id LIMIT 1');
  check(stored && stored.reply_to === first.id && !stored.body.includes('on my way'), 'database keeps which message it answers, text still scrambled');
  await replyOnBoss.locator('.msg-quote').click();
  check(await msg(boss, 'meet at the docks').evaluate((el) => el.classList.contains('flash-hi')), 'clicking the quote highlights the original');
  const csrf = await csrfOf(rook);
  // A reply can't point into another chat.
  await db.query("INSERT INTO chats (name, kind) VALUES ('Elsewhere', 'group')");
  const { rows: [elsewhere] } = await db.query("INSERT INTO chat_messages (chat_id, user_id, body, system) VALUES ((SELECT id FROM chats WHERE name = 'Elsewhere'), 1, 'secret', TRUE) RETURNING id");
  const { rows: [{ key_version: kv }] } = await db.query('SELECT key_version FROM chats WHERE id = 1');
  const fake = await rook.request.post(`${base}/chats/1/messages`, {
    headers: { Accept: 'application/json' },
    multipart: { _csrf: csrf, key_version: String(kv), body: '{"iv":"AAAAAAAAAAAAAAAA","ct":"QUFBQQ=="}', reply_to: String(elsewhere.id) },
  });
  const { rows: [fakeRow] } = await db.query('SELECT reply_to FROM chat_messages WHERE id = $1', [(await fake.json()).id]);
  check(fake.ok() && fakeRow.reply_to === null, "replies can't point at messages in other chats");
  await db.query('DELETE FROM chat_messages WHERE id = $1', [(await fake.json()).id]);

  // ---------- Reactions ----------
  const target = msg(ghost, 'on my way');
  await ghost.waitForSelector('.msg-body:has-text("on my way")');
  await target.hover();
  await target.locator('.tool[data-act="react"]').click();
  check(await ghost.locator('.react-picker:not([hidden]) button').count() === 6, 'React opens six emojis');
  await ghost.click('.react-picker button[data-emoji="🔥"]');
  const chipOn = (p) => msg(p, 'on my way').locator('.react-chip');
  await rook.waitForSelector('.msg:has-text("on my way") .react-chip', { timeout: 5000 }).catch(() => {});
  check((await chipOn(rook).textContent()) === '🔥1' && (await chipOn(rook).getAttribute('title')) === 'Ghost', 'reaction shows up live for others, with who reacted');
  check(await ghost.locator('.react-picker').isHidden() && (await chipOn(ghost).getAttribute('class')).includes('mine'), 'your own reaction is marked');
  const { rows: reactRows } = await db.query('SELECT body FROM chat_reactions');
  check(reactRows.length === 1 && !reactRows[0].body.includes('🔥') && reactRows[0].body.startsWith('{"iv":'), 'database only holds the scrambled emoji');
  await boss.waitForSelector('.msg:has-text("on my way") .react-chip', { timeout: 5000 }).catch(() => {});
  await chipOn(boss).click();
  await rook.waitForFunction(() => [...document.querySelectorAll('.react-chip')].some((c) => c.textContent === '🔥2'), null, { timeout: 5000 }).catch(() => {});
  check((await chipOn(rook).textContent()) === '🔥2' && (await chipOn(rook).getAttribute('title')) === 'Ghost, Boss', 'clicking a reaction adds yours');
  await chipOn(boss).click();
  await rook.waitForFunction(() => [...document.querySelectorAll('.react-chip')].some((c) => c.textContent === '🔥1'), null, { timeout: 5000 }).catch(() => {});
  check((await chipOn(rook).textContent()) === '🔥1', 'clicking it again takes yours away');
  await target.hover();
  await target.locator('.tool[data-act="react"]').click();
  await ghost.click('.react-picker button[data-emoji="😂"]');
  await rook.waitForFunction(() => [...document.querySelectorAll('.react-chip')].some((c) => c.textContent === '😂1'), null, { timeout: 5000 }).catch(() => {});
  check(await chipOn(rook).count() === 1 && (await chipOn(rook).textContent()) === '😂1', 'one reaction per person: picking another swaps it');
  await rook.reload();
  await ready(rook);
  await rook.waitForSelector('.msg:has-text("on my way") .react-chip', { timeout: 5000 }).catch(() => {});
  check((await chipOn(rook).textContent()) === '😂1', 'reactions are still there after a reload');
  // The server can't move a reaction to another message: it would no longer match.
  const { rows: [docks] } = await db.query("SELECT id FROM chat_messages WHERE chat_id = 1 AND NOT system ORDER BY id LIMIT 1");
  await db.query('INSERT INTO chat_reactions (message_id, user_id, body, key_version) SELECT $1, user_id, body, key_version FROM chat_reactions LIMIT 1', [docks.id]);
  await rook.reload();
  await ready(rook);
  await rook.waitForTimeout(600);
  check(await msg(rook, 'meet at the docks').locator('.react-chip').count() === 0, 'a reaction copied onto another message is ignored');
  await db.query('DELETE FROM chat_reactions WHERE message_id = $1', [docks.id]);
  const rookCsrf = await csrfOf(rook);
  check((await rook.request.post(`${base}/chats/1/messages/${docks.id}/react`, { form: { _csrf: 'nope', remove: '1' } })).status() === 403, 'reacting needs the form token');
  check((await rook.request.post(`${base}/chats/1/messages/${docks.id}/react`, { form: { _csrf: rookCsrf, key_version: String(kv), body: '🔥' }, headers: { Accept: 'application/json' } })).status() === 400, 'unscrambled reactions are refused');
  check((await rook.request.post(`${base}/chats/2/messages/${docks.id}/react`, { form: { _csrf: rookCsrf, remove: '1' }, headers: { Accept: 'application/json' } })).status() === 404, "can't react in chats you're not in");

  // ---------- Typing ----------
  await rook.locator('.composer textarea').pressSequentially('typing something', { delay: 20 });
  check(await waitText(boss, '.typing-line', 'Rook is typing'), 'others see "Rook is typing…"');
  check(await rook.locator('.typing-line').isHidden(), "you don't see your own typing");
  await rook.press('.composer textarea', 'Enter');
  await boss.waitForSelector('.msg-body:has-text("typing something")', { timeout: 5000 });
  check(await boss.locator('.typing-line').isHidden(), 'typing note goes away when the message arrives');

  // ---------- Seen by ----------
  await send(boss, 'everyone see this?');
  const bothSeen = await boss.waitForFunction(() => /Rook/.test(document.querySelector('.seen-line').textContent)
    && /Ghost/.test(document.querySelector('.seen-line').textContent), null, { timeout: 5000 }).then(() => true, () => false);
  check(bothSeen && await boss.locator('.seen-line').isVisible(), '"Seen by" shows under the newest message');
  const seenText = await boss.textContent('.seen-line');
  check(seenText.includes('Rook') && seenText.includes('Ghost'), `everyone who has read it is listed (${seenText})`);
  await ghost.goto(`${base}/`);
  await send(boss, 'ghost is away');
  await boss.waitForFunction(() => document.querySelector('.seen-line').textContent === 'Seen by Rook', null, { timeout: 5000 }).catch(() => {});
  check((await boss.textContent('.seen-line')) === 'Seen by Rook', 'someone not looking is not listed');
  check(!(await rook.textContent('.seen-line')).includes('Rook'), "you're never listed yourself");
  await ghost.goto(`${base}/chats/1`);
  await ready(ghost);
  check(await waitText(boss, '.seen-line', 'Ghost') && /Seen by (Rook and Ghost|Ghost and Rook)$/.test(await boss.textContent('.seen-line')),
    'opening the chat later updates "Seen by" live');

  // ---------- @mentions in chats ----------
  const box = rook.locator('.composer textarea');
  await box.fill('');
  await box.pressSequentially('hey @gh');
  await rook.waitForSelector('.composer .mention-list:not([hidden])', { timeout: 3000 }).catch(() => {});
  check(await rook.locator('.composer .mention-list li').allTextContents().then((t) => t.join(',')) === '@Ghost', 'typing @gh suggests Ghost');
  await box.press('Enter');
  check(await box.inputValue() === 'hey @Ghost ' && await rook.locator('.msg-body:has-text("hey @Ghost")').count() === 0, 'Enter picks the name instead of sending');
  await box.pressSequentially('you there?');
  await box.press('Enter');
  await ghost.waitForSelector('.msg-body:has-text("you there?")', { timeout: 5000 });
  check(await ghost.locator('.msg-body:has-text("you there?") a.mention-me[href="/u/Ghost"]').count() === 1, 'the person mentioned sees it highlighted');
  check(await boss.locator('.msg-body:has-text("you there?") a.mention[href="/u/Ghost"]').count() === 1, 'mentions link to the profile for everyone');

  // ---------- Deleting a message that was replied to ----------
  await msg(boss, 'meet at the docks').hover();
  await msg(boss, 'meet at the docks').locator('.msg-delete button').click();
  await rook.waitForSelector('.quote-gone', { timeout: 5000 }).catch(() => {});
  check(await rook.locator('.msg:has-text("on my way") .quote-gone').textContent() === 'Original message was deleted', 'quotes of a deleted message say so, live');
  await rook.reload();
  await ready(rook);
  check(await rook.locator('.msg:has-text("on my way") .quote-gone').count() === 1, '...and after a reload');

  // ---------- Phones: tap a message for its tools ----------
  const phoneCtx = await browser.newContext({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 800 }, storageState: await ghost.context().storageState() });
  const phone = await phoneCtx.newPage();
  await phone.goto(`${base}/chats/1`);
  await ready(phone).catch(() => {});
  if (await phone.locator('.lock-unlock:not([hidden])').count()) await unlock(phone);
  const phoneMsg = phone.locator('.msg', { has: phone.locator('.msg-body', { hasText: 'everyone see this' }) });
  check(await phoneMsg.locator('.msg-tools').evaluate((el) => getComputedStyle(el).opacity) === '0', 'on phones the tools stay out of the way');
  await phoneMsg.locator('.msg-body').tap();
  await phone.waitForTimeout(300);
  check(await phoneMsg.locator('.msg-tools').evaluate((el) => getComputedStyle(el).opacity) === '1', '...until you tap the message');

  check(errors.length === 0, `no browser errors${errors.length ? `: ${errors.join(' | ')}` : ''}`);
};
