// Keeps track of open chat pages (Server-Sent Events streams) and pushes new
// messages to them. Everything lives in this one process, which is all the
// Render free plan runs.

const CSRF_SLOT = '__XC_CSRF__';
const MAX_STREAMS_PER_MEMBER = 12; // open chat tabs per member; the oldest closes first
const streams = new Map(); // chatId -> Set of viewers
let joined = 0;

// viewer: { res, userId, isAdmin, csrf, sid }
function join(chatId, viewer) {
  viewer.order = ++joined;
  const mine = everyViewer().filter((v) => v.viewer.userId === viewer.userId);
  if (mine.length >= MAX_STREAMS_PER_MEMBER) {
    const oldest = mine.reduce((a, b) => (a.viewer.order < b.viewer.order ? a : b));
    close(oldest.chatId, oldest.viewer, 'This chat is open in too many tabs.');
  }
  if (!streams.has(chatId)) streams.set(chatId, new Set());
  streams.get(chatId).add(viewer);
  return () => leave(chatId, viewer);
}

function leave(chatId, viewer) {
  const set = streams.get(chatId);
  if (!set) return;
  set.delete(viewer);
  if (!set.size) streams.delete(chatId);
}

function everyViewer() {
  const out = [];
  for (const [chatId, set] of streams) for (const viewer of set) out.push({ chatId, viewer });
  return out;
}

function send(res, event, data, id) {
  res.write(`event: ${event}\n${id ? `id: ${id}\n` : ''}data: ${JSON.stringify(data)}\n\n`);
}

// A new message, rendered twice: plain, and with moderation controls.
// canDelete(viewer) picks the version each person gets.
function publishMessage(chatId, { id, html, modHtml, canDelete }) {
  for (const viewer of streams.get(chatId) || []) {
    const chosen = canDelete(viewer) ? modHtml : html;
    send(viewer.res, 'msg', { id, html: chosen.split(CSRF_SLOT).join(viewer.csrf) }, id);
  }
}

// An event for everyone with the chat open (except `skipUserId`, if given).
function publish(chatId, event, data, skipUserId) {
  for (const viewer of streams.get(chatId) || []) {
    if (!skipUserId || viewer.userId !== skipUserId) send(viewer.res, event, data);
  }
}

function close(chatId, viewer, reason) {
  send(viewer.res, 'gone', { reason });
  viewer.res.end();
  leave(chatId, viewer);
}

// Closes every stream that matches, telling the page why.
function kickWhere(match, reason) {
  for (const { chatId, viewer } of everyViewer()) if (match(viewer, chatId)) close(chatId, viewer, reason);
}

// Someone lost access to a chat (left, removed, demoted, deleted). No userId: everyone.
function kick(chatId, userId, reason) {
  kickWhere((v, id) => id === chatId && (!userId || v.userId === userId), reason);
}

// All of a member's open chats, except those on the login `exceptSid` (if given).
function kickEverywhere(userId, reason, exceptSid) {
  kickWhere((v) => v.userId === userId && (!exceptSid || v.sid !== exceptSid), reason);
}

// The open chats of one login, e.g. when it logs out.
function kickSession(sid, reason) {
  if (sid) kickWhere((v) => v.sid === sid, reason);
}

// After a backup is restored, every open chat page starts over.
function kickAll() {
  kickWhere(() => true, 'The site was restored from a backup.');
}

// Keeps moderation buttons in step when someone gains or loses the admin role.
function setAdmin(userId, isAdmin) {
  for (const { viewer } of everyViewer()) if (viewer.userId === userId) viewer.isAdmin = isAdmin;
}

// Comment lines keep proxies from closing quiet connections.
setInterval(() => {
  for (const set of streams.values()) for (const viewer of set) viewer.res.write(': ping\n\n');
}, 25000).unref();

module.exports = { CSRF_SLOT, join, send, publishMessage, publish, kick, kickEverywhere, kickSession, kickAll, setAdmin };
