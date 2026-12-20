const express = require('express');
const bcrypt = require('bcryptjs');
const { query, withTransaction } = require('../db');
const config = require('../config');
const { flash, tooManyAttempts, recordFailure, clearFailures } = require('../middleware');
const { normalizeInviteCode, safeEqual, safeNext, validatePassword } = require('../helpers');
const hub = require('../chat-hub');
const members = require('../members');
const { clientIp } = require('../client-ip');
const { isBanned, banMessage, ipBlocked } = require('../bans');

const router = express.Router();

const USERNAME_RE = /^[A-Za-z0-9_.-]{3,20}$/;
// Used when a username doesn't exist, so failed logins take the same time either way.
const DUMMY_HASH = bcrypt.hashSync('not-a-real-password', 12);

function startSession(req, userId) {
  return new Promise((resolve, reject) => {
    req.session.regenerate((err) => {
      if (err) return reject(err);
      req.session.userId = userId;
      resolve();
    });
  });
}

router.get('/signup', (req, res) => {
  if (req.user) return res.redirect('/');
  res.render('signup', { title: 'Join', form: {}, next: safeNext(req.query.next) });
});

router.post('/signup', async (req, res) => {
  const username = String(req.body.username || '').trim();
  const password = req.body.password;
  const code = normalizeInviteCode(req.body.invite);
  const form = { username, invite: req.body.invite || '' };
  const next = safeNext(req.body.next);
  const fail = (message, status = 400) => res.status(status).render('signup', { title: 'Join', form, next, error: message });

  if (!USERNAME_RE.test(username)) return fail('Username must be 3–20 characters: letters, numbers, _ . or -');
  const pwError = validatePassword(password);
  if (pwError) return fail(pwError);
  if (password !== req.body.confirm) return fail('Passwords do not match.');
  if (!code) return fail('An invite code is required. Ask an admin for one.');
  const ip = clientIp(req);
  if (await ipBlocked(ip)) return fail('Sign-ups from your network are blocked. Ask an admin if you think this is a mistake.', 403);

  // Cheap checks first, so made-up invite codes never cost a password hash.
  // (The transaction below checks again, properly locked.) The limit is per
  // address and generous, since people on one network share an address.
  const limitKey = `signup|${req.ip}`;
  if (tooManyAttempts(limitKey, 20)) return fail('Too many wrong invite codes. Try again in 15 minutes.');
  const { rows: [pre] } = await query(`SELECT
      EXISTS (SELECT 1 FROM users WHERE LOWER(username) = LOWER($1)) AS taken,
      NOT EXISTS (SELECT 1 FROM users) AS first,
      EXISTS (SELECT 1 FROM invite_codes WHERE code = $2 AND used_by IS NULL AND NOT revoked) AS valid`, [username, code]);
  if (pre.taken) return fail('That username is taken.');
  const setupCode = pre.first && config.adminSetupCode && safeEqual(code, normalizeInviteCode(config.adminSetupCode));
  if (!pre.valid && !setupCode) {
    recordFailure(limitKey);
    return fail('That invite code is invalid or has already been used.');
  }

  const hash = await bcrypt.hash(password, 12);

  let result;
  try {
    result = await withTransaction(async (db) => {
      // Serialize signups so the "first admin" check and invite use can't race.
      await db.query('SELECT pg_advisory_xact_lock(4242)');

      const taken = await db.query('SELECT 1 FROM users WHERE LOWER(username) = LOWER($1)', [username]);
      if (taken.rowCount) return { error: 'That username is taken.' };

      // Bootstrap: the very first account can use ADMIN_SETUP_CODE.
      const { rows: [{ count }] } = await db.query('SELECT COUNT(*)::int AS count FROM users');
      if (count === 0 && config.adminSetupCode && safeEqual(code, normalizeInviteCode(config.adminSetupCode))) {
        const { rows } = await db.query(
          `INSERT INTO users (username, password_hash, is_admin, signup_ip, last_ip, last_seen_at)
           VALUES ($1, $2, TRUE, $3, $3, NOW()) RETURNING id`, [username, hash, ip]);
        return { userId: rows[0].id, admin: true };
      }

      const invite = await db.query(
        'SELECT id, grants_admin FROM invite_codes WHERE code = $1 AND used_by IS NULL AND NOT revoked FOR UPDATE', [code]);
      if (!invite.rowCount) return { error: 'That invite code is invalid or has already been used.' };

      const { rows } = await db.query(
        `INSERT INTO users (username, password_hash, is_admin, signup_ip, last_ip, last_seen_at)
         VALUES ($1, $2, $3, $4, $4, NOW()) RETURNING id`,
        [username, hash, invite.rows[0].grants_admin, ip]);
      await db.query('UPDATE invite_codes SET used_by = $1, used_at = NOW() WHERE id = $2', [rows[0].id, invite.rows[0].id]);
      return { userId: rows[0].id, admin: invite.rows[0].grants_admin };
    });
  } catch (err) {
    if (err.code === '23505') return fail('That username is taken.');
    throw err;
  }

  if (result.error) return fail(result.error);
  members.forget();

  await startSession(req, result.userId);
  flash(req, 'success', result.admin ? `Welcome, ${username}. You're an admin.` : `Welcome to ${config.siteName}, ${username}!`);
  res.redirect(next);
});

router.get('/login', (req, res) => {
  if (req.user) return res.redirect('/');
  res.render('login', { title: 'Log in', form: {}, next: safeNext(req.query.next) });
});

router.post('/login', async (req, res) => {
  const username = String(req.body.username || '').trim();
  const password = String(req.body.password || '');
  const next = safeNext(req.body.next);
  const key = `${req.ip}|${username.toLowerCase()}`;
  const fail = (status, message) => res.status(status).render('login', { title: 'Log in', form: { username }, next, error: message });

  if (tooManyAttempts(key)) return fail(429, 'Too many failed attempts. Try again in 15 minutes.');
  const ip = clientIp(req);
  if (await ipBlocked(ip)) return fail(403, 'Logins from your network are blocked. Ask an admin if you think this is a mistake.');

  const { rows } = await query(
    'SELECT id, password_hash, banned_until, ban_reason FROM users WHERE LOWER(username) = LOWER($1)', [username]);
  const ok = await bcrypt.compare(password, rows[0] ? rows[0].password_hash : DUMMY_HASH);
  if (!rows[0] || !ok) {
    recordFailure(key);
    return fail(401, 'Wrong username or password.');
  }
  clearFailures(key);
  // Only someone with the right password learns the account is banned.
  if (isBanned(rows[0])) return fail(403, banMessage(rows[0]));

  await query('UPDATE users SET last_ip = $1, last_seen_at = NOW() WHERE id = $2', [ip, rows[0].id]);
  await startSession(req, rows[0].id);
  res.redirect(next);
});

router.post('/logout', (req, res) => {
  hub.kickSession(req.sessionID, 'You logged out.');
  req.session.destroy(() => {
    res.clearCookie('xc.sid');
    res.redirect('/signup');
  });
});

module.exports = router;
