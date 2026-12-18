// Database backups: everything (members, posts, comments, chats, invite codes…)
// in one JSON file, and loading such a file back in.
//
// Logins (the "session" table) are left out: after a restore everyone simply
// logs in again. Pictures and videos stay on Cloudinary; the backup keeps
// their addresses. Chat messages stay encrypted, exactly as stored.
const { pool } = require('./db');

const FORMAT = 'xcution-backup';
const SKIP_TABLES = new Set(['session']);

// The app's tables, parents first (users before posts, posts before comments…).
async function tablesInOrder(client) {
  const { rows: tables } = await client.query(`
    SELECT table_name FROM information_schema.tables
    WHERE table_schema = 'public' AND table_type = 'BASE TABLE' ORDER BY table_name`);
  const { rows: links } = await client.query(`
    SELECT child.relname AS child, parent.relname AS parent
    FROM pg_constraint c
    JOIN pg_class child ON child.oid = c.conrelid
    JOIN pg_class parent ON parent.oid = c.confrelid
    JOIN pg_namespace n ON n.oid = child.relnamespace
    WHERE c.contype = 'f' AND n.nspname = 'public'`);
  const names = tables.map((t) => t.table_name).filter((name) => !SKIP_TABLES.has(name));
  const parents = new Map(names.map((name) => [name, new Set()]));
  for (const { child, parent } of links) {
    if (parents.has(child) && parents.has(parent) && child !== parent) parents.get(child).add(parent);
  }
  const ordered = [];
  const placed = new Set();
  while (ordered.length < names.length) {
    const ready = names.filter((name) => !placed.has(name) && [...parents.get(name)].every((p) => placed.has(p)));
    const batch = ready.length ? ready : names.filter((name) => !placed.has(name)); // (no loops today, but never hang)
    for (const name of batch) {
      ordered.push(name);
      placed.add(name);
    }
  }
  return ordered;
}

async function columnsOf(client, table) {
  const { rows } = await client.query(`
    SELECT column_name FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = $1 ORDER BY ordinal_position`, [table]);
  return rows.map((r) => r.column_name);
}

const ident = (name) => `"${String(name).replace(/"/g, '""')}"`;

// Reads every table in one consistent snapshot.
async function createBackup() {
  const client = await pool.connect();
  try {
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const tables = {};
    for (const table of await tablesInOrder(client)) {
      const columns = await columnsOf(client, table);
      const { rows } = await client.query({
        text: `SELECT ${columns.map(ident).join(', ')} FROM ${ident(table)} ORDER BY 1`,
        rowMode: 'array',
      });
      tables[table] = { columns, rows };
    }
    await client.query('COMMIT');
    return { format: FORMAT, version: 1, createdAt: new Date().toISOString(), tables };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

function summary(backup) {
  const count = (table) => (backup.tables[table] ? backup.tables[table].rows.length : 0);
  return {
    members: count('users'),
    posts: count('posts'),
    comments: count('comments'),
    chats: count('chats'),
    messages: count('chat_messages'),
  };
}

// Checks a parsed file looks like one of our backups. Returns an error message or null.
function problemWith(backup) {
  if (!backup || typeof backup !== 'object' || backup.format !== FORMAT) return "That file isn't an XCUTION backup.";
  if (!backup.tables || typeof backup.tables !== 'object' || !backup.tables.users) return 'That backup file is incomplete.';
  for (const [name, table] of Object.entries(backup.tables)) {
    if (!table || !Array.isArray(table.columns) || !Array.isArray(table.rows)) return `That backup file is damaged (table ${name}).`;
    if (table.rows.some((row) => !Array.isArray(row) || row.length !== table.columns.length)) return `That backup file is damaged (table ${name}).`;
  }
  return null;
}

// Replaces everything in the database with the backup, all or nothing: if any
// part fails, the database is left exactly as it was.
async function restoreBackup(backup) {
  const problem = problemWith(backup);
  if (problem) throw Object.assign(new Error(problem), { userMessage: problem });
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const tables = await tablesInOrder(client);
    await client.query(`TRUNCATE ${tables.map(ident).join(', ')} RESTART IDENTITY CASCADE`);
    for (const table of tables) {
      const saved = backup.tables[table];
      if (!saved || !saved.rows.length) continue;
      // Only columns that exist now: older backups simply leave newer columns at their defaults.
      const current = new Set(await columnsOf(client, table));
      const keep = saved.columns.map((name, i) => [name, i]).filter(([name]) => current.has(name));
      if (!keep.length) continue;
      const perBatch = Math.max(1, Math.floor(10000 / keep.length));
      for (let start = 0; start < saved.rows.length; start += perBatch) {
        const batch = saved.rows.slice(start, start + perBatch);
        const params = [];
        const values = batch.map((row) => `(${keep.map(([, i]) => {
          params.push(row[i]);
          return `$${params.length}`;
        }).join(', ')})`);
        await client.query(`INSERT INTO ${ident(table)} (${keep.map(([name]) => ident(name)).join(', ')}) VALUES ${values.join(', ')}`, params);
      }
    }
    // New rows continue numbering after the restored ones.
    const { rows: serials } = await client.query(`
      SELECT c.table_name, c.column_name, pg_get_serial_sequence(quote_ident(c.table_name), c.column_name) AS seq
      FROM information_schema.columns c
      WHERE c.table_schema = 'public' AND pg_get_serial_sequence(quote_ident(c.table_name), c.column_name) IS NOT NULL`);
    for (const { table_name: table, column_name: column, seq } of serials) {
      if (SKIP_TABLES.has(table)) continue;
      await client.query(`SELECT setval($1, COALESCE((SELECT MAX(${ident(column)}) FROM ${ident(table)}), 0) + 1, false)`, [seq]);
    }
    // Everyone logs in again (their old logins may point at the wrong accounts).
    const { rows: [logins] } = await client.query("SELECT to_regclass('public.session') AS name");
    if (logins.name) await client.query('DELETE FROM session');
    await client.query('COMMIT');
    return summary(backup);
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

function fileName(date = new Date()) {
  return `xcution-backup-${date.toISOString().slice(0, 16).replace(/[T:]/g, '-')}.json`;
}

module.exports = { createBackup, restoreBackup, problemWith, summary, fileName };
