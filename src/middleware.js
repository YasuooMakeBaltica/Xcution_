const crypto = require('crypto');
const { query } = require('./db');
const chats = require('./chats');

// Loads the logged-in user (if any) and exposes common values to templates.
async function loadUser(req, res, next) {
  res.locals.user = null;
  if (req.session.userId) {
    const { rows } = await query('SELECT id, username, is_admin, rank, avatar_url FROM users WHERE id = $1', [req.session.userId]);
    if (rows[0]) {
      req.user = rows[0];
      res.locals.user = rows[0];
      // Unread chat messages for the nav badge, only when showing a page.
      if (req.method === 'GET' && req.accepts(['html', 'json', 'text/event-stream']) === 'html') {
        res.locals.unreadChats = await chats.unreadTotal(req.user);
      }
    } else {
      delete req.session.userId; // account was deleted
    }
  }
  if (!req.session.csrf) req.session.csrf = crypto.randomBytes(24).toString('hex');
  res.locals.csrf = req.session.csrf;
  res.locals.path = req.path;
  res.locals.url = req.originalUrl;
  res.locals.flash = req.session.flash || null;
  delete req.session.flash;
  next();
}

function flash(req, type, message) {
  req.session.flash = { type, message };
}

// Logged-out visitors land on the sign-up page. A deep link is remembered so
// members can use "Log in" there and come straight back to it.
function toSignup(req, res) {
  const url = req.originalUrl;
  res.redirect(url === '/' ? '/signup' : '/signup?next=' + encodeURIComponent(url));
}

function requireLogin(req, res, next) {
  if (!req.user) return toSignup(req, res);
  next();
}

function requireAdmin(req, res, next) {
  if (!req.user) return toSignup(req, res);
  if (!req.user.is_admin) return res.status(403).render('error', { title: 'Forbidden', message: 'Admins only.' });
  next();
}

function csrfValid(req) {
  const sent = (req.body && req.body._csrf) || '';
  const expected = req.session.csrf || '';
  return sent.length === expected.length && sent.length > 0 &&
    crypto.timingSafeEqual(Buffer.from(sent), Buffer.from(expected));
}

// Checks the CSRF token on every state-changing request. Multipart forms are
// checked inside their route, after the upload middleware has parsed the body.
function csrfProtect(req, res, next) {
  if (req.method === 'GET' || req.method === 'HEAD') return next();
  if ((req.headers['content-type'] || '').startsWith('multipart/form-data')) return next();
  if (!csrfValid(req)) return res.status(403).render('error', { title: 'Expired form', message: 'That form expired. Go back, refresh the page and try again.' });
  next();
}

// Very small in-memory limiter for login attempts.
const attempts = new Map();
const WINDOW_MS = 15 * 60 * 1000;
const MAX_FAILS = 10;
function tooManyAttempts(key) {
  const entry = attempts.get(key);
  if (!entry || Date.now() - entry.first > WINDOW_MS) return false;
  return entry.count >= MAX_FAILS;
}
function recordFailure(key) {
  const entry = attempts.get(key);
  if (!entry || Date.now() - entry.first > WINDOW_MS) attempts.set(key, { first: Date.now(), count: 1 });
  else entry.count += 1;
}
function clearFailures(key) { attempts.delete(key); }
setInterval(() => {
  for (const [key, entry] of attempts) if (Date.now() - entry.first > WINDOW_MS) attempts.delete(key);
}, WINDOW_MS).unref();

module.exports = {
  loadUser, flash, requireLogin, requireAdmin, csrfValid, csrfProtect,
  tooManyAttempts, recordFailure, clearFailures,
};
