const express = require('express');
const { query, withTransaction } = require('../db');
const config = require('../config');
const storage = require('../storage');
const { flash, requireLogin, requireAdmin, csrfValid, rateLimit } = require('../middleware');
const { uploader, cleanupTemp } = require('../uploads');
const { REACTIONS, safeNext, highlight, snippet, mediaUrl } = require('../helpers');

const router = express.Router();
const PAGE_SIZE = 10;

const uploadMedia = uploader({ field: 'media', maxFiles: config.maxFilesPerPost });
// Generous limits that only stop floods (or a script gone wrong).
const postLimit = rateLimit({ max: 10, windowMs: 10 * 60 * 1000 });
const commentLimit = rateLimit({ max: 30, windowMs: 5 * 60 * 1000 });

const POST_SELECT = `
  SELECT p.*, u.username, u.rank AS author_rank, u.avatar_url AS author_avatar, u.is_admin AS author_admin,
    (SELECT COUNT(*)::int FROM comments c WHERE c.post_id = p.id) AS comment_count
  FROM posts p JOIN users u ON u.id = p.user_id`;

// Adds media and reaction counts (plus which ones the viewer used) to each post.
async function loadPostsWithExtras(posts, viewerId) {
  if (!posts.length) return posts;
  const ids = posts.map((p) => p.id);
  const [{ rows: media }, { rows: reactions }] = await Promise.all([
    query('SELECT * FROM media WHERE post_id = ANY($1) ORDER BY position', [ids]),
    query(`SELECT post_id, emoji, COUNT(*)::int AS count, BOOL_OR(user_id = $2) AS mine
           FROM reactions WHERE post_id = ANY($1) GROUP BY post_id, emoji`, [ids, viewerId]),
  ]);
  for (const p of posts) {
    p.media = media.filter((m) => m.post_id === p.id);
    p.reactions = REACTIONS.map((emoji) => {
      const r = reactions.find((x) => x.post_id === p.id && x.emoji === emoji);
      return { emoji, count: r ? r.count : 0, mine: r ? r.mine : false };
    });
  }
  return posts;
}

function notFound(res) {
  return res.status(404).render('error', { title: 'Not found', message: 'That post is gone or never existed.' });
}

// Feed: pinned posts first, then newest.
router.get('/', requireLogin, async (req, res) => {
  const page = Math.max(1, parseInt(req.query.page, 10) || 1);
  const { rows } = await query(
    `${POST_SELECT} ORDER BY p.pinned_at DESC NULLS LAST, p.created_at DESC, p.id DESC LIMIT $1 OFFSET $2`,
    [PAGE_SIZE + 1, (page - 1) * PAGE_SIZE]);
  const hasMore = rows.length > PAGE_SIZE;
  const posts = await loadPostsWithExtras(rows.slice(0, PAGE_SIZE), req.user.id);
  res.render('feed', { title: 'Feed', posts, page, hasMore });
});

router.get('/posts/new', requireLogin, (req, res) => {
  res.render('new-post', { title: 'New post', form: {} });
});

router.post('/posts', requireLogin, uploadMedia, async (req, res) => {
  const files = req.uploadedFiles;
  const title = String(req.body.title || '').trim();
  const body = String(req.body.body || '').trim();
  const fail = async (status, message) => {
    await cleanupTemp(files);
    res.status(status).render('new-post', { title: 'New post', form: { title, body }, error: message });
  };

  if (!csrfValid(req)) return fail(403, 'That form expired. Please try again.');
  if (req.uploadError) return fail(400, req.uploadError);
  if (!title || title.length > 150) return fail(400, 'Title is required (max 150 characters).');
  if (body.length > 20000) return fail(400, 'Post text is too long (max 20,000 characters).');
  if (!body && !files.length) return fail(400, 'Add some text or at least one image/video.');
  const bigImage = files.find((f) => storage.kindOf(f.mimetype) === 'image' && f.size > config.maxImageBytes);
  if (bigImage) return fail(400, `"${bigImage.originalname}" is over the 10 MB image limit.`);
  if (postLimit.hit(req.user.id)) return fail(429, "You've posted a lot in the last few minutes. Wait a bit and try again.");

  const saved = [];
  try {
    for (const file of files) saved.push(await storage.save(file));
  } catch (err) {
    console.error('Upload to storage failed:', err);
    await Promise.all(saved.map((s) => storage.remove(s.storageId)));
    return fail(502, 'Could not upload your files. Please try again.');
  } finally {
    await cleanupTemp(files);
  }

  const postId = await withTransaction(async (db) => {
    const { rows } = await db.query('INSERT INTO posts (user_id, title, body) VALUES ($1, $2, $3) RETURNING id',
      [req.user.id, title, body]);
    for (const [i, s] of saved.entries()) {
      await db.query('INSERT INTO media (post_id, kind, url, storage_id, position) VALUES ($1, $2, $3, $4, $5)',
        [rows[0].id, s.kind, s.url, s.storageId, i]);
    }
    return rows[0].id;
  });

  flash(req, 'success', 'Posted.');
  res.redirect(`/posts/${postId}`);
});

