// Bans: a banned member can't log in until the ban runs out, and blocked
// addresses can't be used to sign up or log in at all.
const { query } = require('./db');

// "Forever" is stored as a date far away, so it survives backups as a normal date.
const FOREVER = '9999-12-31T00:00:00Z';
const DURATIONS = {
  '1h': { label: '1 hour', interval: '1 hour' },
  '1d': { label: '1 day', interval: '1 day' },
  '3d': { label: '3 days', interval: '3 days' },
  '7d': { label: '1 week', interval: '7 days' },
  '30d': { label: '30 days', interval: '30 days' },
  forever: { label: 'Forever', interval: null },
};

function isBanned(user) {
  return Boolean(user && user.banned_until && new Date(user.banned_until).getTime() > Date.now());
}

function isForever(until) {
  return new Date(until).getUTCFullYear() >= 9999;
}

// "6 more days", "3 more hours"… or null for a ban that never ends.
function timeLeft(until) {
  if (isForever(until)) return null;
  const minutes = Math.max(1, Math.ceil((new Date(until).getTime() - Date.now()) / 60000));
  if (minutes < 60) return `${minutes} more minute${minutes === 1 ? '' : 's'}`;
  const hours = Math.ceil(minutes / 60);
  if (hours < 48) return `${hours} more hour${hours === 1 ? '' : 's'}`;
  const days = Math.ceil(hours / 24);
  return `${days} more days`;
}

// What a banned member sees when they try to log in.
function banMessage(user) {
  const left = timeLeft(user.banned_until);
  const reason = String(user.ban_reason || '').trim();
  return `This account is banned${left ? ` for ${left}` : ''}.${reason ? ` Reason: ${reason}` : ''}`;
}

// Short label for the admin page: "Banned · 6 more days" / "Banned for good".
function banLabel(user) {
  const left = timeLeft(user.banned_until);
  return left ? `Banned · ${left}` : 'Banned for good';
}

async function ipBlocked(ip) {
  if (!ip) return false;
  const { rowCount } = await query('SELECT 1 FROM ip_blocks WHERE ip = $1 AND until > NOW()', [ip]);
  return rowCount > 0;
}

module.exports = { FOREVER, DURATIONS, isBanned, isForever, timeLeft, banMessage, banLabel, ipBlocked };
