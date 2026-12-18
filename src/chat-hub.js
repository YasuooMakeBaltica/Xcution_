// Keeps track of open pages (Server-Sent Events streams) and pushes live
// updates to them: new messages to open chats, and calls ringing to every
// page a member has open. Everything lives in this one process, which is all
// the Render free plan runs.

const CSRF_SLOT = '__XC_CSRF__';
const SITE = 0; // streams of pages that aren't a chat (they only hear about calls)
const MAX_STREAMS_PER_MEMBER = 12; // open chat tabs (and other tabs) per member; the oldest closes first
const streams = new Map(); // chatId (or SITE) -> Set of viewers
const leaveHandlers = [];
let joined = 0;

// viewer: { res, userId, isAdmin, csrf, sid, tab }. `tab` is a random id the
// page makes for itself, so a call can reach the one tab that's in it.
function join(chatId, viewer) {
  viewer.order = ++joined;
  const mine = everyViewer().filter((v) => v.viewer.userId === viewer.userId && (v.chatId === SITE) === (chatId === SITE));
  if (mine.length >= MAX_STREAMS_PER_MEMBER) {
    const oldest = mine.reduce((a, b) => (a.viewer.order < b.viewer.order ? a : b));
    close(oldest.chatId, oldest.viewer, chatId === SITE ? 'Too many tabs open.' : 'This chat is open in too many tabs.');
  }
  if (!streams.has(chatId)) streams.set(chatId, new Set());
  streams.get(chatId).add(viewer);
  return () => leave(chatId, viewer, false);
}

// closedByUs: the server ended the stream (lost access, logged out…), rather
// than the page closing or the connection dropping.
function leave(chatId, viewer, closedByUs) {
  const set = streams.get(chatId);
  if (!set || !set.has(viewer)) return;
  set.delete(viewer);
  if (!set.size) streams.delete(chatId);
  for (const handler of leaveHandlers) handler(chatId, viewer, closedByUs);
}

function onLeave(handler) {
  leaveHandlers.push(handler);
}

// Is this tab's stream for the chat open right now?
function hasTab(chatId, userId, tab) {
  return Boolean(tab) && [...(streams.get(chatId) || [])].some((v) => v.userId === userId && v.tab === tab);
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

// An event for one tab of one member, in one chat.
function sendToTab(chatId, userId, tab, event, data) {
  for (const viewer of streams.get(chatId) || []) {
    if (viewer.userId === userId && viewer.tab === tab) send(viewer.res, event, data);
  }
}

// An event for every page these members have open, chats or not.
function sendToUsers(userIds, event, data) {
  const ids = new Set(userIds);
  if (!ids.size) return;
  for (const { viewer } of everyViewer()) if (ids.has(viewer.userId)) send(viewer.res, event, data);
}

function close(chatId, viewer, reason) {
  send(viewer.res, 'gone', { reason });
  viewer.res.end();
  leave(chatId, viewer, true);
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

module.exports = {
  CSRF_SLOT, SITE, join, onLeave, hasTab, send, publishMessage, publish, sendToTab, sendToUsers,
  kick, kickEverywhere, kickSession, kickAll, setAdmin,
};
