// Loads a backup file into the database:  npm run restore -- xcution-backup.json
// Uses DATABASE_URL (from the environment or .env). REPLACES everything in that
// database, so it asks first (add --yes to skip the question). All or nothing:
// if loading fails, the database is left as it was.
const fs = require('fs');
const readline = require('readline/promises');
const backup = require('../src/backup');
const { pool, migrate } = require('../src/db');

(async () => {
  const file = process.argv.slice(2).find((arg) => !arg.startsWith('--'));
  if (!file) throw new Error('Give the backup file: npm run restore -- xcution-backup.json');
  const data = JSON.parse(fs.readFileSync(file, 'utf8'));
  const problem = backup.problemWith(data);
  if (problem) throw new Error(problem);
  const c = backup.summary(data);
  console.log(`Backup from ${data.createdAt}: ${c.members} members, ${c.posts} posts, ${c.comments} comments, ${c.chats} chats, ${c.messages} chat messages.`);
  if (!process.argv.includes('--yes')) {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    const answer = await rl.question('This REPLACES everything in the database. Type RESTORE to continue: ');
    rl.close();
    if (answer.trim() !== 'RESTORE') throw new Error('Cancelled, nothing changed.');
  }
  await migrate(); // makes sure all tables exist (for a brand-new database)
  await backup.restoreBackup(data);
  console.log('Restored. Everyone needs to log in again.');
  await pool.end();
})().catch((err) => {
  console.error(err.userMessage || err.message);
  process.exit(1);
});
