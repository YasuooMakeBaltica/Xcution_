// Post upgrades: editing posts and comments, @mentions (links, highlight,
// suggestions while typing) and search. Runs on an empty database (see run.js).
const { SETUP_CODE, browserTools } = require('./harness');

module.exports = async function postTests({ base, browser, check, fixture }) {
  const { errors, newPage, alertText, csrfOf, signup } = browserTools(browser, base);

  const boss = await newPage();
  await signup(boss, 'Boss', 'password123', SETUP_CODE);
  const invite = async () => {
    await boss.goto(`${base}/admin`);
    await boss.click('text=Generate code');
    return (await boss.textContent('#new-code')).trim();
  };
  const rook = await newPage();
  await signup(rook, 'Rook', 'password123', await invite());
  const pawn = await newPage();
  await signup(pawn, 'Pawn.Star', 'password123', await invite());

  const makePost = async (p, title, body, files = []) => {
    await p.goto(`${base}/posts/new`);
    await p.fill('[name=title]', title);
    await p.fill('[name=body]', body);
    if (files.length) await p.setInputFiles('[name=media]', files);
    await p.click('form button.btn-block');
    await p.waitForURL(/\/posts\/\d+$/);
    return p.url();
  };

  // ---------- Editing posts ----------
  const postUrl = await makePost(rook, 'Frist drop', 'Typo in the titel');
  const postId = postUrl.split('/').pop();
  check(await rook.locator('.post-actions a:has-text("Edit")').count() === 1, 'author sees Edit on their post');
  check(await rook.locator('.post-full .edited').count() === 0, 'new post is not marked edited');
  await rook.click('.post-actions a:has-text("Edit")');
  check(await rook.inputValue('[name=title]') === 'Frist drop' && await rook.inputValue('[name=body]') === 'Typo in the titel', 'edit page starts with the current text');
  await rook.fill('[name=title]', '');
  await rook.fill('[name=body]', 'x');
  await rook.evaluate(() => document.querySelector('[name=title]').removeAttribute('required'));
  await rook.click('button:has-text("Save changes")');
  check((await alertText(rook)).includes('Title is required'), 'title cannot be emptied');
  await rook.fill('[name=title]', 'First drop');
  await rook.fill('[name=body]', 'Fixed the typo <b>for real</b>');
  await rook.click('button:has-text("Save changes")');
  await rook.waitForURL(postUrl);
  check((await alertText(rook)).includes('Post updated') && (await rook.textContent('h1.post-title')) === 'First drop', 'author edits the post');
  check((await rook.textContent('.post-full .body')).includes('<b>for real</b>'), 'edited text is still shown as text');
  check(await rook.locator('.post-full .edited').count() === 1, 'edited post says "edited"');
  await rook.goto(`${base}/`);
  check(await rook.locator(`#post-${postId} .edited`).count() === 1, '"edited" shows in the feed too');

  await boss.goto(postUrl);
  check(await boss.locator('.post-actions a:has-text("Edit")').count() === 0 && await boss.locator('.post-actions button:has-text("Delete")').count() === 1,
    "admins can delete others' posts but not edit them");
  const bossCsrf = await csrfOf(boss);
  const forced = await boss.request.post(`${base}/posts/${postId}/edit`, { form: { _csrf: bossCsrf, title: 'Hacked', body: 'x' } });
  check(forced.status() === 403, "nobody can edit someone else's post");
  check((await boss.request.get(`${base}/posts/${postId}/edit`)).status() === 403, "nobody can open the edit page of someone else's post");
  const noToken = await rook.request.post(`${base}/posts/${postId}/edit`, { form: { title: 'x', body: 'y' } });
  check(noToken.status() === 403, 'editing needs the form token');

  const picUrl = await makePost(rook, 'Just a pic', '', [fixture('red.png')]);
  await rook.goto(`${picUrl}/edit`);
  await rook.fill('[name=title]', 'Just a pic (red)');
  await rook.click('button:has-text("Save changes")');
  check(await rook.locator('.media-full img').count() === 1 && (await rook.textContent('h1.post-title')) === 'Just a pic (red)', 'editing keeps the pictures');
  const textOnly = await makePost(rook, 'Words only', 'something');
  await rook.goto(`${textOnly}/edit`);
  await rook.fill('[name=body]', '');
  await rook.click('button:has-text("Save changes")');
  check((await alertText(rook)).includes('Add some text'), "a post can't end up empty");

  // ---------- Editing comments ----------
  await boss.goto(postUrl);
  await boss.fill('.comment-form textarea', 'nice one');
  await boss.click('.comment-form button');
  await boss.waitForURL('**#comments');
  const comment = boss.locator('.comment').first();
  check(await comment.locator('.comment-edit summary').count() === 1, 'author sees Edit on their comment');
  await comment.locator('.comment-edit summary').click();
  await comment.locator('.comment-edit textarea').fill('nice one, really');
  await comment.locator('.comment-edit button').click();
  await boss.waitForLoadState();
  check((await boss.locator('.comment .body').first().textContent()) === 'nice one, really' && await boss.locator('.comment .edited').count() === 1,
    'comment edited and marked "edited"');
  await rook.goto(postUrl);
  check(await rook.locator('.comment .comment-edit').count() === 0, "others don't see Edit on a comment");
  const commentId = (await rook.getAttribute('.comment', 'id')).split('-')[1];
  const rookCsrf = await csrfOf(rook);
  check((await rook.request.post(`${base}/comments/${commentId}/edit`, { form: { _csrf: rookCsrf, body: 'mine now' } })).status() === 403,
    "nobody can edit someone else's comment");

  // ---------- @mentions ----------
  const mentionUrl = await makePost(boss, 'Shout-outs',
    'big up @rook and @Pawn.Star. Also @nobody, mail a@b.com, see https://example.com/@rook');
  const body = boss.locator('.post-full .body');
  check(await body.locator('a.mention[href="/u/Rook"]').textContent() === '@Rook', '@name links to the profile, with the right capitals');
  check(await body.locator('a.mention[href="/u/Pawn.Star"]').count() === 1, 'names with a dot work, even at the end of a sentence');
  check(await body.locator('a.mention').count() === 2, 'unknown names and email addresses are left alone');
  check(await body.locator('a[href="https://example.com/@rook"]').count() === 1, 'links that contain @ stay one link');
  check(await body.locator('a.mention-me').count() === 0, 'nobody is highlighted for the writer');
  await rook.goto(mentionUrl);
  check(await rook.locator('.post-full .body a.mention-me[href="/u/Rook"]').count() === 1, 'the person mentioned sees their name highlighted');
  // (Not ending on the name: typing "@Boss" opens the suggestions, which could catch the click.)
  await rook.fill('.comment-form textarea', 'thanks @Boss for this');
  await rook.click('.comment-form button');
  await rook.waitForURL('**#comments');
  check(await rook.locator('.comment .body a.mention[href="/u/Boss"]').count() === 1, 'mentions work in comments');

  // Suggestions while typing
  await rook.goto(mentionUrl);
  const box = rook.locator('.comment-form textarea');
  await box.click();
  await box.pressSequentially('yo @pa');
  await rook.waitForSelector('.comment-form .mention-list:not([hidden])', { timeout: 3000 }).catch(() => {});
  check(await rook.locator('.comment-form .mention-list li').allTextContents().then((t) => t.join(',')) === '@Pawn.Star', 'typing @pa suggests Pawn.Star');
  await box.press('Enter');
  check(await box.inputValue() === 'yo @Pawn.Star ', 'Enter puts the full name in');
  check(await rook.locator('.comment-form .mention-list').isHidden(), 'suggestions close after picking');
  await box.pressSequentially('and @');
  await rook.waitForSelector('.comment-form .mention-list:not([hidden])', { timeout: 3000 }).catch(() => {});
  check(await rook.locator('.comment-form .mention-list li').count() === 3, 'just @ lists everyone');
  await box.press('ArrowDown');
  await box.press('Escape');
  check(await rook.locator('.comment-form .mention-list').isHidden() && await box.inputValue() === 'yo @Pawn.Star and @', 'Escape closes the list without changing the text');
  await rook.goto(`${base}/posts/new`);
  await rook.locator('[name=body]').pressSequentially('@bo');
  await rook.waitForSelector('.mention-list:not([hidden])', { timeout: 3000 }).catch(() => {});
  await rook.locator('.mention-list button').first().click();
  check(await rook.inputValue('[name=body]') === '@Boss ', 'clicking a suggestion works in new posts');
  const membersJson = await rook.request.get(`${base}/members.json`);
  check(membersJson.ok() && (await membersJson.json()).length === 3, 'member list for suggestions');
  const outsider = await newPage();
  await outsider.goto(`${base}/members.json`);
  check(outsider.url().includes('/signup'), "logged-out visitors can't get the member list");

  // ---------- Search ----------
  await rook.goto(`${base}/`);
  await rook.fill('.search-mini input', 'drop');
  await rook.press('.search-mini input', 'Enter');
  await rook.waitForURL(/\/search\?q=drop/);
  check(await rook.locator('.post-result').count() === 1 && (await rook.locator('.post-result mark').first().textContent()) === 'drop',
    'feed search box finds posts and marks the match');
  await rook.goto(`${base}/search?q=ROOK`);
  check(await rook.locator('.member-results li').count() === 1 && (await rook.locator('.member-results mark').textContent()) === 'Rook', 'search finds members (any capitals)');
  check(await rook.locator('.post-result').count() === 1, 'search finds words inside post text');
  await rook.goto(`${base}/search?q=${encodeURIComponent('%')}`);
  check(await rook.locator('.post-result').count() === 0 && await rook.locator('.member-results li').count() === 0, '% is searched as a plain character, not "anything"');
  await rook.goto(`${base}/search?q=${encodeURIComponent('<img src=x onerror=alert(1)>')}`);
  check(await rook.locator('img[src=x]').count() === 0 && (await rook.inputValue('#search-q')).includes('<img'), 'search text is shown safely');
  await rook.goto(`${base}/search?q=x`);
  check((await rook.textContent('main')).includes('at least 2 characters'), 'one letter asks for more');
  await rook.goto(`${base}/search?q=zzzz`);
  check((await rook.textContent('main')).includes('Nothing found'), 'no results says so');
  check(await rook.locator('nav a[href="/search"]').count() === 1, 'Search is in the menu');
  await outsider.goto(`${base}/search?q=drop`);
  check(outsider.url().includes('/signup'), 'search needs a login');

  // ---------- Big photos are made smaller before they're sent ----------
  // Made in the browser: a 3000x2000 photo carrying a fake location tag, and a big 2400x2400 PNG.
  const made = await rook.evaluate(async () => {
    const draw = (w, h) => {
      const c = document.createElement('canvas');
      c.width = w; c.height = h;
      const g = c.getContext('2d');
      const grad = g.createLinearGradient(0, 0, w, h);
      grad.addColorStop(0, '#203040'); grad.addColorStop(1, '#c0a080');
      g.fillStyle = grad; g.fillRect(0, 0, w, h);
      const px = g.getImageData(0, 0, w, h);
      for (let i = 0; i < px.data.length; i += 4) px.data[i] = (px.data[i] + Math.random() * 90) | 0; // noise, so it doesn't compress away
      g.putImageData(px, 0, 0);
      return c;
    };
    const blobOf = (c, type, q) => new Promise((r) => c.toBlob(r, type, q));
    const b64 = async (blob) => {
      const bytes = new Uint8Array(await blob.arrayBuffer());
      let s = '';
      for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
      return btoa(s);
    };
    const jpg = new Uint8Array(await (await blobOf(draw(3000, 2000), 'image/jpeg', 0.95)).arrayBuffer());
    // An EXIF block (where phones keep GPS) right after the JPEG start marker.
    const tag = new TextEncoder().encode('Exif\0\0MM\0*\0\0\0\x08\0\0\0\0\0\0GPS-SECRET-PLACE');
    const app1 = new Uint8Array(4 + tag.length);
    app1.set([0xff, 0xe1, (tag.length + 2) >> 8, (tag.length + 2) & 255]);
    app1.set(tag, 4);
    const withExif = new Blob([jpg.subarray(0, 2), app1, jpg.subarray(2)], { type: 'image/jpeg' });
    return { jpg: await b64(withExif), png: await b64(await blobOf(draw(2400, 2400), 'image/png')) };
  });
  const fsx = require('fs');
  const pathx = require('path');
  const osx = require('os');
  const tmp = fsx.mkdtempSync(pathx.join(osx.tmpdir(), 'xc-photos-'));
  const bigJpg = pathx.join(tmp, 'holiday.jpg');
  const bigPng = pathx.join(tmp, 'screen.png');
  fsx.writeFileSync(bigJpg, Buffer.from(made.jpg, 'base64'));
  fsx.writeFileSync(bigPng, Buffer.from(made.png, 'base64'));
  const jpgSize = fsx.statSync(bigJpg).size;
  const pngSize = fsx.statSync(bigPng).size;
  check(Buffer.from(made.jpg, 'base64').includes('GPS-SECRET-PLACE') && pngSize > 1.5 * 1024 * 1024, `test photos made (${(jpgSize / 1048576).toFixed(1)} MB JPG with a location tag, ${(pngSize / 1048576).toFixed(1)} MB PNG)`);

  await rook.goto(`${base}/posts/new`);
  await rook.fill('[name=title]', 'Holiday pics');
  await rook.setInputFiles('[name=media]', [bigJpg, bigPng, fixture('red.png')]);
  await rook.waitForFunction(() => [...document.querySelectorAll('#preview figcaption')].some((c) => c.textContent.includes('holiday.jpg')), null, { timeout: 8000 });
  await rook.click('form button.btn-block'); // straight away: the form waits for the photos
  await rook.waitForURL(/\/posts\/\d+$/);
  const stored = await rook.evaluate(async () => Promise.all([...document.querySelectorAll('.media-full img')].map(async (img) => {
    const blob = await (await fetch(img.src)).blob();
    const bmp = await createImageBitmap(blob);
    return { src: img.getAttribute('src'), type: blob.type, w: bmp.width, h: bmp.height, size: blob.size };
  })));
  check(stored.length === 3, `all three pictures posted (${stored.length})`);
  const [sJpg, sPng, sRed] = stored;
  check(sJpg && sJpg.type === 'image/jpeg' && sJpg.w === 2048 && sJpg.h === 1365 && sJpg.size < jpgSize, `big photo shrunk to 2048px before upload (${sJpg && `${sJpg.w}x${sJpg.h}, ${(sJpg.size / 1048576).toFixed(2)} MB`})`);
  const jpgBytes = sJpg ? Buffer.from(await (await rook.request.get(base + sJpg.src)).body()) : Buffer.alloc(0);
  check(jpgBytes.length > 0 && !jpgBytes.includes('GPS-SECRET-PLACE') && !jpgBytes.includes('Exif'), 'hidden location data is gone from the uploaded photo');
  check(sPng && sPng.type === 'image/webp' && sPng.w === 2048 && sPng.size < pngSize, `big PNG saved smaller as WEBP (${sPng && `${sPng.w}x${sPng.h}, ${(sPng.size / 1048576).toFixed(2)} MB`})`);
  const redBytes = sRed ? Buffer.from(await (await rook.request.get(base + sRed.src)).body()) : Buffer.alloc(0);
  check(sRed && sRed.type === 'image/png' && redBytes.equals(fsx.readFileSync(fixture('red.png'))), 'small PNG sent exactly as it was');

  // Profile pictures are made smaller still (1024px).
  await rook.goto(`${base}/account`);
  await rook.setInputFiles('[name=avatar]', bigJpg);
  await rook.click('text=Save profile');
  await rook.waitForLoadState();
  const av = await rook.evaluate(async () => {
    const img = document.querySelector('.nav-user img.avatar');
    if (!img) return null;
    const bmp = await createImageBitmap(await (await fetch(img.src)).blob());
    return [bmp.width, bmp.height];
  });
  check(av && av[0] === 1024 && av[1] === 683, `profile picture shrunk to 1024px (${av})`);
  fsx.rmSync(tmp, { recursive: true, force: true });

  check(errors.length === 0, `no browser errors${errors.length ? `: ${errors.join(' | ')}` : ''}`);
};