router.get('/posts/:id', requireLogin, async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (!id) return notFound(res);
  const { rows } = await query(`${POST_SELECT} WHERE p.id = $1`, [id]);
  if (!rows[0]) return notFound(res);
  const [post] = await loadPostsWithExtras(rows, req.user.id);
  const { rows: comments } = await query(
    `SELECT c.*, u.username, u.rank AS author_rank, u.avatar_url AS author_avatar, u.is_admin AS author_admin
     FROM comments c JOIN users u ON u.id = c.user_id
     WHERE c.post_id = $1 ORDER BY c.created_at, c.id`, [id]);
  res.render('post', { title: post.title, post, comments });
});

// Authors fix typos in their own posts (text only; pictures stay as they are).
async function ownPost(req, res) {
  const id = parseInt(req.params.id, 10);
  const { rows } = await query(`SELECT p.*, (SELECT COUNT(*)::int FROM media m WHERE m.post_id = p.id) AS media_count
    FROM posts p WHERE p.id = $1`, [id || 0]);
  if (!rows[0]) {
    notFound(res);
    return null;
  }
  if (rows[0].user_id !== req.user.id) {
    res.status(403).render('error', { title: 'Forbidden', message: 'Only the person who wrote a post can edit it.' });
    return null;
  }
  return rows[0];
}

router.get('/posts/:id/edit', requireLogin, async (req, res) => {
  const post = await ownPost(req, res);
  if (!post) return;
  res.render('edit-post', { title: 'Edit post', post, form: { title: post.title, body: post.body } });
});

router.post('/posts/:id/edit', requireLogin, async (req, res) => {
  const post = await ownPost(req, res);
  if (!post) return;
  const title = String(req.body.title || '').trim();
  const body = String(req.body.body || '').trim();
  const fail = (message) => res.status(400).render('edit-post', { title: 'Edit post', post, form: { title, body }, error: message });
  if (!title || title.length > 150) return fail('Title is required (max 150 characters).');
  if (body.length > 20000) return fail('Post text is too long (max 20,000 characters).');
  if (!body && !post.media_count) return fail('Add some text, or delete the post instead.');
  if (title !== post.title || body !== post.body) {
    await query('UPDATE posts SET title = $1, body = $2, edited_at = NOW() WHERE id = $3', [title, body, post.id]);
    flash(req, 'success', 'Post updated.');
  }
  res.redirect(`/posts/${post.id}`);
});

async function deleteMediaFiles(postIds) {
  const { rows } = await query('SELECT storage_id FROM media WHERE post_id = ANY($1)', [postIds]);
  await Promise.all(rows.map((m) => storage.remove(m.storage_id)));
}

router.post('/posts/:id/delete', requireLogin, async (req, res) => {
  const id = parseInt(req.params.id, 10);
  const { rows } = await query('SELECT user_id FROM posts WHERE id = $1', [id]);
  if (!rows[0]) return res.redirect('/');
  if (rows[0].user_id !== req.user.id && !req.user.is_admin) {
    return res.status(403).render('error', { title: 'Forbidden', message: "You can't delete someone else's post." });
  }
  await deleteMediaFiles([id]);
  await query('DELETE FROM posts WHERE id = $1', [id]);
  flash(req, 'success', 'Post deleted.');
  res.redirect('/');
});

// Admins pin announcements to the top of the feed.
router.post('/posts/:id/pin', requireAdmin, async (req, res) => {
  const id = parseInt(req.params.id, 10);
  const pin = req.body.pin === '1';
  await query('UPDATE posts SET pinned_at = $1 WHERE id = $2', [pin ? new Date() : null, id]);
  flash(req, 'success', pin ? 'Pinned to the top of the feed.' : 'Unpinned.');
  res.redirect(`/posts/${id}`);
});

// Toggle a reaction. Answers JSON for the in-page buttons, or redirects back without JS.
router.post('/posts/:id/react', requireLogin, async (req, res) => {
  const id = parseInt(req.params.id, 10);
  const emoji = String(req.body.emoji || '');
  const wantsJson = (req.get('accept') || '').includes('application/json');
  if (!REACTIONS.includes(emoji)) return res.status(400).json({ error: 'Unknown reaction' });
  const { rowCount: exists } = await query('SELECT 1 FROM posts WHERE id = $1', [id]);
  if (!exists) return wantsJson ? res.status(404).json({ error: 'Post not found' }) : res.redirect('/');

  const { rowCount: removed } = await query(
    'DELETE FROM reactions WHERE post_id = $1 AND user_id = $2 AND emoji = $3', [id, req.user.id, emoji]);
  if (!removed) {
    await query('INSERT INTO reactions (post_id, user_id, emoji) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING',
      [id, req.user.id, emoji]);
  }
  if (!wantsJson) return res.redirect(safeNext(req.body.back || `/posts/${id}`));
  const { rows: [r] } = await query('SELECT COUNT(*)::int AS count FROM reactions WHERE post_id = $1 AND emoji = $2', [id, emoji]);
  res.json({ emoji, count: r.count, mine: !removed });
});

