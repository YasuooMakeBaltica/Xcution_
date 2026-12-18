// Chat data and permission rules, shared by the chat pages and the admin page.
const { query } = require('./db');
const storage = require('./storage');
const hub = require('./chat-hub');

const PAGE_SIZE = 50;
const GROUP_MINUTES = 5; // messages this close together from one person are grouped

// Who can open a chat: Public is everyone, Admins is admins, groups are their people.
const ACCESS_SQL = `(c.kind = 'public' OR (c.kind = 'admins' AND $2::boolean)
  OR EXISTS (SELECT 1 FROM chat_members cm WHERE cm.chat_id = c.id AND cm.user_id = $1))`;

async function findChat(id) {
  const { rows } = await query('SELECT * FROM chats WHERE id = $1', [id]);
  return rows[0] || null;
}

async function isMember(chatId, userId) {
  const { rowCount } = await query('SELECT 1 FROM chat_members WHERE chat_id = $1 AND user_id = $2', [chatId, userId]);
  return rowCount > 0;
}

async function canAccess(chat, user) {
  if (!chat || !user) return false;
  if (chat.kind === 'public') return true;
  if (chat.kind === 'admins') return user.is_admin;
  return isMember(chat.id, user.id);
}

// Group owners and site admins look after a group.
function canManage(chat, user) {
  return chat.kind === 'group' && (chat.owner_id === user.id || user.is_admin);
}

// Who sets or changes a chat's passphrase: admins for Public and Admins,
// the owner (or an admin in it) for a group.
function canSetKey(chat, user) {
  return chat.kind === 'group' ? canManage(chat, user) : user.is_admin;
}

// Every passphrase version of a chat: what browsers need to check a passphrase.
async function listKeys(chatId) {
  const { rows } = await query(
    'SELECT version AS v, salt, check_value AS "check", iterations AS it FROM chat_keys WHERE chat_id = $1 ORDER BY version',
    [chatId]);
  return rows;
}

function canDeleteMessage(chat, viewer, message) {
  if (message.system) return false;
  return message.user_id === viewer.id || viewer.is_admin || (chat.kind === 'group' && chat.owner_id === viewer.id);
}

// Each message comes with the one it replies to (r), if that still exists.
const MESSAGE_SELECT = `
  SELECT m.id, m.chat_id, m.user_id, m.body, m.system, m.key_version, m.created_at, m.reply_to,
    u.username, u.rank AS author_rank, u.avatar_url AS author_avatar, u.is_admin AS author_admin,
    r.id AS reply_id, r.body AS reply_body, r.key_version AS reply_kv, ru.username AS reply_username
  FROM chat_messages m JOIN users u ON u.id = m.user_id
  LEFT JOIN chat_messages r ON r.id = m.reply_to AND r.chat_id = m.chat_id AND NOT r.system
  LEFT JOIN users ru ON ru.id = r.user_id`;

// Adds pictures/videos and (scrambled) reactions to each message.
async function attachMedia(messages) {
  if (!messages.length) return messages;
  const ids = messages.map((m) => m.id);
  const [{ rows }, { rows: reactions }] = await Promise.all([
    query('SELECT * FROM chat_media WHERE message_id = ANY($1) ORDER BY position', [ids]),
    query(`SELECT cr.message_id, cr.user_id AS u, u.username AS n, cr.body AS b, cr.key_version AS kv
      FROM chat_reactions cr JOIN users u ON u.id = cr.user_id
      WHERE cr.message_id = ANY($1) ORDER BY cr.created_at`, [ids]),
  ]);
  for (const m of messages) {
    m.media = rows.filter((x) => x.message_id === m.id);
    m.reactions = reactions.filter((x) => x.message_id === m.id).map(({ u, n, b, kv }) => ({ u, n, b, kv }));
  }
  return messages;
}

