const express = require('express');
const { query } = require('../db');
const { flash, requireAdmin } = require('../middleware');
const { generateInviteCode, RANK_SUGGESTIONS } = require('../helpers');
const storage = require('../storage');
const { deleteMediaFiles } = require('./posts');
const chats = require('../chats');
const hub = require('../chat-hub');
const calls = require('../calls');
const os = require('os');
const fs = require('fs/promises');
const bcrypt = require('bcryptjs');
const multer = require('multer');
const backup = require('../backup');
const { csrfValid } = require('../middleware');
const { endSessions } = require('../sessions');
const members = require('../members');

const router = express.Router();
router.use(requireAdmin);

router.get('/', async (req, res) => {
  const { rows: invites } = await query(`
    SELECT i.*, c.username AS created_by_name, u.username AS used_by_name
    FROM invite_codes i
    LEFT JOIN users c ON c.id = i.created_by
    LEFT JOIN users u ON u.id = i.used_by
    ORDER BY (i.used_by IS NULL AND NOT i.revoked) DESC, i.created_at DESC
    LIMIT 200`);
  const { rows: members } = await query(`
    SELECT u.id, u.username, u.is_admin, u.rank, u.avatar_url, u.created_at,
      (SELECT COUNT(*)::int FROM posts p WHERE p.user_id = u.id) AS post_count
    FROM users u ORDER BY u.created_at`);
  res.render('admin', { title: 'Admin', invites, members, rankSuggestions: RANK_SUGGESTIONS, newCode: req.session.newCode || null });
  delete req.session.newCode;
});

router.post('/invites', async (req, res) => {
  const note = String(req.body.note || '').trim().slice(0, 100);
  const grantsAdmin = req.body.grants_admin === 'on';
  let code;
  for (let i = 0; i < 5; i++) {
    code = generateInviteCode();
    const { rowCount } = await query(
      `INSERT INTO invite_codes (code, note, grants_admin, created_by) VALUES ($1, $2, $3, $4)
       ON CONFLICT (code) DO NOTHING`, [code, note, grantsAdmin, req.user.id]);
    if (rowCount) break;
  }
  req.session.newCode = { code, grantsAdmin };
  res.redirect('/admin');
});

router.post('/invites/:id/revoke', async (req, res) => {
  await query('UPDATE invite_codes SET revoked = TRUE WHERE id = $1 AND used_by IS NULL', [parseInt(req.params.id, 10)]);
  flash(req, 'success', 'Invite code revoked.');
  res.redirect('/admin');
});

async function adminCount() {
  const { rows } = await query('SELECT COUNT(*)::int AS n FROM users WHERE is_admin');
  return rows[0].n;
}

router.post('/members/:id/role', async (req, res) => {
  const id = parseInt(req.params.id, 10);
  const makeAdmin = req.body.admin === '1';
  if (!makeAdmin && id === req.user.id && (await adminCount()) <= 1) {
    flash(req, 'error', "You're the only admin, so you can't remove your own admin role.");
    return res.redirect('/admin');
  }
  await query('UPDATE users SET is_admin = $1 WHERE id = $2', [makeAdmin, id]);
  hub.setAdmin(id, makeAdmin);
  if (!makeAdmin) hub.kick(await chats.adminsChatId(), id, 'You are no longer an admin.');
  flash(req, 'success', makeAdmin ? 'Member promoted to admin.' : 'Admin role removed.');
  res.redirect('/admin');
});

router.post('/members/:id/rank', async (req, res) => {
  const id = parseInt(req.params.id, 10);
  const rank = String(req.body.rank || '').trim().replace(/\s+/g, ' ').slice(0, 24);
  const { rows } = await query('UPDATE users SET rank = $1 WHERE id = $2 RETURNING username', [rank, id]);
  if (rows[0]) flash(req, 'success', rank ? `${rows[0].username} is now ${rank}.` : `Rank cleared for ${rows[0].username}.`);
  res.redirect('/admin#members');
});

