# Backups

There are two things to back up: the **code** (this repo) and the **data** (members, posts, chats… in the Neon database).
Pictures and videos live on Cloudinary and are not deleted by anything here.

## Data: members, posts, comments, chats, invite codes

### Make a backup
- **Admin page → Backup → Download backup.** You get one file, like `xcution-backup-2026-12-18-22-00.json`.
- Keep it somewhere private (it has members' scrambled passwords and the encrypted chats). Download a fresh one now and then.

### Load a backup
- **Admin page → Backup → Restore from a backup.** Pick the file, enter your password and type `RESTORE`.
- It replaces everything on the site with the backup. Everyone, including you, has to log in again.
- It's all or nothing. If the file is damaged or something fails, nothing changes.

**If the database is gone completely** (for example, a new Neon database):
1. Put the new database's connection string in Render as `DATABASE_URL`. The site creates empty tables when it starts.
2. Sign up with your `ADMIN_SETUP_CODE` to get a temporary admin account.
3. Admin page → Restore from a backup. Then log in with your old account.

**From a computer instead** (needs Node.js):
```
npm install
DATABASE_URL="postgres://…" npm run backup                              # saves a backup file
DATABASE_URL="postgres://…" npm run restore -- xcution-backup-….json    # loads one (asks first)
```

## Code: going back to an earlier version

Every version pushed to GitHub is kept, and Render keeps every deploy.

- **Quickest:** Render → the xcution service → **Events** → pick an earlier deploy → **Rollback**.
- **Download any version:** GitHub → **Commits** → open a commit → **Browse files** → **Code → Download ZIP**.

Saved restore points:

| When | Version | Download |
|---|---|---|
| Dec 18, 2026, before the overnight update (calls, chat and post upgrades) | `c13c343` | [zip](https://github.com/YasuooMakeBaltica/Xcution_/archive/c13c343911655dd6d882de4f85d87c48f2e0f0df.zip) |
| Dec 19, 2026, after the overnight update (calls, chat and post upgrades, phone tab bar) | `07947fc` | [zip](https://github.com/YasuooMakeBaltica/Xcution_/archive/07947fc172eee61f9ca34f4e784194978805576d.zip) |

Going back to older code never deletes data. Newer tables and columns are simply ignored by older versions.
