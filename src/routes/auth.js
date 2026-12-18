const express = require('express');
const bcrypt = require('bcryptjs');
const { query, withTransaction } = require('../db');
const config = require('../config');
const { flash, requireLogin, tooManyAttempts, recordFailure, clearFailures } = require('../middleware');
const { normalizeInviteCode, safeEqual, safeNext } = require('../helpers');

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

function validatePassword(password) {
  if (typeof password !== 'string' || password.length < 8) return 'Password must be at least 8 characters.';
  if (Buffer.byteLength(password) > 72) return 'Password is too long (max 72 characters).';
  return null;
}

router.get('/signup', (req, res) => {
  if (req.user) return res.redirect('/');
  res.render('signup', { title: 'Join', form: {} });
});

router.post('/signup', async (req, res) => {
  const username = String(req.body.username || '').trim();
  const password = req.body.password;
  const code = normalizeInviteCode(req.body.invite);
  const form = { username, invite: req.body.invite || '' };
  const fail = (message) => res.status(400).render('signup', { title: 'Join', form, error: message });

  if (!USERNAME_RE.test(username)) return fail('Username must be 3–20 characters: letters, numbers, _ . or -');
  const pwError = validatePassword(password);
  if (pwError) return fail(pwError);
  if (password !== req.body.confirm) return fail('Passwords do not match.');
  if (!code) return fail('An invite code is required. Ask an admin for one.');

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
          'INSERT INTO users (username, password_hash, is_admin) VALUES ($1, $2, TRUE) RETURNING id', [username, hash]);
        return { userId: rows[0].id, admin: true };
      }

      const invite = await db.query(
        'SELECT id, grants_admin FROM invite_codes WHERE code = $1 AND used_by IS NULL AND NOT revoked FOR UPDATE', [code]);
      if (!invite.rowCount) return { error: 'That invite code is invalid or has already been used.' };

      const { rows } = await db.query(
        'INSERT INTO users (username, password_hash, is_admin) VALUES ($1, $2, $3) RETURNING id',
        [username, hash, invite.rows[0].grants_admin]);
      await db.query('UPDATE invite_codes SET used_by = $1, used_at = NOW() WHERE id = $2', [rows[0].id, invite.rows[0].id]);
      return { userId: rows[0].id, admin: invite.rows[0].grants_admin };
    });
  } catch (err) {
    if (err.code === '23505') return fail('That username is taken.');
    throw err;
  }

  if (result.error) return fail(result.error);

  await startSession(req, result.userId);
  flash(req, 'success', result.admin ? `Welcome, ${username}. You're an admin.` : `Welcome to ${config.siteName}, ${username}!`);
  res.redirect('/');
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

  const { rows } = await query('SELECT id, password_hash FROM users WHERE LOWER(username) = LOWER($1)', [username]);
  const ok = await bcrypt.compare(password, rows[0] ? rows[0].password_hash : DUMMY_HASH);
  if (!rows[0] || !ok) {
    recordFailure(key);
    return fail(401, 'Wrong username or password.');
  }
  clearFailures(key);

  await startSession(req, rows[0].id);
  res.redirect(next);
});

router.post('/logout', (req, res) => {
  req.session.destroy(() => {
    res.clearCookie('xc.sid');
    res.redirect('/login');
  });
});

router.get('/account', requireLogin, (req, res) => {
  res.render('account', { title: 'Account' });
});

router.post('/account/password', requireLogin, async (req, res) => {
  const fail = (message) => res.status(400).render('account', { title: 'Account', error: message });
  const { rows } = await query('SELECT password_hash FROM users WHERE id = $1', [req.user.id]);
  if (!(await bcrypt.compare(String(req.body.current || ''), rows[0].password_hash))) return fail('Current password is wrong.');
  const pwError = validatePassword(req.body.password);
  if (pwError) return fail(pwError);
  if (req.body.password !== req.body.confirm) return fail('New passwords do not match.');
  await query('UPDATE users SET password_hash = $1 WHERE id = $2', [await bcrypt.hash(req.body.password, 12), req.user.id]);
  flash(req, 'success', 'Password changed.');
  res.redirect('/account');
});

module.exports = router;
