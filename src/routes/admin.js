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
const bans = require('../bans');
const { clientIp } = require('../client-ip');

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
      u.signup_ip, u.last_ip, u.last_seen_at, u.banned_until, u.ban_reason, u.banned_at,
      (u.banned_until IS NOT NULL AND u.banned_until > NOW()) AS banned,
      banner.username AS banned_by_name,
      code.code AS invite_code, code.invited_by_name,
      (SELECT COUNT(*)::int FROM posts p WHERE p.user_id = u.id) AS post_count,
      (SELECT COUNT(*)::int FROM invite_codes c
         WHERE c.created_by = u.id AND c.used_by IS NULL AND NOT c.revoked) AS open_codes
    FROM users u
    LEFT JOIN users banner ON banner.id = u.banned_by
    LEFT JOIN LATERAL (
      SELECT i.code, maker.username AS invited_by_name FROM invite_codes i
      LEFT JOIN users maker ON maker.id = i.created_by
      WHERE i.used_by = u.id ORDER BY i.used_at LIMIT 1
    ) code ON TRUE
    ORDER BY u.created_at`);
  const { rows: blocks } = await query(`
    SELECT b.id, b.ip, b.until, b.created_at, u.username AS member, c.username AS blocked_by
    FROM ip_blocks b
    LEFT JOIN users u ON u.id = b.user_id
    LEFT JOIN users c ON c.id = b.created_by
    WHERE b.until > NOW() ORDER BY b.created_at DESC`);

  // Who else has used the same addresses (alt accounts, or people on one Wi-Fi).
  const byIp = new Map();
  for (const m of members) {
    for (const ip of new Set([m.signup_ip, m.last_ip].filter(Boolean))) {
      if (!byIp.has(ip)) byIp.set(ip, []);
      byIp.get(ip).push(m.username);
    }
  }
  for (const b of blocks) b.left = bans.timeLeft(b.until);
  const blockedIps = new Set(blocks.map((b) => b.ip));
  for (const m of members) {
    const others = new Set();
    for (const ip of [m.signup_ip, m.last_ip].filter(Boolean)) {
      for (const name of byIp.get(ip)) if (name !== m.username) others.add(name);
    }
    m.sameIp = [...others];
    m.banLabel = m.banned ? bans.banLabel(m) : '';
    m.blocked = { signup: blockedIps.has(m.signup_ip), last: blockedIps.has(m.last_ip) };
  }

  res.render('admin', {
    title: 'Admin', invites, members, blocks, ranks: RANK_SUGGESTIONS, durations: bans.DURATIONS,
    myIp: clientIp(req), newCode: req.session.newCode || null,
  });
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
  // Ranks are the Discord roles (or none).
  const wanted = String(req.body.rank || '').trim().toLowerCase();
  const rank = RANK_SUGGESTIONS.find((r) => r.toLowerCase() === wanted) || '';
  if (wanted && !rank) {
    flash(req, 'error', `Pick one of the ranks: ${RANK_SUGGESTIONS.join(', ')}.`);
    return res.redirect('/admin#members');
  }
  const { rows } = await query('UPDATE users SET rank = $1 WHERE id = $2 RETURNING username', [rank, id]);
  if (rows[0]) flash(req, 'success', rank ? `${rows[0].username} is now ${rank}.` : `Rank cleared for ${rows[0].username}.`);
  res.redirect('/admin#members');
});

async function memberById(id) {
  const { rows } = await query('SELECT id, username, is_admin, signup_ip, last_ip FROM users WHERE id = $1', [id]);
  return rows[0] || null;
}

// Cancels the invite codes a member made that nobody has used yet.
async function cancelCodesOf(id) {
  const { rowCount } = await query(
    'UPDATE invite_codes SET revoked = TRUE WHERE created_by = $1 AND used_by IS NULL AND NOT revoked', [id]);
  return rowCount;
}

router.post('/members/:id/ban', async (req, res) => {
  const member = await memberById(parseInt(req.params.id, 10));
  if (!member) return res.redirect('/admin#members');
  if (member.id === req.user.id) {
    flash(req, 'error', "You can't ban yourself.");
    return res.redirect('/admin#members');
  }
  const duration = bans.DURATIONS[req.body.duration];
  if (!duration) {
    flash(req, 'error', 'Pick how long the ban lasts.');
    return res.redirect('/admin#members');
  }
  const reason = String(req.body.reason || '').trim().replace(/\s+/g, ' ').slice(0, 200);
  const { rows: [{ until }] } = await query(
    `UPDATE users SET banned_until = COALESCE(NOW() + $1::interval, $2::timestamptz),
       banned_at = NOW(), banned_by = $3, ban_reason = $4
     WHERE id = $5 RETURNING banned_until AS until`,
    [duration.interval, bans.FOREVER, req.user.id, reason, member.id]);

  // Their addresses too, unless an admin uses one (so nobody locks the admins out by accident).
  const blocked = [];
  const skipped = [];
  if (req.body.block_ip === 'on') {
    const { rows: adminIps } = await query(
      `SELECT DISTINCT last_ip AS ip FROM users
       WHERE is_admin AND id <> $1 AND last_ip IS NOT NULL AND (banned_until IS NULL OR banned_until <= NOW())`, [member.id]);
    const keepOpen = new Set([...adminIps.map((r) => r.ip), clientIp(req)]);
    for (const ip of new Set([member.last_ip, member.signup_ip].filter(Boolean))) {
      if (keepOpen.has(ip)) {
        skipped.push(ip);
        continue;
      }
      await query(
        `INSERT INTO ip_blocks (ip, user_id, until, created_by) VALUES ($1, $2, $3, $4)
         ON CONFLICT (ip) DO UPDATE SET user_id = EXCLUDED.user_id, created_by = EXCLUDED.created_by,
           until = GREATEST(ip_blocks.until, EXCLUDED.until), created_at = NOW()`,
        [ip, member.id, until, req.user.id]);
      blocked.push(ip);
    }
  }
  const cancelled = await cancelCodesOf(member.id);
  await endSessions(member.id, { reason: 'You were banned.' });

  const parts = [`${member.username} is banned ${duration.interval ? `for ${duration.label.toLowerCase()}` : 'for good'}.`];
  if (blocked.length) parts.push(`Blocked ${blocked.join(' and ')}.`);
  if (skipped.length) parts.push(`Didn't block ${skipped.join(' and ')} because an admin uses it.`);
  if (req.body.block_ip === 'on' && !blocked.length && !skipped.length) parts.push('No address to block yet (they haven\'t visited since addresses started being saved).');
  if (cancelled) parts.push(`Cancelled ${cancelled} unused invite code${cancelled === 1 ? '' : 's'} they made.`);
  flash(req, 'success', parts.join(' '));
  res.redirect('/admin#members');
});

