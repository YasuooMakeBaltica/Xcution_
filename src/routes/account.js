const express = require('express');
const bcrypt = require('bcryptjs');
const { query } = require('../db');
const storage = require('../storage');
const config = require('../config');
const { flash, requireLogin, csrfValid, tooManyAttempts, recordFailure, clearFailures } = require('../middleware');
const hub = require('../chat-hub');
const { endSessions } = require('../sessions');
const { uploader, cleanupTemp } = require('../uploads');
const { validatePassword } = require('../helpers');

const router = express.Router();
router.use('/account', requireLogin);

const uploadAvatar = uploader({ field: 'avatar', maxFiles: 1, imagesOnly: true });

async function renderAccount(req, res, status = 200, extra = {}) {
  const { rows } = await query('SELECT bio, avatar_url, rank, created_at FROM users WHERE id = $1', [req.user.id]);
  res.status(status).render('account', { title: 'Account', profile: rows[0], ...extra });
}

router.get('/account', (req, res) => renderAccount(req, res));

router.post('/account/profile', uploadAvatar, async (req, res) => {
  const files = req.uploadedFiles;
  const bio = String(req.body.bio || '').trim();
  const fail = async (status, message) => {
    await cleanupTemp(files);
    await renderAccount(req, res, status, { error: message, bioDraft: bio });
  };
  if (!csrfValid(req)) return fail(403, 'That form expired. Please try again.');
  if (req.uploadError) return fail(400, req.uploadError);
  if (bio.length > 300) return fail(400, 'Bio is too long (max 300 characters).');

  const { rows: [current] } = await query('SELECT avatar_storage_id FROM users WHERE id = $1', [req.user.id]);
  let avatar = null;
  if (files[0]) {
    try {
      avatar = await storage.save(files[0], { avatar: true });
      console.log(`Profile picture saved for user ${req.user.id} (${config.cloudinaryEnabled ? 'Cloudinary' : 'local disk'})`);
    } catch (err) {
      console.error('Avatar upload failed:', err);
      return fail(502, 'Could not upload your picture. Please try again.');
    } finally {
      await cleanupTemp(files);
    }
  }

  if (avatar) {
    await query('UPDATE users SET bio = $1, avatar_url = $2, avatar_storage_id = $3 WHERE id = $4',
      [bio, avatar.url, avatar.storageId, req.user.id]);
  } else if (req.body.remove_avatar === 'on') {
    await query('UPDATE users SET bio = $1, avatar_url = NULL, avatar_storage_id = NULL WHERE id = $2', [bio, req.user.id]);
  } else {
    await query('UPDATE users SET bio = $1 WHERE id = $2', [bio, req.user.id]);
  }
  if ((avatar || req.body.remove_avatar === 'on') && current.avatar_storage_id) {
    await storage.remove(current.avatar_storage_id);
  }
  flash(req, 'success', avatar ? 'Profile picture and bio saved.' : 'Profile updated.');
  res.redirect('/account');
});

// Changing the password also logs out every other device, in case someone
// else knew the old one.
router.post('/account/password', async (req, res) => {
  const fail = (status, message) => renderAccount(req, res, status, { error: message });
  const key = `password|${req.user.id}`;
  if (tooManyAttempts(key)) return fail(429, 'Too many wrong passwords. Try again in 15 minutes.');
  const { rows } = await query('SELECT password_hash FROM users WHERE id = $1', [req.user.id]);
  if (!(await bcrypt.compare(String(req.body.current || ''), rows[0].password_hash))) {
    recordFailure(key);
    return fail(400, 'Current password is wrong.');
  }
  clearFailures(key);
  const pwError = validatePassword(req.body.password);
  if (pwError) return fail(400, pwError);
  if (req.body.password !== req.body.confirm) return fail(400, 'New passwords do not match.');
  await query('UPDATE users SET password_hash = $1 WHERE id = $2', [await bcrypt.hash(req.body.password, 12), req.user.id]);

  // A fresh login for this device; every other one has to log in again.
  const userId = req.user.id;
  const oldSid = req.sessionID;
  const { csrf } = req.session; // keeps forms in other open tabs working
  await new Promise((resolve, reject) => req.session.regenerate((err) => (err ? reject(err) : resolve())));
  req.session.userId = userId;
  req.session.csrf = csrf;
  hub.kickSession(oldSid, 'Your password was changed. Open the chat again.');
  const others = await endSessions(userId, { except: req.sessionID, reason: 'Your password was changed, so you were logged out.' });
  flash(req, 'success', others ? `Password changed. ${others} other device${others === 1 ? ' was' : 's were'} logged out.` : 'Password changed.');
  res.redirect('/account');
});

module.exports = router;
