const express = require('express');
const { query } = require('../db');
const { flash, requireAdmin } = require('../middleware');
const { generateInviteCode, RANK_SUGGESTIONS } = require('../helpers');
const storage = require('../storage');
const { deleteMediaFiles } = require('./posts');
const chats = require('../chats');
const hub = require('../chat-hub');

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
  // Their sessions stop working on the next request, because loadUser finds no user.
  flash(req, 'success', 'Member removed, along with their posts, comments and chat messages.');
  res.redirect('/admin');
});

module.exports = router;
