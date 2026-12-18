const express = require('express');
const { query, withTransaction } = require('../db');
const config = require('../config');
const storage = require('../storage');
const chats = require('../chats');
const hub = require('../chat-hub');
const calls = require('../calls');
const { flash, requireLogin, csrfValid, rateLimit } = require('../middleware');
const { uploader, cleanupTemp } = require('../uploads');

const router = express.Router();
router.use('/chats', requireLogin);

const uploadChatMedia = uploader({ field: 'media', maxFiles: config.maxFilesPerMessage, encrypted: true });
const MAX_ENVELOPE = 8000; // 2,000 characters of text, scrambled and base64-encoded
const MAX_NAME = 40;
const MAX_OWNED_GROUPS = 30;

// Whole positive numbers only, so odd input never reaches the database.
function toId(value) {
  const n = /^\d{1,10}$/.test(String(value)) ? Number(value) : 0;
  return n > 0 && n <= 2147483647 ? n : null;
}

function idList(value) {
  return [...new Set([].concat(value || []).map(toId).filter(Boolean))].slice(0, 200);
}

// A scrambled value from the browser: {"iv": base64 (12 bytes), "ct": base64}.
function cleanEnvelope(value, maxLength) {
  try {
    const data = JSON.parse(String(value || ''));
    const b64 = /^[A-Za-z0-9+/]+={0,2}$/;
    if (typeof data.iv !== 'string' || !/^[A-Za-z0-9+/]{16}$/.test(data.iv)) return null;
    if (typeof data.ct !== 'string' || !b64.test(data.ct) || data.ct.length > maxLength) return null;
    return JSON.stringify({ iv: data.iv, ct: data.ct });
  } catch {
    return null;
  }
}

// The random id a page makes for itself (see chat-hub.js).
function cleanTab(value) {
  return /^[A-Za-z0-9_-]{8,64}$/.test(String(value || '')) ? String(value) : '';
}

function cleanName(value) {
  return String(value || '').trim().replace(/\s+/g, ' ').slice(0, MAX_NAME);
}

function wantsJson(req) {
  return (req.get('accept') || '').includes('application/json');
}

function notFound(req, res) {
  if (wantsJson(req)) return res.status(404).json({ error: "That chat doesn't exist or you're not in it." });
  res.status(404).render('error', { title: 'Not found', message: "That chat doesn't exist or you're not in it." });
}

function forbidden(req, res, message) {
  if (wantsJson(req)) return res.status(403).json({ error: message });
  res.status(403).render('error', { title: 'Not allowed', message });
}

// The chat in the URL, if this member may open it.
async function chatFor(req) {
  const id = toId(req.params.id);
  const chat = id && (await chats.findChat(id));
  return chat && (await chats.canAccess(chat, req.user)) ? chat : null;
}

function render(app, view, locals) {
  return new Promise((resolve, reject) => {
    app.render(view, locals, (err, html) => (err ? reject(err) : resolve(html)));
  });
}

function renderMessage(app, m, chatId, canDelete, csrf) {
  return render(app, 'partials/chat-message', { m, chatId, canDelete, csrf });
}

// Pushes a new message to everyone who has the chat open.
async function broadcast(app, chat, message) {
  const [html, modHtml] = await Promise.all([
    renderMessage(app, message, chat.id, false, ''),
    renderMessage(app, message, chat.id, true, hub.CSRF_SLOT),
  ]);
  hub.publishMessage(chat.id, {
    id: message.id, html, modHtml,
    canDelete: (viewer) => chats.canDeleteMessage(chat, { id: viewer.userId, is_admin: viewer.isAdmin }, message),
  });
}

async function note(app, chat, userId, text) {
  const id = await chats.addSystemNote(chat.id, userId, text);
  await broadcast(app, chat, await chats.loadMessage(id));
}

