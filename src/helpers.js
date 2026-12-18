const crypto = require('crypto');

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

const URL_RE = /\bhttps?:\/\/[^\s<]+[^\s<.,:;"')\]!?]/g;
const MENTION_RE = /(^|[^A-Za-z0-9_.@/-])@([A-Za-z0-9_.-]{3,20})/g;

// Turns @name into a link to that member's profile, if they exist.
// people: { names: Map(lowercase -> username), me: lowercase name of the viewer }
function linkMentions(html, people) {
  if (!people || !people.names) return html;
  return html.replace(MENTION_RE, (all, before, typed) => {
    let name = typed;
    let after = '';
    // "@Skull." at the end of a sentence: drop the dot if that finds a member.
    while (!people.names.has(name.toLowerCase()) && /[.-]$/.test(name) && name.length > 3) {
      after = name.slice(-1) + after;
      name = name.slice(0, -1);
    }
    const real = people.names.get(name.toLowerCase());
    if (!real) return all;
    const me = people.me === real.toLowerCase() ? ' mention-me' : '';
    return `${before}<a class="mention${me}" href="/u/${encodeURIComponent(real)}">@${escapeHtml(real)}</a>${after}`;
  });
}

// Escapes text, turns plain http(s) links into clickable links and, given
// `people`, @names into profile links.
function formatText(str, people) {
  const text = escapeHtml(str);
  let out = '';
  let last = 0;
  for (const m of text.matchAll(URL_RE)) {
    out += linkMentions(text.slice(last, m.index), people);
    out += `<a href="${m[0]}" target="_blank" rel="noopener noreferrer nofollow">${m[0]}</a>`;
    last = m.index + m[0].length;
  }
  return out + linkMentions(text.slice(last), people);
}

// Escapes text and wraps every match of `q` (any case) in <mark>.
function highlight(str, q) {
  const text = String(str || '');
  if (!q) return escapeHtml(text);
  const re = new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi');
  let out = '';
  let last = 0;
  for (const m of text.matchAll(re)) {
    out += `${escapeHtml(text.slice(last, m.index))}<mark>${escapeHtml(m[0])}</mark>`;
    last = m.index + m[0].length;
  }
  return out + escapeHtml(text.slice(last));
}

// A short piece of `str` around the first match of `q`, for search results.
function snippet(str, q, length = 200) {
  const text = String(str || '').replace(/\s+/g, ' ').trim();
  const at = q ? text.toLowerCase().indexOf(q.toLowerCase()) : -1;
  if (text.length <= length) return text;
  const start = at > 60 ? at - 60 : 0;
  return `${start ? '…' : ''}${text.slice(start, start + length).trim()}${start + length < text.length ? '…' : ''}`;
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

// Pictures stored on Cloudinary are sent in the lightest format each browser
// understands (WebP/AVIF), at a sensible quality and at most 2000px wide.
// Videos and scrambled chat files are left exactly as they are.
const CLOUDINARY_IMAGE = /^(https:\/\/res\.cloudinary\.com\/[^/?#]+\/image\/upload\/)(?![a-z]{1,3}_[^/]*\/)(.+)$/;
function mediaUrl(url) {
  const match = CLOUDINARY_IMAGE.exec(String(url || ''));
  return match ? `${match[1]}f_auto,q_auto,c_limit,w_2000/${match[2]}` : url;
}

module.exports = { mediaUrl, REACTIONS, RANK_SUGGESTIONS, rankClass, escapeHtml, formatText, highlight, snippet, timeAgo, generateInviteCode, normalizeInviteCode, safeEqual, safeNext, validatePassword };