// How far each person has read, for "Seen by". Only people who can open the chat.
async function readPositions(chat, people) {
  const allowed = new Set(people.map((p) => p.id));
  const { rows } = await query(`SELECT r.user_id AS u, u.username AS n, r.last_read_id AS r
    FROM chat_reads r JOIN users u ON u.id = r.user_id WHERE r.chat_id = $1`, [chat.id]);
  return rows.filter((row) => allowed.has(row.u));
}

// Marks messages that follow one from the same person a few minutes earlier,
// so the page can show them without repeating the name and picture.
function markGroups(messages) {
  messages.forEach((m, i) => {
    const prev = messages[i - 1];
    m.cont = Boolean(prev && !prev.system && !m.system && prev.user_id === m.user_id &&
      new Date(m.created_at) - new Date(prev.created_at) < GROUP_MINUTES * 60 * 1000);
  });
  return messages;
}

// The newest page of messages, or the page just before message `before`.
async function loadPage(chatId, before) {
  const params = [chatId, PAGE_SIZE + 1];
  let where = 'm.chat_id = $1';
  if (before) {
    params.push(before);
    where += ' AND m.id < $3';
  }
  const { rows } = await query(`${MESSAGE_SELECT} WHERE ${where} ORDER BY m.id DESC LIMIT $2`, params);
  const hasMore = rows.length > PAGE_SIZE;
  const messages = rows.slice(0, PAGE_SIZE).reverse();
  await attachMedia(messages);
  return { messages: markGroups(messages), hasMore };
}

async function loadAfter(chatId, afterId) {
  const { rows } = await query(`${MESSAGE_SELECT} WHERE m.chat_id = $1 AND m.id > $2 ORDER BY m.id LIMIT 200`, [chatId, afterId]);
  return attachMedia(rows);
}

async function loadMessage(id) {
  const { rows } = await query(`${MESSAGE_SELECT} WHERE m.id = $1`, [id]);
  return (await attachMedia(rows))[0] || null;
}

async function markRead(chatId, userId, upTo) {
  if (!upTo) return;
  await query(`
    INSERT INTO chat_reads (chat_id, user_id, last_read_id) VALUES ($1, $2, $3)
    ON CONFLICT (chat_id, user_id) DO UPDATE SET last_read_id = GREATEST(chat_reads.last_read_id, EXCLUDED.last_read_id)`,
  [chatId, userId, upTo]);
}

// Unread messages across every chat the member can open (capped at 100 so it stays cheap).
async function unreadTotal(user) {
  const { rows } = await query(`
    SELECT COUNT(*)::int AS n FROM (
      SELECT 1 FROM chat_messages m
      JOIN chats c ON c.id = m.chat_id
      LEFT JOIN chat_reads r ON r.chat_id = m.chat_id AND r.user_id = $1
      WHERE m.user_id <> $1 AND m.id > COALESCE(r.last_read_id, 0) AND ${ACCESS_SQL}
      LIMIT 100
    ) s`, [user.id, user.is_admin]);
  return rows[0].n;
}

async function listChats(user) {
  const { rows } = await query(`
    SELECT c.id, c.name, c.kind, c.owner_id, c.created_at,
      (SELECT COUNT(*)::int FROM chat_members cm WHERE cm.chat_id = c.id) AS member_count,
      lm.body AS last_body, lm.system AS last_system, lm.key_version AS last_encrypted, lm.created_at AS last_at, lm.media_count,
      lu.username AS last_user, lm.user_id AS last_user_id,
      (SELECT COUNT(*)::int FROM (
        SELECT 1 FROM chat_messages x
        WHERE x.chat_id = c.id AND x.user_id <> $1 AND x.id > COALESCE(r.last_read_id, 0) LIMIT 100
      ) s) AS unread
    FROM chats c
    LEFT JOIN chat_reads r ON r.chat_id = c.id AND r.user_id = $1
    LEFT JOIN LATERAL (
      SELECT m.body, m.system, m.key_version, m.created_at, m.user_id,
        (SELECT COUNT(*)::int FROM chat_media md WHERE md.message_id = m.id) AS media_count
      FROM chat_messages m WHERE m.chat_id = c.id ORDER BY m.id DESC LIMIT 1
    ) lm ON TRUE
    LEFT JOIN users lu ON lu.id = lm.user_id
    WHERE ${ACCESS_SQL}
    ORDER BY CASE c.kind WHEN 'public' THEN 0 WHEN 'admins' THEN 1 ELSE 2 END,
      COALESCE(lm.created_at, c.created_at) DESC`, [user.id, user.is_admin]);
  return rows;
}