function namesText(names) {
  if (names.length <= 1) return names.join('');
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

// Small per-member limits so nobody can flood a chat or the chat list.
const sendLimit = rateLimit({ max: 12, windowMs: 10 * 1000 });
const groupLimit = rateLimit({ max: 10, windowMs: 60 * 60 * 1000 });
const reactLimit = rateLimit({ max: 30, windowMs: 10 * 1000 });
const typingLimit = rateLimit({ max: 8, windowMs: 10 * 1000 });
const callLimit = rateLimit({ max: 20, windowMs: 60 * 1000 });
const signalLimit = rateLimit({ max: 80, windowMs: 10 * 1000 });

// Lets everyone with the chat open know how far someone has read ("Seen by").
function publishSeen(chat, user, upTo) {
  if (upTo) hub.publish(chat.id, 'seen', { u: user.id, n: user.username, r: upTo }, user.id);
}

function describeChat(chat, count) {
  if (chat.kind === 'public') return `Everyone · ${count} member${count === 1 ? '' : 's'}`;
  if (chat.kind === 'admins') return `Admins only · ${count}`;
  return `${count} member${count === 1 ? '' : 's'}`;
}

// ---------- Pages ----------

router.get('/chats', async (req, res) => {
  const list = await chats.listChats(req.user);
  for (const c of list) {
    c.subtitle = { public: 'Everyone', admins: 'Admins only' }[c.kind] ||
      `${c.member_count} member${c.member_count === 1 ? '' : 's'}`;
    if (c.last_at) {
      const who = c.last_user_id === req.user.id ? 'You' : c.last_user;
      if (c.last_system) c.preview = `${who} ${c.last_body}`;
      else if (c.last_encrypted) c.preview = `${who}: Encrypted message`;
      else c.preview = `${who}: ${c.last_body || (c.media_count > 1 ? `${c.media_count} files` : 'Sent a file')}`;
    }
    const call = calls.get(c.id);
    c.inCall = call ? call.people.size : 0;
  }
  res.render('chats', { title: 'Chats', chats: list });
});

router.get('/chats/new', async (req, res) => {
  const { rows: members } = await query(
    'SELECT id, username, rank, avatar_url FROM users WHERE id <> $1 ORDER BY LOWER(username)', [req.user.id]);
  res.render('new-chat', { title: 'New group', members, form: { name: '', members: [] } });
});

router.post('/chats', async (req, res) => {
  const name = cleanName(req.body.name);
  const picked = idList(req.body.members).filter((id) => id !== req.user.id);
  const fail = async (message) => {
    const { rows: members } = await query(
      'SELECT id, username, rank, avatar_url FROM users WHERE id <> $1 ORDER BY LOWER(username)', [req.user.id]);
    res.status(400).render('new-chat', { title: 'New group', members, form: { name, members: picked }, error: message });
  };
  if (!name) return fail('Give the group a name.');
  const { rows: people } = await query('SELECT id, username FROM users WHERE id = ANY($1) ORDER BY LOWER(username)', [picked]);
  if (!people.length) return fail('Pick at least one person to add.');
  const { rows: [{ n: owned }] } = await query("SELECT COUNT(*)::int AS n FROM chats WHERE kind = 'group' AND owner_id = $1", [req.user.id]);
  if (owned >= MAX_OWNED_GROUPS) return fail(`You already run ${owned} groups. Delete one before making another.`);
  if (groupLimit.hit(req.user.id)) return fail("You've made a lot of groups in the last hour. Try again later.");

  const chatId = await withTransaction(async (db) => {
    const { rows: [chat] } = await db.query(
      "INSERT INTO chats (name, kind, owner_id) VALUES ($1, 'group', $2) RETURNING id", [name, req.user.id]);
    await db.query('INSERT INTO chat_members (chat_id, user_id) VALUES ($1, $2)', [chat.id, req.user.id]);
    for (const p of people) await db.query('INSERT INTO chat_members (chat_id, user_id) VALUES ($1, $2)', [chat.id, p.id]);
    const { rows: [msg] } = await db.query(
      'INSERT INTO chat_messages (chat_id, user_id, body, system) VALUES ($1, $2, $3, TRUE) RETURNING id',
      [chat.id, req.user.id, `started the group with ${namesText(people.map((p) => p.username))}`]);
    await db.query('INSERT INTO chat_reads (chat_id, user_id, last_read_id) VALUES ($1, $2, $3)', [chat.id, req.user.id, msg.id]);
    return chat.id;
  });
  res.redirect(`/chats/${chatId}`);
});

router.get('/chats/:id', async (req, res) => {
  const chat = await chatFor(req);
  if (!chat) return notFound(req, res);
  const before = toId(req.query.before);
  const { messages, hasMore } = await chats.loadPage(chat.id, before);
  for (const m of messages) m.canDelete = chats.canDeleteMessage(chat, req.user, m);

  // "Load older" asks for the page before the first message it has.
  if (wantsJson(req)) {
    const html = await render(req.app, 'partials/chat-messages', { messages, chatId: chat.id, csrf: res.locals.csrf });
    return res.json({ html, hasMore, firstId: messages.length ? messages[0].id : null });
  }

  if (!before && messages.length) {
    const newest = messages[messages.length - 1].id;
    await chats.markRead(chat.id, req.user.id, newest);
    publishSeen(chat, req.user, newest);
    res.locals.unreadChats = await chats.unreadTotal(req.user);
  }
  const people = await chats.listPeople(chat);
  const seen = await chats.readPositions(chat, people);
  let addable = [];
  if (chat.kind === 'group') {
    ({ rows: addable } = await query(
      `SELECT id, username, rank, avatar_url FROM users
       WHERE id NOT IN (SELECT user_id FROM chat_members WHERE chat_id = $1) ORDER BY LOWER(username)`, [chat.id]));
  }
  const { rows: [{ n: plainCount }] } = await query(
    'SELECT COUNT(*)::int AS n FROM chat_messages WHERE chat_id = $1 AND key_version IS NULL AND NOT system', [chat.id]);
  res.render('chat', {
    title: chat.name, chat, messages, hasMore, before, people, addable, plainCount, seen,
    subtitle: describeChat(chat, people.length),
    canManage: chats.canManage(chat, req.user),
    canSetKey: chats.canSetKey(chat, req.user),
    keys: await chats.listKeys(chat.id),
    call: calls.summary(calls.get(chat.id)),
    maxFiles: config.maxFilesPerMessage,
    maxFileMb: config.maxEncryptedBytes / 1024 / 1024,
  });
});

// Live updates for an open chat page (Server-Sent Events).
router.get('/chats/:id/stream', async (req, res) => {
  const chat = await chatFor(req);
  if (!chat) return res.status(404).end();
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.write('retry: 3000\n\n');
  const csrf = req.session.csrf;
  const tab = cleanTab(req.query.tab);
  const stop = hub.join(chat.id, { res, userId: req.user.id, isAdmin: req.user.is_admin, csrf, sid: req.sessionID, tab });
  req.on('close', stop);
  calls.reconnected(chat.id, req.user.id, tab);
  hub.send(res, 'call', calls.summary(calls.get(chat.id)));
  for (const r of calls.ringsFor(req.user.id)) hub.send(res, 'ring', r);

  // Catch up on anything sent since the page loaded, or since the connection dropped.
  const since = req.get('last-event-id') !== undefined ? req.get('last-event-id') : req.query.after;
  if (since === undefined || (since !== '0' && !toId(since))) return;
  for (const m of await chats.loadAfter(chat.id, toId(since) || 0)) {
    if (res.writableEnded) return;
    const html = await renderMessage(req.app, m, chat.id, chats.canDeleteMessage(chat, req.user, m), csrf);
    hub.send(res, 'msg', { id: m.id, html }, m.id);
  }
});

// ---------- Messages ----------

router.post('/chats/:id/messages', uploadChatMedia, async (req, res) => {
  const files = req.uploadedFiles;
  const json = wantsJson(req);
  const fail = async (status, message) => {
    await cleanupTemp(files);
    if (json) return res.status(status).json({ error: message });
    flash(req, 'error', message);
    res.redirect(`/chats/${toId(req.params.id) || ''}`);
  };
  if (!csrfValid(req)) return fail(403, 'This page expired. Refresh it and try again.');
  const chat = await chatFor(req);
  if (!chat) {
    await cleanupTemp(files);
    return notFound(req, res);
  }
  if (req.uploadError) return fail(400, req.uploadError);
  // Every chat is end-to-end encrypted: the browser sends scrambled text and files only.
  if (!chat.key_version) return fail(400, "This chat doesn't have a passphrase yet, so nothing can be sent.");
  if (toId(req.body.key_version) !== chat.key_version) {
    return fail(409, 'The chat passphrase was changed. Refresh the page and enter the new one.');
  }
  const body = cleanEnvelope(req.body.body, MAX_ENVELOPE);
  if (!body) return fail(400, 'Messages have to be encrypted in the browser before sending.');
  if (files.some((f) => storage.kindOf(f.mimetype) !== 'enc')) return fail(400, 'Files have to be encrypted in the browser before sending.');
  if (files.some((f) => f.size > config.maxEncryptedBytes)) {
    return fail(400, `Files in encrypted chats can be up to ${config.maxEncryptedBytes / 1024 / 1024} MB each.`);
  }
  if (sendLimit.hit(req.user.id)) return fail(429, "You're sending messages too fast. Wait a few seconds.");
  // A reply must point at a message in this same chat; otherwise it's sent as a normal message.
  let replyTo = toId(req.body.reply_to);
  if (replyTo) {
    const { rowCount } = await query('SELECT 1 FROM chat_messages WHERE id = $1 AND chat_id = $2 AND NOT system', [replyTo, chat.id]);
    if (!rowCount) replyTo = null;
  }

  const saved = [];
  try {
    for (const file of files) saved.push(await storage.save(file, { chat: true }));
  } catch (err) {
    console.error('Chat upload failed:', err);
    await Promise.all(saved.map((s) => storage.remove(s.storageId)));
    return fail(502, 'Could not upload your files. Please try again.');
  } finally {
    await cleanupTemp(files);
  }

  const messageId = await withTransaction(async (db) => {
    const { rows: [m] } = await db.query(
      'INSERT INTO chat_messages (chat_id, user_id, body, key_version, reply_to) VALUES ($1, $2, $3, $4, $5) RETURNING id',
      [chat.id, req.user.id, body, chat.key_version, replyTo]);
    for (const [i, s] of saved.entries()) {
      await db.query('INSERT INTO chat_media (message_id, kind, url, storage_id, position) VALUES ($1, $2, $3, $4, $5)',
        [m.id, s.kind, s.url, s.storageId, i]);
    }
    return m.id;
  });
  await chats.markRead(chat.id, req.user.id, messageId);
  const message = await chats.loadMessage(messageId);
  await broadcast(req.app, chat, message);

  if (!json) return res.redirect(`/chats/${chat.id}`);
  res.json({ id: messageId, html: await renderMessage(req.app, message, chat.id, true, res.locals.csrf) });
});

router.post('/chats/:id/messages/:mid/delete', async (req, res) => {
  const chat = await chatFor(req);
  if (!chat) return notFound(req, res);
  const mid = toId(req.params.mid);
  const { rows: [m] } = await query('SELECT id, user_id, system FROM chat_messages WHERE id = $1 AND chat_id = $2', [mid, chat.id]);
  if (m) {
    if (!chats.canDeleteMessage(chat, req.user, m)) return forbidden(req, res, "You can't delete someone else's message.");
    await chats.removeMessageFiles('m.id = $1', [m.id]);
    await query('DELETE FROM chat_messages WHERE id = $1', [m.id]);
    hub.publish(chat.id, 'delete', { id: m.id });
  }
  if (wantsJson(req)) return res.json({ ok: true, id: mid });
  res.redirect(`/chats/${chat.id}`);
});

// The page calls this while it's open and new messages arrive.
router.post('/chats/:id/read', async (req, res) => {
  const chat = await chatFor(req);
  if (!chat) return notFound(req, res);
  const upTo = toId(req.body.upTo);
  if (upTo) {
    const { rows: [{ max }] } = await query('SELECT COALESCE(MAX(id), 0) AS max FROM chat_messages WHERE chat_id = $1', [chat.id]);
    await chats.markRead(chat.id, req.user.id, Math.min(upTo, max));
    publishSeen(chat, req.user, Math.min(upTo, max));
  }
  res.status(204).end();
});

// Emoji reactions. The browser scrambles the emoji (together with the message
// id, so it can't be moved to another message); remove=1 takes it away.
router.post('/chats/:id/messages/:mid/react', async (req, res) => {
  const chat = await chatFor(req);
  if (!chat) return notFound(req, res);
  const mid = toId(req.params.mid);
  const { rows: [m] } = await query('SELECT id FROM chat_messages WHERE id = $1 AND chat_id = $2 AND NOT system', [mid, chat.id]);
  if (!m) return res.status(404).json({ error: 'That message is gone.' });
  if (reactLimit.hit(req.user.id)) return res.status(429).json({ error: "You're reacting too fast. Wait a few seconds." });
  if (req.body.remove === '1') {
    await query('DELETE FROM chat_reactions WHERE message_id = $1 AND user_id = $2', [m.id, req.user.id]);
    hub.publish(chat.id, 'react', { id: m.id, u: req.user.id, removed: true });
    return res.json({ ok: true });
  }
  if (!chat.key_version || toId(req.body.key_version) !== chat.key_version) {
    return res.status(409).json({ error: 'The chat passphrase was changed. Refresh the page and enter the new one.' });
  }
  const body = cleanEnvelope(req.body.body, 200);
  if (!body) return res.status(400).json({ error: 'Reactions have to be encrypted in the browser.' });
  await query(`INSERT INTO chat_reactions (message_id, user_id, body, key_version) VALUES ($1, $2, $3, $4)
    ON CONFLICT (message_id, user_id) DO UPDATE SET body = EXCLUDED.body, key_version = EXCLUDED.key_version, created_at = NOW()`,
  [m.id, req.user.id, body, chat.key_version]);
  hub.publish(chat.id, 'react', { id: m.id, u: req.user.id, n: req.user.username, b: body, kv: chat.key_version });
  res.json({ ok: true });
});

// "Rook is typing…": passed on to the others with the chat open, never stored.
router.post('/chats/:id/typing', async (req, res) => {
  const chat = await chatFor(req);
  if (!chat) return notFound(req, res);
  if (!typingLimit.hit(req.user.id)) hub.publish(chat.id, 'typing', { u: req.user.id, n: req.user.username }, req.user.id);
  res.status(204).end();
});

// ---------- Calls ----------
// See calls.js. Pages that aren't a chat open /events to hear a call ringing;
// open chat pages hear it on their own stream.

router.get('/events', requireLogin, (req, res) => {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.write('retry: 5000\n\n');
  const stop = hub.join(hub.SITE, {
    res, userId: req.user.id, isAdmin: req.user.is_admin, csrf: '', sid: req.sessionID, tab: cleanTab(req.query.tab),
  });
  req.on('close', stop);
  for (const r of calls.ringsFor(req.user.id)) hub.send(res, 'ring', r);
});

function lasted(ms) {
  const m = Math.round(ms / 60000);
  if (m < 1) return 'ended the call';
  if (m < 60) return `ended the call after ${m} minute${m === 1 ? '' : 's'}`;
  return `ended the call after ${Math.floor(m / 60)} h ${m % 60} min`;
}

// Everyone who can open the chat, except `exceptId`: who a new call rings.
async function ringList(chat, exceptId) {
  let sql = 'SELECT id FROM users WHERE id <> $1';
  const params = [exceptId];
  if (chat.kind === 'admins') sql += ' AND is_admin';
  if (chat.kind === 'group') {
    sql += ' AND id IN (SELECT user_id FROM chat_members WHERE chat_id = $2)';
    params.push(chat.id);
  }
  const { rows } = await query(sql, params);
  return rows.map((r) => r.id);
}

router.post('/chats/:id/call/join', async (req, res) => {
  const chat = await chatFor(req);
  if (!chat) return notFound(req, res);
  if (callLimit.hit(req.user.id)) return res.status(429).json({ error: 'Too many tries. Wait a minute.' });
  const tab = cleanTab(req.body.tab);
  if (!hub.hasTab(chat.id, req.user.id, tab)) {
    return res.status(409).json({ error: 'Lost the connection to the chat. Refresh the page and try again.' });
  }
  if (!chat.key_version) {
    return res.status(409).json({ error: 'Lock the chat with a passphrase first: calls are encrypted with it.' });
  }
  const app = req.app;
  const result = calls.join(chat, req.user, tab, {
    cam: req.body.video === '1',
    // "Rook ended the call after 12 minutes", unless the chat or Rook was deleted meanwhile.
    onEnd: async (lastUserId, ms) => {
      const still = await chats.findChat(chat.id);
      const { rowCount } = await query('SELECT 1 FROM users WHERE id = $1', [lastUserId]);
      if (still && rowCount) await note(app, still, lastUserId, lasted(ms));
    },
  });
  if (result.error) {
    return res.status(409).json({ error: `This call is full (${calls.MAX_PEOPLE} people at most).` });
  }
  if (result.started) {
    calls.ring(result.call, await ringList(chat, req.user.id));
    await note(app, chat, req.user.id, req.body.video === '1' ? 'started a video call' : 'started a call');
  }
  res.json({ call: calls.summary(result.call), iceServers: config.iceServers });
});

// Also sent by the page as it closes (navigator.sendBeacon).
router.post('/chats/:id/call/leave', (req, res) => {
  const id = toId(req.params.id);
  if (id) calls.leave(id, req.user.id, cleanTab(req.body.tab));
  res.status(204).end();
});

router.post('/chats/:id/call/decline', async (req, res) => {
  const chat = await chatFor(req);
  if (!chat) return notFound(req, res);
  calls.decline(chat.id, req.user);
  res.status(204).end();
});

// Microphone and camera on or off, so the others can show it.
router.post('/chats/:id/call/state', (req, res) => {
  const id = toId(req.params.id);
  if (signalLimit.hit(req.user.id)) return res.status(429).json({ error: 'Slow down a little.' });
  const ok = id && calls.setState(id, req.user.id, cleanTab(req.body.tab), { mic: req.body.mic === '1', cam: req.body.cam === '1' });
  res.status(ok ? 204 : 409).end();
});

// Passes an encrypted setup message to one other person in the call.
router.post('/chats/:id/call/signal', async (req, res) => {
  const chat = await chatFor(req);
  if (!chat) return notFound(req, res);
  if (signalLimit.hit(req.user.id)) return res.status(429).json({ error: 'Slow down a little.' });
  if (!calls.participant(chat.id, req.user.id, cleanTab(req.body.tab))) {
    return res.status(409).json({ error: "You're not in this call." });
  }
  const to = calls.participant(chat.id, toId(req.body.to));
  if (!to || to.u === req.user.id) return res.status(404).json({ error: "They're not in this call." });
  if (!chat.key_version || toId(req.body.kv) !== chat.key_version) {
    return res.status(409).json({ error: 'The chat passphrase was changed. Refresh the page and enter the new one.' });
  }
  const body = cleanEnvelope(req.body.body, 60000);
  if (!body) return res.status(400).json({ error: 'Call setup has to be encrypted in the browser.' });
  hub.sendToTab(chat.id, to.u, to.tab, 'signal', { from: req.user.id, kv: chat.key_version, body });
  res.status(204).end();
});

// ---------- Passphrases ----------

// Sets the first passphrase, or replaces it. The browser sends the salt and a
// scrambled check value; the passphrase itself never reaches the server.
router.post('/chats/:id/key', async (req, res) => {
  const chat = await chatFor(req);
  if (!chat) return notFound(req, res);
  if (!chats.canSetKey(chat, req.user)) {
    return forbidden(req, res, chat.kind === 'group'
      ? 'Only the group owner or an admin can set the passphrase.'
      : 'Only admins can set the passphrase for this chat.');
  }
  const salt = String(req.body.salt || '');
  const check = cleanEnvelope(req.body.check, 200);
  const iterations = Number(req.body.iterations);
  if (!/^[A-Za-z0-9+/]{22}==$/.test(salt) || !check || !Number.isInteger(iterations) || iterations < 100000 || iterations > 5000000) {
    return res.status(400).json({ error: 'That passphrase setup was not valid. Refresh and try again.' });
  }
  const version = await withTransaction(async (db) => {
    await db.query('SELECT 1 FROM chats WHERE id = $1 FOR UPDATE', [chat.id]);
    const { rows: [{ v }] } = await db.query('SELECT COALESCE(MAX(version), 0) + 1 AS v FROM chat_keys WHERE chat_id = $1', [chat.id]);
    await db.query('INSERT INTO chat_keys (chat_id, version, salt, check_value, iterations, created_by) VALUES ($1, $2, $3, $4, $5, $6)',
      [chat.id, v, salt, check, iterations, req.user.id]);
    await db.query('UPDATE chats SET key_version = $1 WHERE id = $2', [v, chat.id]);
    return v;
  });
  chat.key_version = version;
  hub.publish(chat.id, 'key', { v: version, salt, check, it: iterations });

  // Optionally delete messages sent before the chat was locked.
  if (req.body.wipe === '1') {
    const { rows: plain } = await query(
      'SELECT id FROM chat_messages WHERE chat_id = $1 AND key_version IS NULL AND NOT system', [chat.id]);
    if (plain.length) {
      const ids = plain.map((r) => r.id);
      await chats.removeMessageFiles('m.id = ANY($1)', [ids]);
      await query('DELETE FROM chat_messages WHERE id = ANY($1)', [ids]);
      for (const id of ids) hub.publish(chat.id, 'delete', { id });
    }
  }
  await note(req.app, chat, req.user.id, version === 1 ? 'locked the chat with a passphrase' : 'changed the chat passphrase');
  res.json({ version });
});

// ---------- Group settings ----------

async function groupFor(req, res) {
  const chat = await chatFor(req);
  if (!chat) {
    notFound(req, res);
    return null;
  }
  if (chat.kind !== 'group') {
    forbidden(req, res, 'Only group chats have these settings.');
    return null;
  }
  return chat;
}

router.post('/chats/:id/members', async (req, res) => {
  const chat = await groupFor(req, res);
  if (!chat) return;
  const ids = idList(req.body.members);
  const { rows: added } = await query(`
    INSERT INTO chat_members (chat_id, user_id)
    SELECT $1, u.id FROM users u WHERE u.id = ANY($2)
    ON CONFLICT DO NOTHING RETURNING user_id`, [chat.id, ids]);
  if (!added.length) {
    flash(req, 'error', 'Pick someone to add.');
    return res.redirect(`/chats/${chat.id}`);
  }
  const { rows: names } = await query('SELECT username FROM users WHERE id = ANY($1) ORDER BY LOWER(username)',
    [added.map((a) => a.user_id)]);
  await note(req.app, chat, req.user.id, `added ${namesText(names.map((n) => n.username))}`);
  res.redirect(`/chats/${chat.id}`);
});

router.post('/chats/:id/members/:uid/remove', async (req, res) => {
  const chat = await groupFor(req, res);
  if (!chat) return;
  const uid = toId(req.params.uid);
  if (!chats.canManage(chat, req.user)) return forbidden(req, res, 'Only the group owner or an admin can remove people.');
  if (uid === chat.owner_id) return forbidden(req, res, "The group owner can't be removed.");
  if (uid === req.user.id) return forbidden(req, res, 'Use "Leave group" to leave.');
  const { rows: [gone] } = await query(`
    DELETE FROM chat_members cm USING users u
    WHERE cm.chat_id = $1 AND cm.user_id = $2 AND u.id = cm.user_id RETURNING u.username`, [chat.id, uid]);
  if (gone) {
    await note(req.app, chat, req.user.id, `removed ${gone.username}`);
    await chats.afterMemberGone(chat, uid);
  }
  res.redirect(`/chats/${chat.id}`);
});

router.post('/chats/:id/leave', async (req, res) => {
  const chat = await groupFor(req, res);
  if (!chat) return;
  await note(req.app, chat, req.user.id, 'left the group');
  await query('DELETE FROM chat_members WHERE chat_id = $1 AND user_id = $2', [chat.id, req.user.id]);
  await chats.afterMemberGone(chat, req.user.id);
  flash(req, 'success', `You left ${chat.name}.`);
  res.redirect('/chats');
});

router.post('/chats/:id/rename', async (req, res) => {
  const chat = await groupFor(req, res);
  if (!chat) return;
  if (!chats.canManage(chat, req.user)) return forbidden(req, res, 'Only the group owner or an admin can rename it.');
  const name = cleanName(req.body.name);
  if (!name) {
    flash(req, 'error', 'Group names need at least one character.');
    return res.redirect(`/chats/${chat.id}`);
  }
  if (name !== chat.name) {
    await query('UPDATE chats SET name = $1 WHERE id = $2', [name, chat.id]);
    await note(req.app, chat, req.user.id, `renamed the group to "${name}"`);
  }
  res.redirect(`/chats/${chat.id}`);
});

router.post('/chats/:id/delete', async (req, res) => {
  const chat = await groupFor(req, res);
  if (!chat) return;
  if (!chats.canManage(chat, req.user)) return forbidden(req, res, 'Only the group owner or an admin can delete it.');
  await chats.deleteChat(chat.id, 'This group was deleted.');
  flash(req, 'success', `Deleted ${chat.name}.`);
  res.redirect('/chats');
});

module.exports = router;
