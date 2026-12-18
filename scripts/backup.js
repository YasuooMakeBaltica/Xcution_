// Saves a full database backup to a file:  npm run backup [-- file.json]
// Uses DATABASE_URL (from the environment or .env).
const fs = require('fs');
const backup = require('../src/backup');
const { pool } = require('../src/db');

(async () => {
  const file = process.argv[2] || backup.fileName();
  const data = await backup.createBackup();
  fs.writeFileSync(file, JSON.stringify(data));
  const c = backup.summary(data);
  console.log(`Saved ${file}: ${c.members} members, ${c.posts} posts, ${c.comments} comments, ${c.chats} chats, ${c.messages} chat messages.`);
  await pool.end();
})().catch((err) => {
  console.error('Backup failed:', err.message);
  process.exit(1);
});