router.post('/members/:id/unban', async (req, res) => {
  const { rows } = await query(
    `UPDATE users SET banned_until = NULL, banned_at = NULL, banned_by = NULL, ban_reason = ''
     WHERE id = $1 RETURNING id, username`, [parseInt(req.params.id, 10)]);
  if (rows[0]) {
    const { rowCount } = await query('DELETE FROM ip_blocks WHERE user_id = $1', [rows[0].id]);
    flash(req, 'success', `${rows[0].username} is unbanned${rowCount ? ', and their addresses are unblocked' : ''}.`);
  }
  res.redirect('/admin#members');
});

router.post('/members/:id/logout', async (req, res) => {
  const member = await memberById(parseInt(req.params.id, 10));
  if (!member) return res.redirect('/admin#members');
  const me = member.id === req.user.id;
  const count = await endSessions(member.id, { except: me ? req.sessionID : null, reason: 'An admin logged you out.' });
  flash(req, 'success', me
    ? `Logged you out of ${count} other device${count === 1 ? '' : 's'}.`
    : `${member.username} is logged out everywhere (${count} device${count === 1 ? '' : 's'}). They can log back in with their password.`);
  res.redirect('/admin#members');
});

router.post('/members/:id/codes/cancel', async (req, res) => {
  const member = await memberById(parseInt(req.params.id, 10));
  if (!member) return res.redirect('/admin#members');
  const count = await cancelCodesOf(member.id);
  flash(req, 'success', `Cancelled ${count} unused invite code${count === 1 ? '' : 's'} made by ${member.username}.`);
  res.redirect('/admin#members');
});

router.post('/ip-blocks/:id/delete', async (req, res) => {
  const { rows } = await query('DELETE FROM ip_blocks WHERE id = $1 RETURNING ip', [parseInt(req.params.id, 10)]);
  if (rows[0]) flash(req, 'success', `${rows[0].ip} is unblocked.`);
  res.redirect('/admin#blocked');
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
