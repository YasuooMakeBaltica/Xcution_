// Logs a member out of their other devices. Logins are stored in the
// "session" table (made by connect-pg-simple, see server.js).
const { query } = require('./db');
const hub = require('./chat-hub');

async function endSessions(userId, { except = null, reason = 'You were logged out.' } = {}) {
  const { rows: [{ t }] } = await query("SELECT to_regclass('public.session') AS t");
  let count = 0;
  if (t) {
    ({ rowCount: count } = await query(
      `DELETE FROM "session" WHERE sess->>'userId' = $1 AND sid IS DISTINCT FROM $2`, [String(userId), except]));
  }
  hub.kickEverywhere(userId, reason, except);
  return count;
}

module.exports = { endSessions };
