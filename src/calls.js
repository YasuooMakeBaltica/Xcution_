// Voice and video calls: who is in which chat's call, and who it's ringing.
// Kept in memory, like the open chat pages in chat-hub.js (the Render free
// plan runs one process, and a restart simply ends the calls).
//
// The server never sees or hears a call. Browsers connect to each other
// directly (WebRTC, everyone to everyone). The server only passes on the
// short setup messages between them, and the browsers encrypt those with the
// chat's passphrase key first, so the server can't listen in or change them.
const crypto = require('crypto');
const hub = require('./chat-hub');

const MAX_PEOPLE = 5; // everyone sends to everyone, so calls stay small
const RING_MS = 30 * 1000; // how long a call rings
const GRACE_MS = 10 * 1000; // a dropped connection has this long to come back

const calls = new Map(); // chatId -> call
let joins = 0;

function get(chatId) {
  return calls.get(chatId) || null;
}

// What pages are told: who's in the call and whether their mic and camera are on.
// `j` says who joined later: the later one starts each connection.
function summary(call) {
  if (!call) return { id: null, people: [] };
  return {
    id: call.id,
    video: call.video,
    age: Date.now() - call.startedAt,
    people: [...call.people.values()].sort((a, b) => a.j - b.j)
      .map(({ u, n, mic, cam, j }) => ({ u, n, mic, cam, j })),
  };
}

const publishState = (call) => hub.publish(call.chatId, 'call', summary(call));

// The person, if they're in the chat's call (from that tab, if one is given).
function participant(chatId, userId, tab) {
  const call = calls.get(chatId);
  const person = call && userId && call.people.get(userId);
  return person && (!tab || person.tab === tab) ? person : null;
}

// Starts the chat's call, or joins the one going on.
// onEnd(lastUserId, ms) runs once the last person has left.
function join(chat, user, tab, { cam = false, onEnd = null } = {}) {
  let call = calls.get(chat.id);
  const started = !call;
  if (started) {
    call = {
      id: crypto.randomBytes(12).toString('base64url'),
      chatId: chat.id,
      chatName: chat.name,
      starter: user.username,
      startedAt: Date.now(),
      video: cam,
      quiet: chat.kind !== 'group',
      people: new Map(),
      ringing: new Map(), // userId -> { timer, until }
      onEnd,
    };
  }
  const before = call.people.get(user.id);
  if (!before && call.people.size >= MAX_PEOPLE) return { error: 'full' };
  if (started) calls.set(chat.id, call);
  if (before) {
    clearTimeout(before.dropTimer);
    // Joined again from another tab or device: the old one hangs up.
    if (before.tab !== tab) hub.sendToTab(chat.id, user.id, before.tab, 'call-moved', { call: call.id });
  }
  call.people.set(user.id, { u: user.id, n: user.username, tab, mic: true, cam, j: ++joins });
  stopRinging(call, user.id);
  publishState(call);
  return { call, started };
}

function ringInfo(call, userId) {
  const r = call.ringing.get(userId);
  return {
    call: call.id, chat: call.chatId, name: call.chatName, from: call.starter,
    video: call.video, quiet: call.quiet, ms: r ? Math.max(0, r.until - Date.now()) : 0,
  };
}

// Rings these members' open pages for a while (not the ones already in the call).
function ring(call, userIds) {
  for (const id of userIds) {
    if (call.people.has(id) || call.ringing.has(id)) continue;
    const timer = setTimeout(() => stopRinging(call, id), RING_MS);
    timer.unref();
    call.ringing.set(id, { timer, until: Date.now() + RING_MS });
    hub.sendToUsers([id], 'ring', ringInfo(call, id));
  }
}

function stopRinging(call, userId) {
  const r = call.ringing.get(userId);
  if (!r) return;
  clearTimeout(r.timer);
  call.ringing.delete(userId);
  hub.sendToUsers([userId], 'ring-stop', { call: call.id });
}

// Calls still ringing for a member, for a page that just opened.
function ringsFor(userId) {
  return [...calls.values()].filter((call) => call.ringing.has(userId)).map((call) => ringInfo(call, userId));
}

// "Decline": stops the ringing on all their pages and, for a group call,
// tells the people in it. (Public and Admins calls only show a popup.)
function decline(chatId, user) {
  const call = calls.get(chatId);
  if (!call || !call.ringing.has(user.id)) return false;
  stopRinging(call, user.id);
  if (!call.quiet) for (const p of call.people.values()) hub.sendToTab(chatId, p.u, p.tab, 'declined', { n: user.username });
  return true;
}

function setState(chatId, userId, tab, { mic, cam }) {
  const person = participant(chatId, userId, tab);
  if (!person) return false;
  person.mic = Boolean(mic);
  person.cam = Boolean(cam);
  publishState(calls.get(chatId));
  return true;
}

function leave(chatId, userId, tab) {
  const call = calls.get(chatId);
  const person = participant(chatId, userId, tab);
  if (!person) return false;
  clearTimeout(person.dropTimer);
  call.people.delete(userId);
  if (call.people.size) publishState(call);
  else end(call, userId);
  return true;
}

function end(call, lastUserId) {
  calls.delete(call.chatId);
  for (const id of [...call.ringing.keys()]) stopRinging(call, id);
  hub.publish(call.chatId, 'call', summary(null));
  if (call.onEnd) {
    Promise.resolve().then(() => call.onEnd(lastUserId, Date.now() - call.startedAt))
      .catch((err) => console.error('Could not note the end of a call:', err.message));
  }
}

// Being in a call goes with having that chat open. A page that closes, or loses
// its connection for longer than GRACE_MS, leaves; losing access leaves at once.
hub.onLeave((chatId, viewer, closedByUs) => {
  const person = participant(chatId, viewer.userId, viewer.tab);
  if (!person || hub.hasTab(chatId, viewer.userId, viewer.tab)) return;
  if (closedByUs) {
    leave(chatId, viewer.userId, viewer.tab);
    return;
  }
  clearTimeout(person.dropTimer);
  person.dropTimer = setTimeout(() => {
    if (!hub.hasTab(chatId, viewer.userId, viewer.tab)) leave(chatId, viewer.userId, viewer.tab);
  }, GRACE_MS);
  person.dropTimer.unref();
});

// After a backup is restored: every call simply stops, with no "ended the call"
// notes written into the restored data. (The pages are closed right after.)
function forgetAll() {
  for (const call of calls.values()) {
    for (const r of call.ringing.values()) clearTimeout(r.timer);
    for (const p of call.people.values()) clearTimeout(p.dropTimer);
  }
  calls.clear();
}

// The connection came back in time.
function reconnected(chatId, userId, tab) {
  const person = participant(chatId, userId, tab);
  if (person) clearTimeout(person.dropTimer);
}

module.exports = {
  MAX_PEOPLE, get, summary, participant, join, ring, ringsFor, decline, setState, leave, reconnected, forgetAll,
};
