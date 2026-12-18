// Every member's username, for turning @names into links. Kept for a short
// while so pages don't ask the database each time; forget() after changes.
const { query } = require('./db');

const KEEP_MS = 30 * 1000;
let names = null;
let loadedAt = 0;

async function memberNames() {
  if (names && Date.now() - loadedAt < KEEP_MS) return names;
  const { rows } = await query('SELECT username FROM users');
  names = new Map(rows.map((r) => [r.username.toLowerCase(), r.username]));
  loadedAt = Date.now();
  return names;
}

function forget() {
  names = null;
}

module.exports = { memberNames, forget };
