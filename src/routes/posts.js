const express = require('express');
const os = require('os');
const fs = require('fs/promises');
const multer = require('multer');
const { query, withTransaction } = require('../db');
const config = require('../config');
const storage = require('../storage');
const { flash, requireLogin, csrfValid } = require('../middleware');

const router = express.Router();
const PAGE_SIZE = 10;

const upload = multer({
  dest: os.tmpdir(),
  limits: { fileSize: config.maxVideoBytes, files: config.maxFilesPerPost, fields: 10 },
  fileFilter: (req, file, cb) => {
    if (storage.kindOf(file.mimetype)) return cb(null, true);
    cb(new multer.MulterError('LIMIT_UNEXPECTED_FILE', file.fieldname));
  },
});

function uploadMedia(req, res, next) {
  upload.array('media', config.maxFilesPerPost)(req, res, (err) => {
    if (!err) return next();
    const messages = {
      LIMIT_FILE_SIZE: 'A file is too big. Images can be up to 10 MB and videos up to 100 MB.',
      LIMIT_FILE_COUNT: `You can attach up to ${config.maxFilesPerPost} files per post.`,
      LIMIT_UNEXPECTED_FILE: 'Only JPG, PNG, GIF, WEBP images and MP4, WEBM, MOV videos are allowed.',
    };
    req.uploadError = messages[err.code] || 'Upload failed.';
    next();
  });
}

async function cleanupTemp(files) {
  await Promise.all((files || []).map((f) => fs.unlink(f.path).catch(() => {})));
}

async function loadPostsWithExtras(posts) {
  if (!posts.length) return posts;
  const ids = posts.map((p) => p.id);
  const { rows: media } = await query('SELECT * FROM media WHERE post_id = ANY($1) ORDER BY position', [ids]);
  for (const p of posts) p.media = media.filter((m) => m.post_id === p.id);
  return posts;
}

const POST_SELECT = `
  SELECT p.*, u.username,
    (SELECT COUNT(*)::int FROM comments c WHERE c.post_id = p.id) AS comment_count
  FROM posts p JOIN users u ON u.id = p.user_id`;

// Feed
router.get('/', requireLogin, async (req, res) => {
  const page = Math.max(1, parseInt(req.query.page, 10) || 1);
  const { rows } = await query(`${POST_SELECT} ORDER BY p.created_at DESC, p.id DESC LIMIT $1 OFFSET $2`,
    [PAGE_SIZE + 1, (page - 1) * PAGE_SIZE]);
  const hasMore = rows.length > PAGE_SIZE;
  const posts = await loadPostsWithExtras(rows.slice(0, PAGE_SIZE));
  res.render('feed', { title: 'Feed', posts, page, hasMore });
});

router.get('/posts/new', requireLogin, (req, res) => {
  res.render('new-post', { title: 'New post', form: {} });
});

router.post('/posts', requireLogin, uploadMedia, async (req, res) => {
  const files = req.files || [];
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

  flash(req, 'success', 'Posted!');
  res.redirect(`/posts/${postId}`);
});

router.get('/posts/:id', requireLogin, async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (!id) return res.status(404).render('error', { title: 'Not found', message: 'Post not found.' });
  const { rows } = await query(`${POST_SELECT} WHERE p.id = $1`, [id]);
  if (!rows[0]) return res.status(404).render('error', { title: 'Not found', message: 'Post not found.' });
  const [post] = await loadPostsWithExtras(rows);
  const { rows: comments } = await query(
    `SELECT c.*, u.username FROM comments c JOIN users u ON u.id = c.user_id
     WHERE c.post_id = $1 ORDER BY c.created_at, c.id`, [id]);
  res.render('post', { title: post.title, post, comments });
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

router.post('/posts/:id/comments', requireLogin, async (req, res) => {
  const id = parseInt(req.params.id, 10);
  const body = String(req.body.body || '').trim();
  if (!body || body.length > 2000) {
    flash(req, 'error', 'Comments must be 1–2,000 characters.');
    return res.redirect(`/posts/${id}#comments`);
  }
  const { rowCount } = await query('SELECT 1 FROM posts WHERE id = $1', [id]);
  if (!rowCount) return res.redirect('/');
  await query('INSERT INTO comments (post_id, user_id, body) VALUES ($1, $2, $3)', [id, req.user.id, body]);
  res.redirect(`/posts/${id}#comments`);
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

router.get('/u/:username', requireLogin, async (req, res) => {
  const { rows: users } = await query(
    'SELECT id, username, is_admin, created_at FROM users WHERE LOWER(username) = LOWER($1)', [req.params.username]);
  if (!users[0]) return res.status(404).render('error', { title: 'Not found', message: 'No member with that name.' });
  const { rows } = await query(`${POST_SELECT} WHERE p.user_id = $1 ORDER BY p.created_at DESC LIMIT 50`, [users[0].id]);
  const posts = await loadPostsWithExtras(rows);
  res.render('profile', { title: users[0].username, member: users[0], posts });
});

module.exports = { router, deleteMediaFiles };
