// The whole site, start to finish: invite codes, posts, ranks, profiles,
// moderation, encrypted chats, groups, logging in and out, removing members.
// Runs on an empty database (see run.js).
const fs = require('fs');
const path = require('path');
const { SETUP_CODE, browserTools } = require('./harness');

module.exports = async function siteTests({ base, db, browser, check, dir, fixture }) {
  const { errors, newPage, alertText, csrfOf, signup } = browserTools(browser, base);

  // ---------- Signup + invite codes ----------
  const boss = await newPage();
  check((await signup(boss, 'Boss', 'password123', 'WRONG-CODE')).includes('invalid'), 'wrong code rejected');
  await boss.goto(base + '/signup');
  const sp = await boss.request.post(base + '/signup', { form: { _csrf: await csrfOf(boss), username: 'Boss', password: 'short', confirm: 'short', invite: SETUP_CODE } });
  check(sp.status() === 400 && (await sp.text()).includes('8 characters'), 'short password rejected by server');
  check((await signup(boss, 'Boss', 'password123', SETUP_CODE, 'nope12345')).includes('do not match'), 'mismatched confirm rejected');
  check((await signup(boss, 'Boss', 'password123', SETUP_CODE)).includes('admin'), 'first signup with setup code becomes admin');

  await boss.goto(base + '/admin');
  await boss.fill('[name=note]', 'for Skull'); await boss.click('text=Generate code');
  const code1 = (await boss.textContent('#new-code')).trim();
  check(/^XC-[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/.test(code1), 'invite code generated: ' + code1);
  await boss.click('text=Generate code'); const code2 = (await boss.textContent('#new-code')).trim();
  await boss.check('[name=grants_admin]'); await boss.click('text=Generate code'); const adminCode = (await boss.textContent('#new-code')).trim();
  await boss.locator('tr', { hasText: code2 }).locator('text=Revoke').click();

  const x = await newPage();
  check((await signup(x, 'Sneaky', 'password123', SETUP_CODE)).includes('invalid'), 'setup code dead after first account');
  check((await signup(x, 'Sneaky', 'password123', code2)).includes('invalid'), 'revoked code rejected');
  const skull = await newPage();
  check((await signup(skull, 'boss', 'password123', code1)).includes('taken'), 'case-insensitive duplicate username rejected');
  check((await signup(skull, 'Skull', 'password123', code1.toLowerCase())).includes('Welcome'), 'member signs up with code (lowercase accepted)');
  check((await signup(x, 'Other', 'password123', code1)).includes('invalid'), 'used code cannot be reused');
  check(!(await skull.locator('nav a[href="/admin"]').count()), 'member does not see admin link');
  check((await skull.goto(base + '/admin')).status() === 403, 'member gets 403 on /admin');

  // ---------- Posts ----------
  const makePost = async (p, title, body, files = []) => {
    await p.goto(base + '/posts/new'); await p.fill('[name=title]', title); await p.fill('[name=body]', body);
    if (files.length) await p.setInputFiles('[name=media]', files);
    await p.click('form button.btn-block'); await p.waitForURL(/\/posts\/\d+/); return p.url();
  };
  const bossPost = await makePost(boss, 'Old announcement', 'Posted first.');
  const postUrl = await makePost(skull, 'First drop <script>alert(1)</script>', 'Check this out https://example.com\nline two', [fixture('red.png'), fixture('clip.mp4')]);
  const postId = postUrl.split('/').pop();
  check((await skull.locator('h1.post-title').textContent()).includes('<script>'), 'title is escaped (shown as text)');
  check(await skull.locator('.body a[href="https://example.com"]').count() === 1, 'links are clickable');
  check(await skull.locator('.media-full img').count() === 1 && await skull.locator('.media-full video').count() === 1, 'image + video attached');
  check(await skull.locator('.media-full img').evaluate(i => i.complete && i.naturalWidth > 0), 'image loads');
  await skull.locator('.media-full img').click();
  check(await skull.locator('.lightbox img').count() === 1, 'lightbox opens on image click');
  await skull.keyboard.press('Escape');
  check(await skull.locator('.lightbox').count() === 0, 'lightbox closes with Escape');
  await skull.fill('.comment-form textarea', 'nice one'); await skull.click('.comment-form button');
  check(await skull.locator('.comment').count() === 1, 'comment posted');

  await skull.goto(base + '/posts/new');
  fs.writeFileSync(path.join(dir, 'evil.html'), '<h1>hi</h1>');
  await skull.fill('[name=title]', 'bad'); await skull.setInputFiles('[name=media]', path.join(dir, 'evil.html')); await skull.click('form button.btn-block');
  check((await alertText(skull)).includes('Only JPG'), 'disallowed file type rejected');

  // ---------- Reactions ----------
  await skull.goto(postUrl);
  const fire = skull.locator('.react').first();
  await fire.click(); await skull.waitForTimeout(300);
  check((await fire.locator('.count').textContent()) === '1' && (await fire.getAttribute('class')).includes('mine'), 'reaction added in place (no reload)');
  await skull.reload();
  check((await skull.locator('.react').first().locator('.count').textContent()) === '1', 'reaction saved after reload');
  await skull.locator('.react').first().click(); await skull.waitForTimeout(300);
  check((await skull.locator('.react').first().locator('.count').textContent()) === '0', 'clicking again removes reaction');
  const badEmoji = await skull.request.post(base + `/posts/${postId}/react`, { form: { _csrf: await csrfOf(skull), emoji: '🍕' }, headers: { Accept: 'application/json' } });
  check(badEmoji.status() === 400, 'unknown reaction emoji rejected');
  const forgedReact = await skull.request.post(base + `/posts/${postId}/react`, { form: { _csrf: 'nope', emoji: '🔥' } });
  check(forgedReact.status() === 403, 'reaction without valid CSRF token blocked');
  await boss.goto(base + '/'); await boss.locator(`#post-${postId} .react`).nth(1).click(); await boss.waitForTimeout(300);
  check((await boss.locator(`#post-${postId} .react`).nth(1).locator('.count').textContent()) === '1', 'reactions work from the feed');

  // ---------- Ranks ----------
  await boss.goto(base + '/admin');
  const skullCard = boss.locator('.member[data-member="Skull"]');
  check((await skullCard.locator('.rank-option .rank-name').allTextContents()).map(t => t.trim()).join(',') === 'No rank,Lightborn,Xcutioner,Judge,Jury,Fullbringer', 'rank picker lists the Discord roles');
  const rankAction = await skullCard.locator('form.rank-menu').getAttribute('action');
  const oddRank = await boss.request.post(base + rankAction, { form: { _csrf: await csrfOf(boss), rank: 'Enforcer' } });
  check((await oddRank.text()).includes('Pick one of the ranks'), 'only the Discord roles can be picked');
  await boss.goto(base + '/admin');
  check((await skullCard.locator('.rank-current').textContent()).trim() === 'No rank', 'a made-up rank is not saved');
  await skullCard.locator('.rank-pick summary').click();
  check(await skullCard.locator('.rank-menu').isVisible(), 'rank picker opens');
  await boss.mouse.click(5, 300);
  check(await skullCard.locator('.rank-menu').isHidden(), 'clicking elsewhere closes it');
  await skullCard.locator('.rank-pick summary').click();
  await Promise.all([boss.waitForEvent('load'), skullCard.locator('button.rank-option', { hasText: 'Judge' }).click()]);
  check((await alertText(boss)).includes('Skull is now Judge'), 'admin sets a rank from the list');
  check((await skullCard.locator('.rank-pick > summary .rank-dot').getAttribute('class')).includes('rank-judge') &&
    (await skullCard.locator('button.rank-option.current').textContent()).trim() === 'Judge', 'admin page shows the rank and its color');
  await skull.goto(postUrl);
  const rankTag = skull.locator('.post-full .byline .tag').first();
  check((await rankTag.textContent()).trim() === 'Judge' && (await rankTag.getAttribute('class')).includes('rank-judge'), 'rank shows on posts with its color class');
  check(await rankTag.evaluate(e => getComputedStyle(e).color) === 'rgb(176, 124, 204)', 'Judge tag is purple');
  const memberRank = await skull.request.post(base + '/admin/members/1/rank', { form: { _csrf: await csrfOf(skull), rank: 'King' } });
  check(memberRank.status() === 403, 'members cannot set ranks');

  // ---------- Profile picture + bio ----------
  await skull.goto(base + '/account');
  await skull.setInputFiles('[name=avatar]', fixture('red.png')); await skull.fill('[name=bio]', 'Quiet but deadly.');
  await skull.click('text=Save profile');
  check((await alertText(skull)).includes('Profile picture and bio saved'), 'profile saved');
  const navAvatar = await skull.locator('.nav-user img.avatar').getAttribute('src');
  check(!!navAvatar && navAvatar.startsWith('/uploads/'), 'avatar shows in the top bar');
  check((await skull.request.get(base + navAvatar)).status() === 200, 'avatar file is served');
  await skull.goto(base + '/u/Skull');
  check((await skull.locator('.profile-head .bio').textContent()).includes('Quiet but deadly.'), 'bio shows on profile');
  check(await skull.locator('.profile-head img.avatar').count() === 1, 'avatar shows on profile');
  await skull.goto(base + '/account'); await skull.setInputFiles('[name=avatar]', fixture('clip.mp4')); await skull.click('text=Save profile');
  check((await alertText(skull)).includes('Only JPG'), 'video rejected as profile picture');
  await skull.goto(base + '/account');
  const longBio = await skull.request.post(base + '/account/profile', { multipart: { _csrf: await csrfOf(skull), bio: 'x'.repeat(301) } });
  check(longBio.status() === 400, 'bio over 300 characters rejected');
  await skull.goto(base + '/account'); await skull.check('[name=remove_avatar]'); await skull.click('text=Save profile');
  check(await skull.locator('.nav-user img.avatar').count() === 0 && (await skull.request.get(base + navAvatar)).status() === 404, 'removing avatar deletes the file');

  // ---------- Pinned posts ----------
  const memberPin = await skull.request.post(base + `/posts/${postId}/pin`, { form: { _csrf: await csrfOf(skull), pin: '1' } });
  check(memberPin.status() === 403, 'members cannot pin');
  await boss.goto(bossPost); await boss.click('text=Pin to top');
  check(await boss.locator('.pin-badge').count() === 1, 'admin pins a post (Pinned badge shows)');
  await boss.goto(base + '/');
  check((await boss.locator('.post-card').first().getAttribute('id')) === 'post-' + bossPost.split('/').pop(), 'pinned (older) post is first in feed');
  await boss.goto(bossPost); await boss.click('text=Unpin');
  await boss.goto(base + '/');
  check((await boss.locator('.post-card').first().getAttribute('id')) === 'post-' + postId, 'unpinned post drops back to date order');

  // ---------- Moderation ----------
  const lt = await newPage();
  check((await signup(lt, 'Lieutenant', 'password123', adminCode)).includes('admin'), 'admin invite code makes an admin');
  await boss.goto(postUrl);
  check(await boss.locator('.post-actions button:has-text("Delete")').count() === 1, 'admin sees delete on others\' posts');
  await boss.locator('.comment button:has-text("Delete")').click();
  check(await boss.locator('.comment').count() === 0, 'admin deleted comment');
  const forged = await lt.request.post(base + `/posts/${postId}/delete`, { form: { _csrf: 'nope' } });
  check(forged.status() === 403, 'forged CSRF request blocked');


  // ---------- Chats (end-to-end encrypted) ----------
  const PASS = 'black van at nine';
  const unlock = async (p, pass) => {
    await p.waitForSelector('.lock-unlock:not([hidden])', { timeout: 5000 });
    await p.fill('.lock-unlock input[name=pass]', pass); await p.click('.lock-unlock .lock-submit');
  };
  const lockChat = async (p, pass, wipe = true) => {
    await p.waitForSelector('.lock-setup:not([hidden])', { timeout: 5000 });
    await p.fill('.lock-setup input[name=pass]', pass); await p.fill('.lock-setup input[name=pass2]', pass);
    if (await p.locator('.lock-setup input[name=wipe]').count()) await p.locator('.lock-setup input[name=wipe]').setChecked(wipe);
    await p.click('.lock-setup .lock-submit');
    await p.waitForSelector('.composer:not([hidden])', { timeout: 15000 });
  };
  const ready = (p) => p.waitForSelector('.composer:not([hidden])', { timeout: 15000 });
  await boss.goto(base + '/chats');
  check(await boss.locator('.chat-row-name').allTextContents().then(t => t.join(',')) === 'Public,Admins', 'admin sees Public and Admins chats');
  await skull.goto(base + '/chats');
  check(await skull.locator('.chat-row-name').allTextContents().then(t => t.join(',')) === 'Public', 'member sees Public only');
  check((await skull.goto(base + '/chats/2')).status() === 404, 'member cannot open Admins chat');

  // a message from before encryption existed
  const { rows: [bossUser] } = await db.query("SELECT id FROM users WHERE username = 'Boss'");
  await db.query("INSERT INTO chat_messages (chat_id, user_id, body) VALUES (1, $1, 'old plain hello')", [bossUser.id]);

  // locking the Public chat
  await skull.goto(base + '/chats/1');
  check(await skull.locator('.lock-waiting:not([hidden])').count() === 1 && await skull.locator('.composer:not([hidden])').count() === 0, 'members wait for an admin to lock a new chat');
  const skullCsrf = await csrfOf(skull);
  check((await skull.request.post(base + '/chats/1/key', { form: { _csrf: skullCsrf, salt: 'A'.repeat(22) + '==', check: '{"iv":"AAAAAAAAAAAAAAAA","ct":"AAAA"}', iterations: '600000' }, headers: { Accept: 'application/json' } })).status() === 403, 'members cannot set the Public passphrase');
  check((await skull.request.post(base + '/chats/1/messages', { headers: { Accept: 'application/json' }, multipart: { _csrf: skullCsrf, body: 'hello' } })).status() === 400, 'nothing can be sent before the chat is locked');
  await boss.goto(base + '/chats/1');
  check(await boss.locator('.lock-setup:not([hidden])').count() === 1, 'admin is asked to lock the chat');
  await boss.fill('.lock-setup input[name=pass]', 'short'); await boss.fill('.lock-setup input[name=pass2]', 'short'); await boss.click('.lock-setup .lock-submit');
  check((await boss.locator('.lock-setup .lock-error').textContent()).includes('10 characters'), 'short passphrase refused');
  await boss.fill('.lock-setup input[name=pass]', PASS); await boss.fill('.lock-setup input[name=pass2]', PASS + 'x'); await boss.click('.lock-setup .lock-submit');
  check((await boss.locator('.lock-setup .lock-error').textContent()).includes("don't match"), 'mismatched passphrases refused');
  await lockChat(boss, PASS, false);
  check(await boss.locator('.msg', { hasText: 'old plain hello' }).locator('.tag-plain').count() === 1, 'older unencrypted message is labelled "not encrypted"');
  const { rows: [keyRow] } = await db.query('SELECT * FROM chat_keys WHERE chat_id = 1');
  check(keyRow && !JSON.stringify(keyRow).includes('black van'), 'server stores no passphrase, only salt and check value');
  await skull.waitForSelector('.lock-unlock:not([hidden])', { timeout: 5000 }).catch(() => {});
  check(await skull.locator('.lock-unlock:not([hidden])').count() === 1, 'open chat asks for the passphrase as soon as it is locked');
  await skull.fill('.lock-unlock input[name=pass]', 'wrong passphrase'); await skull.click('.lock-unlock .lock-submit');
  await skull.waitForSelector('.lock-unlock .lock-error:not([hidden])', { timeout: 15000 }).catch(() => {});
  check((await skull.locator('.lock-unlock .lock-error').textContent()).includes("isn't right"), 'wrong passphrase refused');
  await skull.fill('.lock-unlock input[name=pass]', '  ' + PASS + ' '); await skull.click('.lock-unlock .lock-submit');
  await ready(skull);
  check(await skull.locator('.composer:not([hidden])').count() === 1, 'right passphrase unlocks the chat (spaces around it ignored)');
  check((await skull.request.post(base + '/chats/1/messages', { headers: { Accept: 'application/json' }, multipart: { _csrf: skullCsrf, key_version: '1', body: 'plain text' } })).status() === 400, 'server refuses unencrypted text');
  check((await skull.request.post(base + '/chats/1/messages', { headers: { Accept: 'application/json' }, multipart: { _csrf: skullCsrf, key_version: '1', body: '{"iv":"AAAAAAAAAAAAAAAA","ct":"AAAA"}',
    media: { name: 'a.png', mimeType: 'image/png', buffer: fs.readFileSync(fixture('red.png')) } } })).status() === 400, 'server refuses unencrypted files');

  // live delivery between two browsers
  await boss.fill('.composer textarea', 'yo <b>gang</b> https://example.com/x'); await boss.press('.composer textarea', 'Enter');
  await skull.waitForSelector('.msg .msg-body:has-text("yo <b>gang</b>")', { timeout: 5000 }).catch(() => {});
  check(await skull.locator('.msg .msg-body', { hasText: 'yo <b>gang</b>' }).count() === 1, 'message shows up live, decrypted (and HTML stays text)');
  check(await skull.locator('.msg .msg-body a[href="https://example.com/x"]').count() === 1, 'links in decrypted messages are clickable');
  const { rows: stored } = await db.query('SELECT body FROM chat_messages WHERE chat_id = 1 AND key_version IS NOT NULL');
  check(stored.length === 1 && !stored[0].body.includes('gang') && stored[0].body.startsWith('{"iv":'), 'database only holds scrambled text');
  check(await boss.locator('.composer textarea').inputValue() === '', 'composer clears after sending');
  await boss.fill('.composer textarea', 'second line\nwith a break'); await boss.press('.composer textarea', 'Enter');
  await skull.waitForSelector('.msg:has-text("second line")', { timeout: 5000 }).catch(() => {});
  check((await skull.locator('.msg', { hasText: 'second line' }).getAttribute('class')).includes('cont'), 'quick follow-up is grouped under the same name');
  check(await boss.locator('.msg', { hasText: 'yo <b>gang</b>' }).count() === 1, 'sender sees their message once (no duplicates)');
  await skull.fill('.composer textarea', '<img src=x onerror=alert(1)>'); await skull.click('.composer .send');
  await boss.waitForSelector('.msg:has-text("onerror")', { timeout: 5000 }).catch(() => {});
  check(await boss.locator('.msg-body img').count() === 0 && await boss.locator('.msg', { hasText: 'onerror' }).count() === 1, 'script-like message shown as text');
  check((await boss.locator('.msg', { hasText: 'onerror' }).locator('.tag').getAttribute('class')).includes('rank-judge'), 'rank color shows in chat');

  // pictures and videos, scrambled before upload
  await skull.setInputFiles('.composer input[type=file]', [fixture('red.png'), fixture('clip.mp4')]);
  check(await skull.locator('#chat-preview figure').count() === 2, 'attachments preview before sending');
  await skull.fill('.composer textarea', 'pics'); await skull.click('.composer .send');
  await boss.waitForSelector('.msg:has-text("pics") .msg-media img', { timeout: 8000 }).catch(() => {});
  const picMsg = boss.locator('.msg', { hasText: 'pics' });
  check(await picMsg.locator('img').count() === 1 && await picMsg.locator('video').count() === 1, 'picture + video arrive live and decrypt');
  await boss.waitForTimeout(300);
  check(await picMsg.locator('img').evaluate(i => i.complete && i.naturalWidth > 0), 'decrypted picture displays');
  const chatFiles = JSON.parse(await picMsg.locator('[data-files]').getAttribute('data-files'));
  const storedFile = await (await boss.request.get(base + chatFiles[0])).body();
  check(storedFile.length > 0 && storedFile.subarray(1, 4).toString() !== 'PNG' && !storedFile.equals(fs.readFileSync(fixture('red.png'))), 'stored file is scrambled, not the real picture');
  check(await skull.locator('#chat-preview figure').count() === 0, 'preview clears after sending');
  await picMsg.locator('img').click();
  check(await boss.locator('.lightbox img').count() === 1, 'decrypted picture opens full screen'); await boss.keyboard.press('Escape');
  await skull.setInputFiles('.composer input[type=file]', [fixture('red.png'), fixture('red.png'), fixture('red.png'), fixture('red.png'), fixture('red.png')]);
  await skull.click('.composer .send');
  check((await skull.locator('.chat-error').textContent()).includes('up to 4'), 'more than 4 files blocked');
  await skull.click('#chat-preview .clear-files');
  fs.writeFileSync(path.join(dir, 'big.mp4'), Buffer.alloc(11 * 1024 * 1024, 1));
  await skull.setInputFiles('.composer input[type=file]', path.join(dir, 'big.mp4')); await skull.click('.composer .send');
  check((await skull.locator('.chat-error').textContent()).includes('10 MB'), 'files over 10 MB blocked in encrypted chats');
  await skull.click('#chat-preview .clear-files');
  // A photo over 10 MB is made smaller on the phone first, so it still goes through.
  const bigShot = await skull.evaluate(async () => {
    const c = document.createElement('canvas');
    c.width = 2400; c.height = 2400;
    const g = c.getContext('2d');
    const grad = g.createLinearGradient(0, 0, 2400, 2400);
    grad.addColorStop(0, '#203040'); grad.addColorStop(1, '#c0a080');
    g.fillStyle = grad; g.fillRect(0, 0, 2400, 2400);
    const px = g.getImageData(0, 0, 2400, 2400);
    for (let i = 0; i < px.data.length; i += 4) px.data[i] = (px.data[i] + Math.random() * 90) | 0;
    g.putImageData(px, 0, 0);
    const bytes = new Uint8Array(await (await new Promise((r) => c.toBlob(r, 'image/png'))).arrayBuffer());
    let out = '';
    for (let i = 0; i < bytes.length; i += 0x8000) out += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(out);
  });
  fs.writeFileSync(path.join(dir, 'shot.png'), Buffer.from(bigShot, 'base64'));
  const shotMb = fs.statSync(path.join(dir, 'shot.png')).size / 1048576;
  await skull.setInputFiles('.composer input[type=file]', path.join(dir, 'shot.png'));
  await skull.fill('.composer textarea', 'big shot'); await skull.click('.composer .send');
  await boss.waitForSelector('.msg:has-text("big shot") .msg-media img', { timeout: 15000 }).catch(() => {});
  await boss.waitForTimeout(300);
  const shotWidth = await boss.locator('.msg', { hasText: 'big shot' }).locator('img').evaluate((i) => i.naturalWidth).catch(() => 0);
  check(shotMb > 10 && shotWidth === 2048 && await skull.locator('.chat-error').isHidden(), `a ${shotMb.toFixed(1)} MB photo is shrunk to fit and sent (${shotWidth}px wide)`);

  // deleting
  const bossMsgId = await boss.locator('.msg', { hasText: 'yo <b>gang</b>' }).getAttribute('data-id');
  check((await skull.request.post(base + `/chats/1/messages/${bossMsgId}/delete`, { form: { _csrf: skullCsrf }, headers: { Accept: 'application/json' } })).status() === 403, "member can't delete someone else's message");
  check(await skull.locator('.msg', { hasText: 'yo <b>gang</b>' }).locator('.msg-delete').count() === 0 && await skull.locator('.msg', { hasText: 'pics' }).locator('.msg-delete').count() === 1, 'delete button only on own messages for members');
  check(await boss.locator('.msg', { hasText: 'pics' }).locator('.msg-delete').count() === 1, 'admin gets delete on everyone (also on live messages)');
  await boss.locator('.msg', { hasText: 'pics' }).hover();
  await boss.locator('.msg', { hasText: 'pics' }).locator('.msg-delete button').click();
  await skull.waitForTimeout(800);
  check(await skull.locator('.msg', { hasText: 'pics' }).count() === 0 && await boss.locator('.msg', { hasText: 'pics' }).count() === 0, 'deleted message disappears live for everyone');
  check((await boss.request.get(base + chatFiles[0])).status() === 404, 'deleting a message removes its files');
  check((await skull.request.post(base + '/chats/1/messages', { headers: { Accept: 'application/json' }, multipart: { _csrf: 'nope', body: 'forged' } })).status() === 403, 'chat message without valid CSRF blocked');

  // unread counts
  await lt.goto(base + '/');
  const ltBadge = (await lt.locator('.nav-chats .badge').textContent().catch(() => '')).trim();
  check(Number(ltBadge) >= 3, 'unread badge in the top bar (' + ltBadge + ')');
  await lt.goto(base + '/chats');
  check(await lt.locator('.chat-row', { hasText: 'Public' }).locator('.badge').count() === 1, 'unread count on the chat list');
  check((await lt.locator('.chat-row', { hasText: 'Public' }).locator('.chat-row-last').textContent()).includes('Encrypted message'), 'chat list preview does not show message text');
  await lt.goto(base + '/chats/1');
  check(await lt.locator('.nav-chats .badge').count() === 0, 'opening the chat clears unread');
  await unlock(lt, PASS); await ready(lt);
  await boss.fill('.composer textarea', 'while you are here'); await boss.press('.composer textarea', 'Enter');
  await lt.waitForSelector('.msg:has-text("while you are here")', { timeout: 5000 }).catch(() => {});
  await lt.waitForTimeout(1200);
  await lt.goto(base + '/');
  check(await lt.locator('.nav-chats .badge').count() === 0, 'messages seen live are marked read');

  // Admins chat, with an old unencrypted message wiped when locking
  await db.query("INSERT INTO chat_messages (chat_id, user_id, body) VALUES (2, $1, 'admins plain old')", [bossUser.id]);
  await boss.goto(base + '/chats/2'); await lockChat(boss, 'leads only phrase', true);
  check(await boss.locator('.msg', { hasText: 'admins plain old' }).count() === 0 && (await db.query("SELECT 1 FROM chat_messages WHERE body = 'admins plain old'")).rows.length === 0, 'locking can delete older unencrypted messages');
  await lt.goto(base + '/chats/2'); await unlock(lt, 'leads only phrase'); await ready(lt);
  await boss.fill('.composer textarea', 'admins only talk'); await boss.press('.composer textarea', 'Enter');
  await lt.waitForSelector('.msg:has-text("admins only talk")', { timeout: 5000 }).catch(() => {});
  check(await lt.locator('.msg', { hasText: 'admins only talk' }).count() === 1, 'Admins chat has its own passphrase and works');

  // older messages
  await db.query(`INSERT INTO chat_messages (chat_id, user_id, body, created_at) SELECT 1, $1, 'filler ' || g, NOW() - interval '2 days' + g * interval '1 second' FROM generate_series(1, 60) g`, [bossUser.id]);
  await boss.goto(base + '/chats/1'); await ready(boss);
  const firstCount = await boss.locator('.msgs [data-id]').count();
  check(firstCount === 50 && await boss.locator('.load-older').count() === 1, 'chat shows the newest 50 with "Load older"');
  await boss.locator('.msgs-scroll').evaluate(e => { e.scrollTop = -e.scrollHeight; });
  await boss.click('.load-older'); await boss.waitForTimeout(600);
  const afterOlder = await boss.locator('.msgs [data-id]').count();
  check(afterOlder > 50 && await boss.locator('.load-older').count() === 0, 'loading older messages adds them in place (' + afterOlder + ')');
  check(await boss.locator('.msgs-scroll').evaluate(e => Math.abs(e.scrollTop) > 0), 'still at the same spot after loading older');
  check(await boss.locator('.msg', { hasText: 'yo <b>gang</b>' }).count() === 1, 'remembered passphrase: chat opens without asking again');

  // group chats
  await boss.click('nav a[href="/admin"]'); await boss.click('text=Generate code');
  const code3 = (await boss.textContent('#new-code')).trim();
  const ghost = await newPage();
  await signup(ghost, 'Ghost', 'password123', code3);
  await skull.goto(base + '/chats/new');
  await skull.fill('[name=name]', 'Night crew');
  await skull.click('button:has-text("Create group")');
  check((await alertText(skull)).includes('Pick at least one'), 'group needs at least one other person');
  await skull.fill('[name=name]', 'Night crew');
  await skull.check('.pick-item:has-text("Boss") input'); await skull.check('.pick-item:has-text("Ghost") input');
  await skull.click('button:has-text("Create group")');
  await skull.waitForURL(/\/chats\/\d+$/);
  const groupUrl = skull.url(); const groupId = groupUrl.split('/').pop();
  check(await skull.locator('.lock-setup:not([hidden])').count() === 1, 'group owner is asked to lock the new group');
  await lockChat(skull, 'night crew only');
  check(await skull.locator('.msg-note').first().textContent().then(t => t.includes('started the group with Boss and Ghost')), 'group created with a note');
  check((await lt.goto(groupUrl)).status() === 404, 'people outside a group cannot open it (even admins)');
  await lt.goto(base + '/chats');
  check(await lt.locator('.chat-row-name:text("Night crew")').count() === 0, 'group not listed for outsiders');
  await ghost.goto(base + '/chats');
  check(await ghost.locator('.chat-row', { hasText: 'Night crew' }).locator('.badge').count() === 1, 'new group shows as unread for its people');
  await ghost.goto(groupUrl); await unlock(ghost, 'night crew only'); await ready(ghost);
  await boss.goto(groupUrl); await unlock(boss, 'night crew only'); await ready(boss);
  await ghost.fill('.composer textarea', 'ghost here'); await ghost.press('.composer textarea', 'Enter');
  await skull.waitForSelector('.msg:has-text("ghost here")', { timeout: 5000 }).catch(() => {});
  check(await skull.locator('.msg', { hasText: 'ghost here' }).count() === 1, 'group messages arrive live');
  const ghostCsrf = await csrfOf(ghost);
  check((await ghost.request.post(base + `/chats/${groupId}/rename`, { form: { _csrf: ghostCsrf, name: 'Mine now' } })).status() === 403, 'only the owner or an admin can rename');
  check((await ghost.request.post(base + `/chats/${groupId}/members/1/remove`, { form: { _csrf: ghostCsrf } })).status() === 403, 'members cannot remove people');
  check((await ghost.request.post(base + `/chats/${groupId}/key`, { form: { _csrf: ghostCsrf, salt: 'A'.repeat(22) + '==', check: '{"iv":"AAAAAAAAAAAAAAAA","ct":"AAAA"}', iterations: '600000' }, headers: { Accept: 'application/json' } })).status() === 403, 'members cannot change the group passphrase');
  check(await ghost.locator('.people-list button:has-text("Remove")').count() === 0 && await skull.locator('.people-list button:has-text("Remove")').count() === 2, 'remove buttons only for the owner');
  await ghost.click('.chat-people summary');
  await ghost.check('.people-add .pick-item:has-text("Lieutenant") input'); await ghost.click('.people-add button');
  await ghost.waitForSelector('.msg-note:has-text("added Lieutenant")', { timeout: 5000 }).catch(() => {});
  check(await ghost.locator('.msg-note', { hasText: 'added Lieutenant' }).count() === 1, 'members can add people (note shows)');
  await lt.goto(groupUrl);
  check(lt.url() === groupUrl && await lt.locator('.chat-title h1').textContent() === 'Night crew', 'added person can open the group');
  await skull.waitForSelector('.people-list li:has-text("Lieutenant")', { state: 'attached', timeout: 5000 }).catch(() => {});
  check(await skull.locator('.people-list li', { hasText: 'Lieutenant' }).count() === 1, 'people list updates live when someone is added');
  await skull.click('.chat-people summary');
  await skull.locator('.people-list li', { hasText: 'Lieutenant' }).locator('button:has-text("Remove")').click();
  await lt.waitForSelector('.chat-error:not([hidden])', { timeout: 5000 }).catch(() => {});
  check((await lt.locator('.chat-error').textContent()).includes('no longer in this group'), 'removed person is told right away');
  await lt.waitForURL(base + '/chats', { timeout: 5000 }).catch(() => {});
  check(lt.url() === base + '/chats', '...and sent back to their chats');
  check((await lt.goto(groupUrl)).status() === 404, 'removed person cannot open the group');
  await skull.goto(groupUrl); await ready(skull); await skull.click('.chat-people summary');
  await skull.fill('#chat-name', 'Night shift'); await skull.click('button:has-text("Rename")');
  check(await skull.locator('.chat-title h1').textContent() === 'Night shift' && await skull.locator('.msg-note', { hasText: 'renamed the group to "Night shift"' }).count() === 1, 'owner renames the group');

  // changing the passphrase
  await skull.click('.chat-people summary'); await skull.click('.lock-change');
  await skull.fill('.lock-setup input[name=pass]', 'new night phrase'); await skull.fill('.lock-setup input[name=pass2]', 'new night phrase'); await skull.click('.lock-setup .lock-submit');
  await ready(skull);
  await ghost.waitForSelector('.lock-unlock:not([hidden])', { timeout: 5000 }).catch(() => {});
  check(await ghost.locator('.lock-unlock:not([hidden])').count() === 1, 'everyone is asked for the new passphrase right away');
  await unlock(ghost, 'new night phrase'); await ready(ghost);
  check(await ghost.locator('.msg', { hasText: 'ghost here' }).count() === 1, 'older messages stay readable after a change');
  await skull.fill('.composer textarea', 'after the change'); await skull.press('.composer textarea', 'Enter');
  await ghost.waitForSelector('.msg:has-text("after the change")', { timeout: 5000 }).catch(() => {});
  check(await ghost.locator('.msg', { hasText: 'after the change' }).count() === 1, 'new messages use the new passphrase');
  // forgetting on this device, then only knowing the new passphrase
  await ghost.click('.chat-people summary'); await ghost.click('.lock-forget');
  await ghost.waitForLoadState('load');
  await unlock(ghost, 'new night phrase'); await ready(ghost);
  check(await ghost.locator('.msg', { hasText: 'after the change' }).count() === 1 && await ghost.locator('.msg-body', { hasText: 'Encrypted with an earlier passphrase' }).count() >= 1, 'forgetting the device keys hides messages until unlocked again');
  check(await ghost.locator('.old-keys:not([hidden])').count() === 1, 'offer to unlock messages from the earlier passphrase');
  await ghost.click('.old-keys-unlock'); await unlock(ghost, 'night crew only'); await ready(ghost);
  check(await ghost.locator('.msg', { hasText: 'ghost here' }).count() === 1 && await ghost.locator('.old-keys:not([hidden])').count() === 0, 'earlier passphrase unlocks the older messages');

  // no-JavaScript visitors are told why
  const nojsCtx = await browser.newContext({ javaScriptEnabled: false }); const nojs = await nojsCtx.newPage();
  await nojs.goto(base + '/login'); await nojs.fill('[name=username]', 'Ghost'); await nojs.fill('[name=password]', 'password123'); await nojs.click('form button.btn-block');
  await nojs.goto(groupUrl);
  check(await nojs.locator('.chat-noscript').isVisible() && !(await nojs.locator('.composer').isVisible()) && await nojs.locator('text=ghost here').count() === 0, 'without JavaScript nothing is readable and it says why');
  await nojsCtx.close();
  // leaving and handing over
  await skull.click('.chat-people summary'); await skull.click('button:has-text("Leave group")');
  await skull.waitForURL(base + '/chats', { timeout: 5000 }).catch(() => {});
  check(skull.url() === base + '/chats' && (await alertText(skull)).includes('You left Night shift'), 'owner leaves the group');
  const { rows: [g] } = await db.query('SELECT owner_id FROM chats WHERE id = $1', [groupId]);
  check(g.owner_id === bossUser.id, 'group passes to the next person who joined');
  // rate limit (scrambled-looking bodies so they pass the encryption check)
  const { rows: [gk] } = await db.query('SELECT key_version FROM chats WHERE id = $1', [groupId]);
  const gc = await csrfOf(ghost); let limited = false;
  for (let i = 0; i < 14; i++) {
    const r = await ghost.request.post(base + `/chats/${groupId}/messages`, { headers: { Accept: 'application/json' }, multipart: { _csrf: gc, key_version: String(gk.key_version), body: '{"iv":"AAAAAAAAAAAAAAAA","ct":"QUFBQQ=="}' } });
    if (r.status() === 429) { limited = true; break; }
  }
  check(limited, 'sending too fast gets slowed down');
  // logging out forgets passphrases
  await ghost.click('nav button:has-text("Log out")'); await ghost.waitForURL(base + '/signup');
  await ghost.goto(base + '/login'); await ghost.fill('[name=username]', 'Ghost'); await ghost.fill('[name=password]', 'password123'); await ghost.click('form button.btn-block');
  await ghost.goto(groupUrl);
  await ghost.waitForSelector('.lock-unlock:not([hidden])', { timeout: 5000 }).catch(() => {});
  check(await ghost.locator('.lock-unlock:not([hidden])').count() === 1, 'logging out forgets passphrases on that device');
  // delete group
  await boss.goto(groupUrl); await boss.click('.chat-people summary'); await boss.click('button:has-text("Delete group")');
  await ghost.waitForURL(base + '/chats', { timeout: 6000 }).catch(() => {});
  check(ghost.url() === base + '/chats' && await ghost.locator('.chat-row-name:text("Night shift")').count() === 0, 'deleted group closes for everyone');
  // a chat picture to check member removal cleanup later
  await skull.goto(base + '/chats/1'); await ready(skull);
  await skull.setInputFiles('.composer input[type=file]', fixture('red.png')); await skull.click('.composer .send');
  await skull.waitForSelector('.msg-media img', { timeout: 8000 }).catch(() => {});
  const skullChatFile = JSON.parse(await skull.locator('[data-files]').last().getAttribute('data-files'))[0];
  // demoted admin loses the Admins chat right away
  await lt.goto(base + '/chats/2'); await ready(lt);
  await boss.goto(base + '/admin');
  await boss.locator('.member[data-member="Lieutenant"]').locator('text=Remove admin').click();
  await lt.waitForSelector('.chat-error:not([hidden])', { timeout: 5000 }).catch(() => {});
  check((await lt.locator('.chat-error').textContent()).includes('no longer an admin'), 'demoted admin is removed from the Admins chat live');

  // profile pictures that went missing fall back to the letter
  await db.query("UPDATE users SET avatar_url = '/uploads/gone.png' WHERE username = 'Ghost'");
  await boss.goto(base + '/u/Ghost'); await boss.waitForTimeout(300);
  check(await boss.locator('.profile-head img.avatar').count() === 0 && (await boss.locator('.profile-head span.avatar').textContent()).trim() === 'G', 'missing profile picture shows the letter instead of an empty circle');
  await db.query("UPDATE users SET avatar_url = NULL WHERE username = 'Ghost'");
  await ghost.goto(base + '/account'); await ghost.setInputFiles('[name=avatar]', fixture('red.png'));
  check(await ghost.locator('.avatar-current img').count() === 1, 'picked profile picture previews before saving');

  // ---------- Login / logout ----------
  await skull.click('nav button:has-text("Log out")'); await skull.waitForURL(base + '/signup');
  check(skull.url() === base + '/signup', 'logout lands on sign up page');
  await skull.goto(base + '/');
  check(skull.url() === base + '/signup' && await skull.locator('[name=invite]').count() === 1, 'logged out user sent to sign up (asks for invite code)');
  await skull.goto(base + '/admin');
  check(skull.url().startsWith(base + '/signup'), 'logged out user sent to sign up from admin page');
  await skull.goto(base + '/signup'); await skull.click('.alt a:has-text("Log in")');
  await skull.fill('[name=username]', 'skull'); await skull.fill('[name=password]', 'wrongpass'); await skull.click('form button.btn-block');
  check((await alertText(skull)).includes('Wrong'), 'wrong password rejected');
  await skull.fill('[name=username]', 'skull'); await skull.fill('[name=password]', 'password123'); await skull.click('form button.btn-block');
  check(skull.url() === base + '/', 'login works (case-insensitive username)');
  // deep link while logged out: sign up first, its Log in link remembers the post
  await skull.click('nav button:has-text("Log out")'); await skull.waitForURL(base + '/signup');
  await skull.goto(postUrl);
  const postPath = new URL(postUrl).pathname;
  check(skull.url() === base + '/signup?next=' + encodeURIComponent(postPath) && await skull.locator('input[name=next]').inputValue() === postPath, 'post link while logged out shows sign up and remembers the post');
  await skull.click('.alt a:has-text("Log in")');
  await skull.fill('[name=username]', 'Skull'); await skull.fill('[name=password]', 'password123'); await skull.click('form button.btn-block');
  check(skull.url() === postUrl, 'logging in from there returns to the post');

  // ---------- Deleting ----------
  await skull.goto(postUrl);
  const imgSrc = await skull.locator('.media-full img').getAttribute('src');
  await skull.click('.post-actions button:has-text("Delete")');
  check((await skull.request.get(base + imgSrc)).status() === 404, 'deleting post removes its uploaded files');
  // give Skull an avatar again, then remove the member: avatar file should go too
  await skull.goto(base + '/account'); await skull.setInputFiles('[name=avatar]', fixture('red.png')); await skull.click('text=Save profile');
  const av2 = await skull.locator('.nav-user img.avatar').getAttribute('src');
  await boss.goto(base + '/admin');
  await boss.locator('.member[data-member="Skull"]').locator('button:has-text("Remove")').last().click();
  await skull.goto(base + '/');
  check(skull.url() === base + '/signup', 'removed member is logged out');
  check((await boss.request.get(base + av2)).status() === 404, 'removing a member deletes their avatar file');
  check((await boss.request.get(base + skullChatFile)).status() === 404, 'removing a member deletes their chat files');

  await boss.goto(base + '/admin');
  await boss.locator('.member[data-member="Boss"]').locator('text=Remove admin').click();
  check((await alertText(boss)).includes('only admin'), 'last admin cannot demote self');

  check(errors.length === 0, 'no browser errors' + (errors.length ? ': ' + errors.join(' | ') : ''));
};