router.post('/posts/:id/comments', requireLogin, async (req, res) => {
  const id = parseInt(req.params.id, 10);
  const body = String(req.body.body || '').trim();
  if (!body || body.length > 2000) {
    flash(req, 'error', 'Comments must be 1–2,000 characters.');
    return res.redirect(`/posts/${id}#comments`);
  }
  const { rowCount } = await query('SELECT 1 FROM posts WHERE id = $1', [id]);
  if (!rowCount) return res.redirect('/');
  if (commentLimit.hit(req.user.id)) {
    flash(req, 'error', "You're commenting too fast. Wait a minute and try again.");
    return res.redirect(`/posts/${id}#comments`);
  }
  await query('INSERT INTO comments (post_id, user_id, body) VALUES ($1, $2, $3)', [id, req.user.id, body]);
  res.redirect(`/posts/${id}#comments`);
});

router.post('/comments/:id/edit', requireLogin, async (req, res) => {
  const id = parseInt(req.params.id, 10);
  const { rows } = await query('SELECT user_id, post_id, body FROM comments WHERE id = $1', [id || 0]);
  if (!rows[0]) return res.redirect('/');
  if (rows[0].user_id !== req.user.id) {
    return res.status(403).render('error', { title: 'Forbidden', message: 'Only the person who wrote a comment can edit it.' });
  }
  const body = String(req.body.body || '').trim();
  if (!body || body.length > 2000) {
    flash(req, 'error', 'Comments must be 1–2,000 characters.');
  } else if (body !== rows[0].body) {
    await query('UPDATE comments SET body = $1, edited_at = NOW() WHERE id = $2', [body, id]);
  }
  res.redirect(`/posts/${rows[0].post_id}#comment-${id}`);
});

router.post('/comments/:id/delete', requireLogin, async (req, res) => {
  const id = parseInt(req.params.id, 10);
  const { rows } = await query('SELECT user_id, post_id FROM comments WHERE id = $1', [id]);
  if (!rows[0]) return res.redirect('/');
  if (rows[0].user_id !== req.user.id && !req.user.is_admin) {
    return res.status(403).render('error', { title: 'Forbidden', message: "You can't delete someone else's comment." });
  }
  await query('DELETE FROM comments WHERE id = $1', [id]);
  res.redirect(`/posts/${rows[0].post_id}#comments`);
});

// Search posts (title and text) and members (name).
router.get('/search', requireLogin, async (req, res) => {
  const q = String(req.query.q || '').trim().replace(/\s+/g, ' ').slice(0, 100);
  let members = [];
  let posts = [];
  if (q.length >= 2) {
    const like = `%${q.replace(/[\\%_]/g, '\\$&')}%`;
    ({ rows: members } = await query(
      `SELECT username, rank, is_admin, avatar_url FROM users WHERE username ILIKE $1
       ORDER BY LOWER(username) = LOWER($2) DESC, LOWER(username) LIMIT 20`, [like, q]));
    ({ rows: posts } = await query(
      `${POST_SELECT} WHERE p.title ILIKE $1 OR p.body ILIKE $1
       ORDER BY (p.title ILIKE $1) DESC, p.created_at DESC LIMIT 30`, [like]));
    for (const p of posts) {
      p.titleHtml = highlight(p.title, q);
      p.snippetHtml = p.body ? highlight(snippet(p.body, q), q) : '';
    }
  }
  res.render('search', { title: q ? `Search: ${q}` : 'Search', q, members, posts });
});

// Usernames for the @mention suggestions while typing.
router.get('/members.json', requireLogin, async (req, res) => {
  const { rows } = await query('SELECT username, avatar_url FROM users ORDER BY LOWER(username)');
  res.set('Cache-Control', 'private, max-age=60');
  res.json(rows.map((r) => ({ name: r.username, avatar: mediaUrl(r.avatar_url) })));
});

router.get('/u/:username', requireLogin, async (req, res) => {
  const { rows: users } = await query(
    `SELECT id, username, is_admin, rank, bio, avatar_url, created_at,
       (SELECT COUNT(*)::int FROM posts WHERE user_id = users.id) AS post_count,
       (SELECT COUNT(*)::int FROM comments WHERE user_id = users.id) AS comment_count
     FROM users WHERE LOWER(username) = LOWER($1)`, [req.params.username]);
  if (!users[0]) return res.status(404).render('error', { title: 'Not found', message: 'No member with that name.' });
  const { rows } = await query(`${POST_SELECT} WHERE p.user_id = $1 ORDER BY p.created_at DESC LIMIT 50`, [users[0].id]);
  const posts = await loadPostsWithExtras(rows, req.user.id);
  res.render('profile', { title: users[0].username, member: users[0], posts });
});

module.exports = { router, deleteMediaFiles };
