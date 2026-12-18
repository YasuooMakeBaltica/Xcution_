const crypto = require('crypto');

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

// Escapes text, then turns plain http(s) links into clickable links.
function formatText(str) {
  return escapeHtml(str).replace(/\bhttps?:\/\/[^\s<]+[^\s<.,:;"')\]!?]/g,
    (url) => `<a href="${url}" target="_blank" rel="noopener noreferrer nofollow">${url}</a>`);
}

function timeAgo(date) {
  const s = Math.floor((Date.now() - new Date(date).getTime()) / 1000);
  if (s < 60) return 'just now';
  const units = [[31536000, 'year'], [2592000, 'month'], [604800, 'week'], [86400, 'day'], [3600, 'hour'], [60, 'minute']];
  for (const [secs, name] of units) {
    const n = Math.floor(s / secs);
    if (n >= 1) return `${n} ${name}${n > 1 ? 's' : ''} ago`;
  }
  return 'just now';
}

// Readable, hard-to-guess invite codes like XC-7KQM-PZ4D-W9HT (no 0/O/1/I).
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
function generateInviteCode() {
  const bytes = crypto.randomBytes(12);
  let out = '';
  for (let i = 0; i < 12; i++) {
    out += ALPHABET[bytes[i] % ALPHABET.length];
    if (i === 3 || i === 7) out += '-';
  }
  return 'XC-' + out;
}

function normalizeInviteCode(code) {
  return String(code || '').trim().toUpperCase().replace(/\s+/g, '');
}

function safeEqual(a, b) {
  const ha = crypto.createHash('sha256').update(String(a)).digest();
  const hb = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(ha, hb);
}

// Only paths on this site ("/chats/3"), never "//other.site", "/\other.site"
// or anything with spaces or control characters that browsers might rewrite.
function safeNext(next) {
  return typeof next === 'string' && next.length <= 500 && /^\/(?![/\\])[^\s\\\x00-\x1f\x7f]*$/.test(next) ? next : '/';
}

function validatePassword(password) {
  if (typeof password !== 'string' || password.length < 8) return 'Password must be at least 8 characters.';
  if (Buffer.byteLength(password) > 72) return 'Password is too long (max 72 characters).';
  return null;
}

// Reactions members can leave on posts.
const REACTIONS = ['🔥', '💀', '💯', '😂'];

// Suggested ranks shown in the admin panel (admins can type anything).
// Ranks match the Discord server's roles, highest first. Each one gets its
// Discord color (see .rank-* in style.css). Custom ranks are still allowed
// and show as a plain gray tag.
const RANK_SUGGESTIONS = ['Lightborn', 'Xcutioner', 'Judge', 'Jury', 'Fullbringer'];
const RANK_CLASSES = new Map(RANK_SUGGESTIONS.map((r) => [r.toLowerCase(), 'rank-' + r.toLowerCase()]));

function rankClass(rank) {
  return RANK_CLASSES.get(String(rank || '').trim().toLowerCase()) || '';
}

module.exports = { REACTIONS, RANK_SUGGESTIONS, rankClass, escapeHtml, formatText, timeAgo, generateInviteCode, normalizeInviteCode, safeEqual, safeNext, validatePassword };
