const crypto = require('crypto');
const { query } = require('./db');
const chats = require('./chats');
const members = require('./members');
const { formatText } = require('./helpers');
const { clientIp } = require('./client-ip');
const { isBanned } = require('./bans');

const SEEN_EVERY_MS = 5 * 60 * 1000;

// Loads the logged-in user (if any) and exposes common values to templates.
async function loadUser(req, res, next) {
  res.locals.user = null;
  if (req.session.userId) {
    const { rows } = await query(
      'SELECT id, username, is_admin, rank, avatar_url, last_ip, last_seen_at, banned_until FROM users WHERE id = $1', [req.session.userId]);
    if (rows[0] && isBanned(rows[0])) {
      delete req.session.userId; // banned since logging in (bans also end every login, this is a backstop)
    } else if (rows[0]) {
      const { last_ip: lastIp, last_seen_at: lastSeen, banned_until: _ban, ...user } = rows[0];
      req.user = user;
      res.locals.user = user;
      // Remember where they were last seen (at most every few minutes, or when the address changes).
      const ip = clientIp(req);
      if (ip !== lastIp || !lastSeen || Date.now() - new Date(lastSeen).getTime() > SEEN_EVERY_MS) {
        query('UPDATE users SET last_ip = $1, last_seen_at = NOW() WHERE id = $2', [ip, user.id]).catch(() => {});
      }
      // Unread chat messages for the nav badge and @mention links, only when showing a page.
      if (req.method === 'GET' && req.accepts(['html', 'json', 'text/event-stream']) === 'html') {
        const [unread, names] = await Promise.all([chats.unreadTotal(req.user), members.memberNames()]);
        res.locals.unreadChats = unread;
        const people = { names, me: req.user.username.toLowerCase() };
        res.locals.formatText = (text) => formatText(text, people);
      }
    } else {
      delete req.session.userId; // account was deleted
    }
  }
  // Visitors who aren't logged in only need their form token for a day, so
  // drive-by visits don't fill the session table for a month.
  if (!req.session.userId) req.session.cookie.maxAge = 24 * 60 * 60 * 1000;
  if (!req.session.csrf) req.session.csrf = crypto.randomBytes(24).toString('hex');
  res.locals.csrf = req.session.csrf;
  res.locals.path = req.path;
  res.locals.url = req.originalUrl;
  // A note is shown, and used up, only by a page the browser goes to. A page's
  // own background requests (the chat refreshing its people list, read
  // receipts) would otherwise eat it before the next page could show it.
  const render = res.render.bind(res);
  res.render = (...args) => {
    const mode = req.get('sec-fetch-mode');
    if (req.session && req.session.flash && (!mode || mode === 'navigate')) {
      res.locals.flash = req.session.flash;
      delete req.session.flash;
    }
    return render(...args);
  };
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
function tooManyAttempts(key, max = MAX_FAILS) {
  const entry = attempts.get(key);
  if (!entry || Date.now() - entry.first > WINDOW_MS) return false;
  return entry.count >= max;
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

// Counts actions per key (usually a member id) over a sliding window, so nobody
// can flood the site. hit(key) records one and says whether that went over max.
function rateLimit({ max, windowMs }) {
  const hits = new Map();
  setInterval(() => {
    const now = Date.now();
    for (const [key, times] of hits) if (!times.some((t) => now - t < windowMs)) hits.delete(key);
  }, Math.min(windowMs, 60000)).unref();
  return {
    hit(key) {
      const now = Date.now();
      const times = (hits.get(key) || []).filter((t) => now - t < windowMs);
      times.push(now);
      hits.set(key, times);
      return times.length > max;
    },
  };
}

module.exports = {
  loadUser, flash, requireLogin, requireAdmin, csrfValid, csrfProtect,
  tooManyAttempts, recordFailure, clearFailures, rateLimit,
};
