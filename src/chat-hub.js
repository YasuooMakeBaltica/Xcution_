// Keeps track of open chat pages (Server-Sent Events streams) and pushes new
// messages to them. Everything lives in this one process, which is all the
// Render free plan runs.

const CSRF_SLOT = '__XC_CSRF__';
const streams = new Map(); // chatId -> Set of viewers

// viewer: { res, userId, isAdmin, csrf }
function join(chatId, viewer) {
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

function publish(chatId, event, data) {
  for (const viewer of streams.get(chatId) || []) send(viewer.res, event, data);
}

// Closes streams for someone who lost access (left, removed, demoted, deleted).
function kick(chatId, userId, reason) {
  for (const viewer of [...(streams.get(chatId) || [])]) {
    if (userId && viewer.userId !== userId) continue;
    send(viewer.res, 'gone', { reason });
    viewer.res.end();
    leave(chatId, viewer);
  }
}

function kickEverywhere(userId, reason) {
  for (const chatId of [...streams.keys()]) kick(chatId, userId, reason);
}

// After a backup is restored, every open chat page reconnects from scratch.
function kickAll() {
  for (const chatId of [...streams.keys()]) kick(chatId, null, 'restored');
}

// Comment lines keep proxies from closing quiet connections.
setInterval(() => {
  for (const set of streams.values()) for (const viewer of set) viewer.res.write(': ping\n\n');
}, 25000).unref();

module.exports = { CSRF_SLOT, join, send, publishMessage, publish, kick, kickEverywhere, kickAll };
