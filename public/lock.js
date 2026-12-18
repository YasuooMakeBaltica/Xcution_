// End-to-end encryption for chats.
//
// Each chat has a passphrase that its people share with each other in person.
// The browser turns the passphrase into a key (PBKDF2, 600k rounds) and uses it
// to scramble messages and files (AES-256-GCM) before they leave the device.
// The server and Cloudinary only ever store scrambled data. Keys are kept on
// this device (IndexedDB, not readable as text) until you log out.

(() => {
  const enc = new TextEncoder();
  const dec = new TextDecoder();
  const ITERATIONS = 600000;
  const CHECK_TEXT = 'xcution-passphrase-check';

  const toB64 = (bytes) => {
    let s = '';
    const arr = new Uint8Array(bytes);
    for (let i = 0; i < arr.length; i += 0x8000) s += String.fromCharCode(...arr.subarray(i, i + 0x8000));
    return btoa(s);
  };
  const fromB64 = (b64) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
  const random = (n) => crypto.getRandomValues(new Uint8Array(n));
  const aad = (chatId) => enc.encode(`xcution-chat:${chatId}`);

  function normalise(passphrase) {
    return String(passphrase).normalize('NFC').trim();
  }

  async function deriveKey(passphrase, saltB64, iterations) {
    const base = await crypto.subtle.importKey('raw', enc.encode(normalise(passphrase)), 'PBKDF2', false, ['deriveKey']);
    return crypto.subtle.deriveKey(
      { name: 'PBKDF2', hash: 'SHA-256', salt: fromB64(saltB64), iterations },
      base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  }

  async function seal(key, chatId, bytes) {
    const iv = random(12);
    const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: aad(chatId) }, key, bytes);
    return { iv, ct: new Uint8Array(ct) };
  }

  async function open(key, chatId, iv, ct) {
    return new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv, additionalData: aad(chatId) }, key, ct));
  }

  // A new passphrase: returns what the server stores (salt + a check value) and the key.
  async function setup(passphrase, chatId) {
    const salt = toB64(random(16));
    const key = await deriveKey(passphrase, salt, ITERATIONS);
    const check = await encryptJson(key, chatId, { check: CHECK_TEXT });
    return { salt, check, iterations: ITERATIONS, key };
  }

  // Returns the key if the passphrase is right, otherwise null.
  // info is what the server keeps: { salt, check, it } (it = PBKDF2 rounds).
  async function unlock(passphrase, chatId, info) {
    const key = await deriveKey(passphrase, info.salt, info.it);
    try {
      const data = await decryptJson(key, chatId, info.check);
      return data.check === CHECK_TEXT ? key : null;
    } catch {
      return null;
    }
  }

  async function encryptJson(key, chatId, value) {
    const { iv, ct } = await seal(key, chatId, enc.encode(JSON.stringify(value)));
    return JSON.stringify({ iv: toB64(iv), ct: toB64(ct) });
  }

  async function decryptJson(key, chatId, envelope) {
    const { iv, ct } = JSON.parse(envelope);
    return JSON.parse(dec.decode(await open(key, chatId, fromB64(iv), fromB64(ct))));
  }

  // Files are stored as: 12-byte IV followed by the scrambled bytes.
  async function encryptFile(key, chatId, file) {
    const { iv, ct } = await seal(key, chatId, await file.arrayBuffer());
    return new Blob([iv, ct], { type: 'application/octet-stream' });
  }

  async function decryptFile(key, chatId, buffer, type) {
    const bytes = new Uint8Array(buffer);
    const plain = await open(key, chatId, bytes.subarray(0, 12), bytes.subarray(12));
    return new Blob([plain], { type });
  }

  // ---- Keys kept on this device ----
  const DB_NAME = 'xcution-keys';
  function db() {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => req.result.createObjectStore('keys');
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }
  async function tx(mode, fn) {
    const database = await db();
    return new Promise((resolve, reject) => {
      const t = database.transaction('keys', mode);
      const result = fn(t.objectStore('keys'));
      t.oncomplete = () => { database.close(); resolve(result && 'result' in result ? result.result : undefined); };
      t.onerror = () => { database.close(); reject(t.error); };
    });
  }
  const slot = (userId, chatId, version) => `${userId}:${chatId}:${version}`;

  const keys = {
    get: (userId, chatId, version) => tx('readonly', (s) => s.get(slot(userId, chatId, version))).catch(() => undefined),
    put: (userId, chatId, version, key) => tx('readwrite', (s) => s.put(key, slot(userId, chatId, version))).catch(() => {}),
    forgetChat: (userId, chatId) => tx('readwrite', (s) => {
      s.delete(IDBKeyRange.bound(`${userId}:${chatId}:`, `${userId}:${chatId}:\uffff`));
    }).catch(() => {}),
    forgetAll: () => new Promise((resolve) => {
      const req = indexedDB.deleteDatabase(DB_NAME);
      req.onsuccess = req.onerror = req.onblocked = () => resolve();
    }),
  };

  window.XCLock = {
    supported: Boolean(window.crypto && crypto.subtle && window.indexedDB),
    setup, unlock, encryptJson, decryptJson, encryptFile, decryptFile, keys,
  };
})();