// The people in a chat, for the people panel.
async function listPeople(chat) {
  const base = 'SELECT u.id, u.username, u.rank, u.is_admin, u.avatar_url FROM users u';
  if (chat.kind === 'public') return (await query(`${base} ORDER BY LOWER(u.username)`)).rows;
  if (chat.kind === 'admins') return (await query(`${base} WHERE u.is_admin ORDER BY LOWER(u.username)`)).rows;
  const { rows } = await query(`${base} JOIN chat_members cm ON cm.user_id = u.id
    WHERE cm.chat_id = $1 ORDER BY cm.added_at, u.id`, [chat.id]);
  return rows;
}

async function addSystemNote(chatId, userId, text) {
  const { rows } = await query(
    'INSERT INTO chat_messages (chat_id, user_id, body, system) VALUES ($1, $2, $3, TRUE) RETURNING id',
    [chatId, userId, text]);
  return rows[0].id;
}

async function removeMessageFiles(whereSql, params) {
  const { rows } = await query(`SELECT md.storage_id FROM chat_media md
    JOIN chat_messages m ON m.id = md.message_id WHERE ${whereSql}`, params);
  await Promise.all(rows.map((r) => storage.remove(r.storage_id)));
}

async function deleteChat(chatId, reason) {
  await removeMessageFiles('m.chat_id = $1', [chatId]);
  await query('DELETE FROM chats WHERE id = $1', [chatId]);
  hub.kick(chatId, null, reason);
}

// Someone left or was taken out of a group. Hands the group to the
// longest-standing member if they owned it, or deletes it once nobody is left.
async function afterMemberGone(chat, userId) {
  hub.kick(chat.id, userId, 'You are no longer in this group.');
  const { rows } = await query('SELECT user_id FROM chat_members WHERE chat_id = $1 ORDER BY added_at, user_id LIMIT 1', [chat.id]);
  if (!rows[0]) {
    await deleteChat(chat.id, 'This group was deleted.');
    return { deleted: true };
  }
  if (chat.owner_id === userId || chat.owner_id === null) {
    await query('UPDATE chats SET owner_id = $1 WHERE id = $2', [rows[0].user_id, chat.id]);
  }
  return { deleted: false };
}

// Called before an admin removes a member from the site.
async function cleanUpForRemovedUser(userId) {
  await removeMessageFiles('m.user_id = $1', [userId]);
  const { rows: owned } = await query("SELECT * FROM chats WHERE kind = 'group' AND owner_id = $1", [userId]);
  await query('DELETE FROM chat_members WHERE user_id = $1', [userId]);
  for (const chat of owned) await afterMemberGone(chat, userId);
  hub.kickEverywhere(userId, 'Your account was removed.');
}

async function adminsChatId() {
  const { rows } = await query("SELECT id FROM chats WHERE kind = 'admins'");
  return rows[0] && rows[0].id;
}

module.exports = {
  PAGE_SIZE, ACCESS_SQL, findChat, isMember, canAccess, canManage, canSetKey, listKeys, canDeleteMessage,
  loadPage, loadAfter, loadMessage, markRead, readPositions, unreadTotal, listChats, listPeople,
  addSystemNote, removeMessageFiles, deleteChat, afterMemberGone, cleanUpForRemovedUser, adminsChatId,
};
