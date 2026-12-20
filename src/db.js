const { Pool } = require('pg');
const config = require('./config');

const needsSsl = /sslmode=require|neon\.tech|render\.com/.test(config.databaseUrl);

// Neon's connection string ends in sslmode=require, which pg already treats as
// verify-full (checking the server's certificate) and warns about on every
// start. Saying verify-full outright keeps the same secure behaviour, minus the warning.
const connectionString = config.databaseUrl.replace(/([?&]sslmode=)(prefer|require|verify-ca)(?=&|$)/, '$1verify-full');

const pool = new Pool({
  connectionString,
  ssl: needsSsl ? { rejectUnauthorized: false } : undefined,
  max: 5,
});

const query = (text, params) => pool.query(text, params);

async function withTransaction(fn) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

async function migrate() {
  await query(`
    CREATE TABLE IF NOT EXISTS users (
      id            SERIAL PRIMARY KEY,
      username      TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      is_admin      BOOLEAN NOT NULL DEFAULT FALSE,
      created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE UNIQUE INDEX IF NOT EXISTS users_username_lower ON users (LOWER(username));

    CREATE TABLE IF NOT EXISTS invite_codes (
      id           SERIAL PRIMARY KEY,
      code         TEXT NOT NULL UNIQUE,
      note         TEXT NOT NULL DEFAULT '',
      grants_admin BOOLEAN NOT NULL DEFAULT FALSE,
      created_by   INTEGER REFERENCES users(id) ON DELETE SET NULL,
      created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      used_by      INTEGER REFERENCES users(id) ON DELETE SET NULL,
      used_at      TIMESTAMPTZ,
      revoked      BOOLEAN NOT NULL DEFAULT FALSE
    );

    CREATE TABLE IF NOT EXISTS posts (
      id         SERIAL PRIMARY KEY,
      user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      title      TEXT NOT NULL,
      body       TEXT NOT NULL DEFAULT '',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS posts_created ON posts (created_at DESC);

    CREATE TABLE IF NOT EXISTS media (
      id         SERIAL PRIMARY KEY,
      post_id    INTEGER NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
      kind       TEXT NOT NULL CHECK (kind IN ('image', 'video')),
      url        TEXT NOT NULL,
      storage_id TEXT NOT NULL,
      position   INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS media_post ON media (post_id);

    CREATE TABLE IF NOT EXISTS comments (
      id         SERIAL PRIMARY KEY,
      post_id    INTEGER NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
      user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      body       TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS comments_post ON comments (post_id, created_at);

    -- Ranks, profile pictures and bios
    ALTER TABLE users ADD COLUMN IF NOT EXISTS rank TEXT NOT NULL DEFAULT '';
    ALTER TABLE users ADD COLUMN IF NOT EXISTS bio TEXT NOT NULL DEFAULT '';
    ALTER TABLE users ADD COLUMN IF NOT EXISTS avatar_url TEXT;
    ALTER TABLE users ADD COLUMN IF NOT EXISTS avatar_storage_id TEXT;

    -- Pinned posts
    ALTER TABLE posts ADD COLUMN IF NOT EXISTS pinned_at TIMESTAMPTZ;
    CREATE INDEX IF NOT EXISTS posts_pinned ON posts (pinned_at DESC NULLS LAST, created_at DESC);

    -- Reactions
    CREATE TABLE IF NOT EXISTS reactions (
      post_id    INTEGER NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
      user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      emoji      TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (post_id, user_id, emoji)
    );

    -- Group chats. "public" (every member) and "admins" (admins only) exist
    -- once each; "group" chats are made by members and only their people see them.
    CREATE TABLE IF NOT EXISTS chats (
      id         SERIAL PRIMARY KEY,
      name       TEXT NOT NULL,
      kind       TEXT NOT NULL CHECK (kind IN ('public', 'admins', 'group')),
      owner_id   INTEGER REFERENCES users(id) ON DELETE SET NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE UNIQUE INDEX IF NOT EXISTS chats_fixed_kind ON chats (kind) WHERE kind <> 'group';

    CREATE TABLE IF NOT EXISTS chat_members (
      chat_id  INTEGER NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
      user_id  INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      added_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (chat_id, user_id)
    );
    CREATE INDEX IF NOT EXISTS chat_members_user ON chat_members (user_id);

    CREATE TABLE IF NOT EXISTS chat_messages (
      id         SERIAL PRIMARY KEY,
      chat_id    INTEGER NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
      user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      body       TEXT NOT NULL DEFAULT '',
      system     BOOLEAN NOT NULL DEFAULT FALSE, -- "Bob added Jim" style notes
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS chat_messages_chat ON chat_messages (chat_id, id);
    CREATE INDEX IF NOT EXISTS chat_messages_user ON chat_messages (user_id);

    CREATE TABLE IF NOT EXISTS chat_media (
      id         SERIAL PRIMARY KEY,
      message_id INTEGER NOT NULL REFERENCES chat_messages(id) ON DELETE CASCADE,
      kind       TEXT NOT NULL CHECK (kind IN ('image', 'video')),
      url        TEXT NOT NULL,
      storage_id TEXT NOT NULL,
      position   INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS chat_media_message ON chat_media (message_id);

    -- How far each member has read, for unread counts.
    CREATE TABLE IF NOT EXISTS chat_reads (
      chat_id      INTEGER NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
      user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      last_read_id INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (chat_id, user_id)
    );

    INSERT INTO chats (name, kind) VALUES ('Public', 'public'), ('Admins', 'admins') ON CONFLICT DO NOTHING;

    -- End-to-end encryption. Each chat passphrase gets a version; the server
    -- keeps only its salt and a scrambled check value, never the passphrase.
    ALTER TABLE chats ADD COLUMN IF NOT EXISTS key_version INTEGER;
    CREATE TABLE IF NOT EXISTS chat_keys (
      chat_id     INTEGER NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
      version     INTEGER NOT NULL,
      salt        TEXT NOT NULL,
      check_value TEXT NOT NULL,
      iterations  INTEGER NOT NULL,
      created_by  INTEGER REFERENCES users(id) ON DELETE SET NULL,
      created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (chat_id, version)
    );
    -- Messages with a key_version hold scrambled text; NULL means sent before the chat was locked.
    ALTER TABLE chat_messages ADD COLUMN IF NOT EXISTS key_version INTEGER;
    ALTER TABLE chat_media DROP CONSTRAINT IF EXISTS chat_media_kind_check;
    ALTER TABLE chat_media ADD CONSTRAINT chat_media_kind_check CHECK (kind IN ('image', 'video', 'enc'));

    -- Edited posts and comments say so.
    ALTER TABLE posts ADD COLUMN IF NOT EXISTS edited_at TIMESTAMPTZ;
    ALTER TABLE comments ADD COLUMN IF NOT EXISTS edited_at TIMESTAMPTZ;

    -- Chat replies point at the message they answer (it may be deleted later).
    ALTER TABLE chat_messages ADD COLUMN IF NOT EXISTS reply_to INTEGER;
    -- One emoji reaction per person per message, scrambled like the messages.
    CREATE TABLE IF NOT EXISTS chat_reactions (
      message_id  INTEGER NOT NULL REFERENCES chat_messages(id) ON DELETE CASCADE,
      user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      body        TEXT NOT NULL,
      key_version INTEGER NOT NULL,
      created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (message_id, user_id)
    );

    -- For admins: where each member signed up from and was last seen.
    ALTER TABLE users ADD COLUMN IF NOT EXISTS signup_ip TEXT;
    ALTER TABLE users ADD COLUMN IF NOT EXISTS last_ip TEXT;
    ALTER TABLE users ADD COLUMN IF NOT EXISTS last_seen_at TIMESTAMPTZ;
    -- Bans. "Forever" is stored as the year 9999. banned_by has no link to
    -- users on purpose, so backups load in any order.
    ALTER TABLE users ADD COLUMN IF NOT EXISTS banned_until TIMESTAMPTZ;
    ALTER TABLE users ADD COLUMN IF NOT EXISTS banned_at TIMESTAMPTZ;
    ALTER TABLE users ADD COLUMN IF NOT EXISTS banned_by INTEGER;
    ALTER TABLE users ADD COLUMN IF NOT EXISTS ban_reason TEXT NOT NULL DEFAULT '';
    -- Addresses nobody can sign up or log in from, usually part of a ban.
    CREATE TABLE IF NOT EXISTS ip_blocks (
      id         SERIAL PRIMARY KEY,
      ip         TEXT NOT NULL UNIQUE,
      user_id    INTEGER REFERENCES users(id) ON DELETE SET NULL,
      until      TIMESTAMPTZ NOT NULL,
      created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);
}

module.exports = { pool, query, withTransaction, migrate };