router.post('/members/:id/delete', async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (id === req.user.id) {
    flash(req, 'error', "You can't delete your own account from here.");
    return res.redirect('/admin');
  }
  const { rows } = await query('SELECT id FROM posts WHERE user_id = $1', [id]);
  if (rows.length) await deleteMediaFiles(rows.map((r) => r.id));
  await chats.cleanUpForRemovedUser(id);
  const { rows: [gone] } = await query('DELETE FROM users WHERE id = $1 RETURNING avatar_storage_id', [id]);
  if (gone && gone.avatar_storage_id) await storage.remove(gone.avatar_storage_id);
  await endSessions(id, { reason: 'Your account was removed.' });
  members.forget();
  flash(req, 'success', 'Member removed, along with their posts, comments and chat messages.');
  res.redirect('/admin');
});

// ---- Backups ----
// Everything in the database as one file (logins excluded).
router.post('/backup', async (req, res) => {
  const data = await backup.createBackup();
  const counts = backup.summary(data);
  console.log(`Backup downloaded by ${req.user.username}: ${counts.members} members, ${counts.posts} posts, ${counts.messages} chat messages.`);
  res.set({
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Disposition': `attachment; filename="${backup.fileName()}"`,
    'Cache-Control': 'no-store',
  });
  res.send(JSON.stringify(data));
});

const backupUpload = multer({ dest: os.tmpdir(), limits: { fileSize: 200 * 1024 * 1024, files: 1, fields: 5 } }).single('backup');

// Replaces everything with a backup file. Needs the admin's password and "RESTORE" typed out.
router.post('/restore', (req, res, next) => backupUpload(req, res, (err) => {
  if (err) req.uploadError = err.code === 'LIMIT_FILE_SIZE' ? 'That backup file is too big (max 200 MB).' : "That backup file couldn't be uploaded.";
  next();
}), async (req, res) => {
  const file = req.file;
  try {
    if (!csrfValid(req)) {
      flash(req, 'error', 'That form expired. Refresh the page and try again.');
      return res.redirect('/admin#backup');
    }
    if (req.uploadError || !file) {
      flash(req, 'error', req.uploadError || 'Pick a backup file to restore.');
      return res.redirect('/admin#backup');
    }
    if (String(req.body.confirm || '').trim() !== 'RESTORE') {
      flash(req, 'error', 'Type RESTORE (in capitals) to confirm.');
      return res.redirect('/admin#backup');
    }
    const { rows: [me] } = await query('SELECT password_hash FROM users WHERE id = $1', [req.user.id]);
    if (!me || !(await bcrypt.compare(String(req.body.password || ''), me.password_hash))) {
      flash(req, 'error', 'Wrong password, nothing was restored.');
      return res.redirect('/admin#backup');
    }
    let data;
    try {
      data = JSON.parse(await fs.readFile(file.path, 'utf8'));
    } catch {
      flash(req, 'error', "That file isn't an XCUTION backup.");
      return res.redirect('/admin#backup');
    }
    const problem = backup.problemWith(data);
    if (problem) {
      flash(req, 'error', problem);
      return res.redirect('/admin#backup');
    }
    let counts;
    try {
      counts = await backup.restoreBackup(data);
    } catch (err) {
      console.error('Restore failed, nothing was changed:', err.message);
      flash(req, 'error', `That backup couldn't be loaded, so nothing was changed. (${err.userMessage || err.message})`);
      return res.redirect('/admin#backup');
    }
    calls.forgetAll();
    hub.kickAll();
    members.forget();
    console.log(`Backup from ${data.createdAt} restored by ${req.user.username}.`);
    // Everyone's logins were cleared, including this one: start fresh.
    req.session.regenerate(() => {
      flash(req, 'success', `Backup restored: ${counts.members} members, ${counts.posts} posts, ${counts.messages} chat messages. Everyone needs to log in again.`);
      res.redirect('/login');
    });
  } finally {
    if (file) fs.unlink(file.path).catch(() => {});
  }
});

module.exports = router;
