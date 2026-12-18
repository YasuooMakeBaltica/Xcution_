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

  check(errors.length === 0, `no browser errors${errors.length ? `: ${errors.join(' | ')}` : ''}`);
};
