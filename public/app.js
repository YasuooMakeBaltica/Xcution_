// XCUTION browser helpers. Everything here is optional: the site works without JavaScript.

// ---- Confirm destructive actions + busy state on upload buttons ----
document.addEventListener('submit', (e) => {
  const form = e.target;
  if (form.dataset.confirm && !window.confirm(form.dataset.confirm)) {
    e.preventDefault();
    return;
  }
  const busy = form.querySelector('[data-busy]');
  if (busy) {
    busy.disabled = true;
    busy.textContent = busy.dataset.busy;
  }
});

// ---- Reactions: toggle in place without reloading the page ----
document.addEventListener('submit', async (e) => {
  const form = e.target.closest('.react-form');
  if (!form || e.defaultPrevented) return;
  e.preventDefault();
  const button = form.querySelector('.react');
  button.disabled = true;
  try {
    const res = await fetch(form.action, {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(new FormData(form)),
      credentials: 'same-origin',
    });
    if (!res.ok) throw new Error('Request failed');
    const data = await res.json();
    button.classList.toggle('mine', data.mine);
    button.setAttribute('aria-pressed', String(data.mine));
    button.querySelector('.count').textContent = data.count;
    if (data.mine) {
      button.classList.remove('pop');
      void button.offsetWidth; // restart the animation
      button.classList.add('pop');
    }
  } catch {
    form.submit(); // fall back to a normal form post
  } finally {
    button.disabled = false;
  }
});

// ---- Copy buttons (admin invite codes) ----
document.addEventListener('click', async (e) => {
  const btn = e.target.closest('[data-copy]');
  if (!btn) return;
  const el = document.querySelector(btn.dataset.copy);
  try {
    await navigator.clipboard.writeText(el.textContent.trim());
    btn.textContent = 'Copied!';
  } catch {
    const range = document.createRange();
    range.selectNodeContents(el);
    window.getSelection().removeAllRanges();
    window.getSelection().addRange(range);
    btn.textContent = 'Press Ctrl+C';
  }
});

// ---- @mention suggestions while typing posts and comments ----
let memberList = null;
function loadMembers() {
  if (!memberList) {
    memberList = fetch('/members.json', { credentials: 'same-origin' })
      .then((res) => (res.ok ? res.json() : []))
      .catch(() => []);
  }
  return memberList;
}

// Shows matching names under the box after "@" is typed. Arrow keys and
// Enter/Tab pick one, Escape closes the list.
function setUpMentions(area, getMembers) {
  const wrap = document.createElement('div');
  wrap.className = 'mention-wrap';
  area.parentNode.insertBefore(wrap, area);
  wrap.appendChild(area);
  const list = document.createElement('ul');
  list.className = 'mention-list';
  list.setAttribute('role', 'listbox');
  list.hidden = true;
  wrap.appendChild(list);
  let matches = [];
  let active = 0;
  let start = -1;

  const close = () => {
    list.hidden = true;
    matches = [];
  };
  const pick = (i) => {
    const m = matches[i];
    if (!m) return;
    const insert = `@${m.name} `;
    area.value = area.value.slice(0, start) + insert + area.value.slice(area.selectionStart);
    area.selectionStart = area.selectionEnd = start + insert.length;
    close();
    area.focus();
  };
  const render = () => {
    list.replaceChildren(...matches.map((m, i) => {
      const item = document.createElement('li');
      item.setAttribute('role', 'option');
      item.setAttribute('aria-selected', String(i === active));
      const button = document.createElement('button');
      button.type = 'button';
      button.tabIndex = -1;
      button.textContent = `@${m.name}`;
      // mousedown, so the text box keeps its focus and caret
      button.addEventListener('mousedown', (e) => {
        e.preventDefault();
        pick(i);
      });
      item.append(button);
      return item;
    }));
    list.hidden = !matches.length;
  };

  area.addEventListener('input', async () => {
    const members = await getMembers();
    const upToCaret = area.value.slice(0, area.selectionStart);
    const m = /(^|[^A-Za-z0-9_.@/-])@([A-Za-z0-9_.-]{0,20})$/.exec(upToCaret);
    if (!m) return close();
    start = upToCaret.length - m[2].length - 1;
    const typed = m[2].toLowerCase();
    const first = members.filter((x) => x.name.toLowerCase().startsWith(typed));
    const inside = members.filter((x) => !x.name.toLowerCase().startsWith(typed) && x.name.toLowerCase().includes(typed));
    matches = first.concat(inside).slice(0, 6);
    active = 0;
    render();
  });
  area.addEventListener('keydown', (e) => {
    if (list.hidden) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      active = (active + (e.key === 'ArrowDown' ? 1 : matches.length - 1)) % matches.length;
      render();
    } else if (e.key === 'Enter' || e.key === 'Tab') {
      e.preventDefault();
      e.stopImmediatePropagation(); // so Enter doesn't also send a chat message
      pick(active);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      close();
    }
  });
  area.addEventListener('blur', () => setTimeout(close, 150));
}
document.querySelectorAll('textarea[data-mention]:not([data-mention="chat"])').forEach((area) => setUpMentions(area, loadMembers));

// ---- Image lightbox on post pages ----
document.addEventListener('click', (e) => {
  const img = e.target.closest('img[data-lightbox]');
  if (!img) return;
  const box = document.createElement('div');
  box.className = 'lightbox';
  box.setAttribute('role', 'dialog');
  box.setAttribute('aria-label', 'Image viewer. Click or press Escape to close.');
  const big = document.createElement('img');
  big.src = img.currentSrc || img.src;
  big.alt = '';
  box.append(big);
  const close = () => {
    box.remove();
    document.removeEventListener('keydown', onKey);
  };
  const onKey = (ev) => { if (ev.key === 'Escape') close(); };
  box.addEventListener('click', close);
  document.addEventListener('keydown', onKey);
  document.body.append(box);
});

// ---- Posts rise in as they scroll into view ----
const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
if (!reduceMotion && 'IntersectionObserver' in window) {
  const observer = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      entry.target.classList.remove('waiting');
      entry.target.classList.add('shown');
      observer.unobserve(entry.target);
    }
  }, { rootMargin: '0px 0px -40px 0px' });
  document.querySelectorAll('.rise').forEach((el) => {
    // Cards already on screen animate with CSS; only hold back the ones below the fold.
    if (el.getBoundingClientRect().top > window.innerHeight) {
      el.classList.add('waiting');
      observer.observe(el);
    }
  });
}

// ---- Character counters (bio) ----
document.querySelectorAll('[data-counter-for]').forEach((counter) => {
  const field = document.getElementById(counter.dataset.counterFor);
  const update = () => { counter.textContent = `${field.value.length}/${field.maxLength}`; };
  field.addEventListener('input', update);
  update();
});

// ---- Big photos are made smaller on this device before they're sent ----
// Uploads go faster on phone data and fit under the size limits, and re-saving a
// photo drops hidden details like where it was taken. GIFs (they may move) and
// videos are sent as they are.
const SHRINK_EDGE = 2048; // longest side, in pixels
const SHRINKABLE = /^image\/(jpeg|png|webp)$/;
const shrinkJobs = new WeakMap(); // file input -> { done, promise }

function loadImage(file) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.addEventListener('load', () => { URL.revokeObjectURL(url); resolve(img); });
    img.addEventListener('error', () => { URL.revokeObjectURL(url); reject(new Error('unreadable picture')); });
    img.src = url;
  });
}

async function shrinkImage(file, edge = SHRINK_EDGE) {
  if (!SHRINKABLE.test(file.type)) return file;
  try {
    const img = await loadImage(file);
    const { naturalWidth: w0, naturalHeight: h0 } = img;
    if (!w0 || !h0) return file;
    const scale = Math.min(1, edge / Math.max(w0, h0));
    const jpeg = file.type === 'image/jpeg';
    // Small PNG/WEBP pictures (screenshots, stickers) are fine as they are.
    if (!jpeg && scale === 1 && file.size <= 1.5 * 1024 * 1024) return file;
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(w0 * scale));
    canvas.height = Math.max(1, Math.round(h0 * scale));
    const ctx = canvas.getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    const type = jpeg ? 'image/jpeg' : 'image/webp';
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, type, 0.86));
    canvas.width = 0; // let the phone free the memory straight away
    if (!blob || blob.type !== type) return file; // this browser can't save that kind of picture
    if (!jpeg && blob.size >= file.size) return file;
    const name = (file.name || '').replace(/\.[^.]*$/, '') || 'photo';
    return new File([blob], `${name}.${jpeg ? 'jpg' : 'webp'}`, { type, lastModified: file.lastModified });
  } catch {
    return file; // send the original rather than nothing
  }
}

function shrinkInput(input) {
  const picked = [...input.files];
  if (!picked.some((f) => SHRINKABLE.test(f.type)) || typeof DataTransfer === 'undefined') return;
  const job = { done: false };
  job.promise = (async () => {
    const edge = Number(input.dataset.shrink) || SHRINK_EDGE;
    const files = [];
    for (const f of picked) files.push(await shrinkImage(f, edge)); // one at a time: easier on phones
    const unchanged = input.files.length === picked.length && [...input.files].every((f, i) => f === picked[i]);
    if (unchanged && files.some((f, i) => f !== picked[i])) {
      try {
        const swap = new DataTransfer();
        files.forEach((f) => swap.items.add(f));
        input.files = swap.files;
      } catch { /* keep the originals */ }
    }
    job.done = true;
  })();
  shrinkJobs.set(input, job);
}
const filesReady = (input) => (shrinkJobs.get(input) || {}).promise || Promise.resolve();

document.addEventListener('change', (e) => {
  const input = e.target;
  if (input instanceof HTMLInputElement && input.type === 'file' && input.files.length && input.accept.includes('image/')) shrinkInput(input);
}, true);
// A form sent while photos are still being made smaller waits for them first.
document.addEventListener('submit', (e) => {
  const form = e.target;
  const waiting = [...form.querySelectorAll('input[type=file]')].map((i) => shrinkJobs.get(i)).filter((job) => job && !job.done);
  if (!waiting.length) return;
  e.preventDefault();
  e.stopImmediatePropagation();
  const submitter = e.submitter && e.submitter.form === form ? e.submitter : undefined;
  Promise.all(waiting.map((job) => job.promise)).then(() => form.requestSubmit(submitter));
}, true);

// ---- Preview selected images/videos before posting ----
const IMAGE_MAX = 10 * 1024 * 1024;
const VIDEO_MAX = 100 * 1024 * 1024;
document.querySelectorAll('input[type=file][data-preview]').forEach((input) => {
  const box = document.querySelector(input.dataset.preview);
  let urls = [];
  const render = () => {
    urls.forEach((u) => URL.revokeObjectURL(u));
    urls = [];
    box.replaceChildren();
    for (const file of input.files) {
      const fig = document.createElement('figure');
      const isVideo = file.type.startsWith('video/');
      const el = document.createElement(isVideo ? 'video' : 'img');
      el.src = URL.createObjectURL(file);
      urls.push(el.src);
      if (isVideo) el.muted = true;
      const cap = document.createElement('figcaption');
      const mb = (file.size / 1024 / 1024).toFixed(1);
      const tooBig = file.size > (isVideo ? VIDEO_MAX : IMAGE_MAX);
      cap.textContent = tooBig ? `Too big (${mb} MB)` : `${file.name} · ${mb} MB`;
      if (tooBig) fig.classList.add('too-big');
      fig.append(el, cap);
      box.append(fig);
    }
  };
  input.addEventListener('change', () => {
    const picked = input.files;
    render();
    filesReady(input).then(() => { if (input.files !== picked) render(); }); // show the smaller sizes
  });
});

// ---- Profile pictures that fail to load fall back to the member's letter ----
function avatarToLetter(img) {
  if (!(img instanceof HTMLImageElement) || !img.classList.contains('avatar') || !img.dataset.letter) return;
  const span = document.createElement('span');
  span.className = img.className;
  span.setAttribute('aria-hidden', 'true');
  span.textContent = img.dataset.letter;
  img.replaceWith(span);
}
document.addEventListener('error', (e) => avatarToLetter(e.target), true);
// Some may have failed before this script ran.
document.querySelectorAll('img.avatar').forEach((img) => {
  if (img.complete && img.naturalWidth === 0 && img.getAttribute('src')) avatarToLetter(img);
});

// ---- Show a newly picked profile picture before saving ----
document.querySelectorAll('input[type=file][data-avatar-preview]').forEach((input) => {
  const holder = document.querySelector(input.dataset.avatarPreview);
  input.addEventListener('change', () => {
    const file = input.files[0];
    if (!file || !file.type.startsWith('image/')) return;
    const img = document.createElement('img');
    img.className = 'avatar avatar-md';
    img.alt = '';
    img.src = URL.createObjectURL(file);
    holder.replaceChildren(img);
  });
});

// ---- Keep "5 minutes ago" style times fresh ----
function timeAgo(date) {
  const s = Math.floor((Date.now() - date.getTime()) / 1000);
  const units = [[31536000, 'year'], [2592000, 'month'], [604800, 'week'], [86400, 'day'], [3600, 'hour'], [60, 'minute']];
  for (const [secs, name] of units) {
    const n = Math.floor(s / secs);
    if (n >= 1) return `${n} ${name}${n > 1 ? 's' : ''} ago`;
  }
  return 'just now';
}
setInterval(() => {
  document.querySelectorAll('time[data-ago]').forEach((t) => {
    t.textContent = timeAgo(new Date(t.getAttribute('datetime')));
  });
}, 30000);

// ---- Search box for member pickers ----
document.querySelectorAll('input[data-filter]').forEach((input) => {
  const list = document.querySelector(input.dataset.filter);
  input.hidden = false;
  const empty = list.parentElement.querySelector('.filter-empty');
  input.addEventListener('input', () => {
    const q = input.value.trim().toLowerCase();
    const items = [...list.querySelectorAll('[data-name]')];
    items.forEach((item) => { item.hidden = Boolean(q) && !item.dataset.name.includes(q); });
    if (empty) empty.hidden = items.some((item) => !item.hidden);
  });
});

// ---- Small pop-up menus (admin rank and ban pickers) close when you click elsewhere ----
document.addEventListener('click', (e) => {
  document.querySelectorAll('details[data-menu][open]').forEach((menu) => {
    if (!menu.contains(e.target)) menu.open = false;
  });
});
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  document.querySelectorAll('details[data-menu][open]').forEach((menu) => {
    menu.open = false;
    menu.querySelector('summary').focus();
  });
});

// ---- Logging out also forgets chat passphrases kept on this device ----
document.addEventListener('submit', async (e) => {
  const form = e.target;
  if (form.getAttribute('action') !== '/logout' || form.dataset.cleared || !window.XCLock) return;
  e.preventDefault();
  await window.XCLock.keys.forgetAll();
  form.dataset.cleared = '1';
  form.submit();
});

// ---- Phone tab bar: "You" opens the rest of the menu ----
(() => {
  const nav = document.querySelector('.nav-in');
  const you = nav && nav.querySelector('.nav-you');
  if (!you) return;
  const setOpen = (open) => {
    nav.classList.toggle('more-open', open);
    you.setAttribute('aria-expanded', String(open));
  };
  you.setAttribute('role', 'button');
  you.addEventListener('click', (e) => {
    e.preventDefault();
    setOpen(!nav.classList.contains('more-open'));
  });
  document.addEventListener('click', (e) => {
    if (nav.classList.contains('more-open') && !e.target.closest('.nav-more, .nav-you')) setOpen(false);
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && nav.classList.contains('more-open')) {
      setOpen(false);
      you.focus();
    }
  });
  window.addEventListener('pageshow', () => setOpen(false));

  // Tuck the bar away while typing, so the keyboard leaves room for the text.
  const typing = (el) => el instanceof Element &&
    el.matches('textarea, select, [contenteditable], input:not([type=checkbox]):not([type=radio]):not([type=file]):not([type=submit]):not([type=button]):not([type=hidden])');
  document.addEventListener('focusin', (e) => document.body.classList.toggle('kb', typing(e.target)));
  document.addEventListener('focusout', () => document.body.classList.remove('kb'));
})();

// ---- Pull down to refresh, in the installed app (there's no browser bar to do it) ----
(() => {
  const app = window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true ||
    /XcutionApp\//.test(navigator.userAgent);
  // Not in a chat: its messages scroll by themselves and it's live already.
  if (!app || !('ontouchstart' in window) || document.querySelector('.main-chat')) return;
  const PULL = 72; // how far to pull, in pixels, before letting go refreshes
  const ring = document.createElement('div');
  ring.className = 'ptr';
  ring.setAttribute('aria-hidden', 'true');
  document.body.append(ring);

  // Don't throw away something being written.
  const unsaved = () => [...document.querySelectorAll('textarea, input')].some((el) =>
    (el.type === 'file' && el.files && el.files.length) ||
    ((el.tagName === 'TEXTAREA' || /^(text|search|url|email|password|number)$/.test(el.type)) && el.value !== el.defaultValue));

  let startY = null;
  let pulled = 0;
  const reset = () => {
    startY = null;
    pulled = 0;
    ring.classList.remove('show', 'ready');
    ring.style.transform = '';
  };
  window.addEventListener('touchstart', (e) => {
    if (e.touches.length !== 1 || window.scrollY > 0 ||
        e.target.closest('input, textarea, select, video, .lightbox, .nav-in, .install-sheet, .ring, .mention-list') ||
        document.querySelector('.lightbox, .nav-in.more-open') || unsaved()) {
      startY = null;
      return;
    }
    startY = e.touches[0].clientY;
  }, { passive: true });
  window.addEventListener('touchmove', (e) => {
    if (startY === null) return;
    const dy = e.touches[0].clientY - startY;
    if (dy <= 0 || window.scrollY > 0) {
      reset();
      return;
    }
    pulled = Math.min(dy * 0.55, PULL * 1.6);
    ring.classList.add('show');
    ring.classList.toggle('ready', pulled >= PULL);
    ring.style.setProperty('--pull', `${pulled}px`);
    ring.style.transform = `translate(-50%, ${pulled}px) rotate(${pulled * 4}deg)`;
  }, { passive: true });
  window.addEventListener('touchend', () => {
    if (startY === null) return;
    if (pulled >= PULL) {
      startY = null;
      ring.style.transform = '';
      ring.classList.add('spin');
      window.location.reload();
    } else {
      reset();
    }
  });
  window.addEventListener('touchcancel', reset);
})();

// ---- Install as an app ----
// On Android, "Install app" downloads the XCUTION app (an .apk file, made from
// android/ in the repo). iPhones add the site from Safari's Share menu, and
// computers use the browser's own install (the service worker below makes the
// site installable and shows a "no connection" page when offline).
(() => {
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('/sw.js').catch(() => {});
  }
  // Installed: opened from the home screen, or inside the XCUTION Android app.
  const installed = window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true ||
    /XcutionApp\//.test(navigator.userAgent);
  document.querySelectorAll('[data-app-installed]').forEach((el) => { el.hidden = !installed; });
  document.querySelectorAll('[data-app-steps]').forEach((el) => { el.hidden = installed; });
  if (installed) return;

  const APK = '/download/xcution.apk';
  const ua = navigator.userAgent;
  const ios = /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
  const android = /Android/.test(ua);
  const sheet = document.querySelector('[data-install-sheet]');
  const memory = {
    get(key) { try { return localStorage.getItem(key); } catch { return null; } },
    set(key, value) { try { localStorage.setItem(key, value); } catch { /* private mode */ } },
  };
  let offer = null; // the browser's own one-tap install (computers)
  let downloaded = false;
  let sheetTimer = null;

  // A line with some words in bold: ['Tap ', ['Share'], ' then ...'].
  const line = (parts, note) => {
    const p = document.createElement('p');
    if (note) p.className = 'install-note';
    parts.forEach((part) => {
      if (Array.isArray(part)) {
        const b = document.createElement('strong');
        b.textContent = part[0];
        p.append(b);
      } else {
        p.append(part);
      }
    });
    return p;
  };

  // What the pop-up says, and its main button (null = no button).
  const sheetContent = () => {
    if (android && downloaded) {
      return {
        lines: [
          line(['If Chrome asks whether to keep the file, tap ', ['Download'], '.']),
          line(['Open ', ['XCUTION.apk'], ' from the notification or your Downloads, then tap ', ['Install'], '.']),
          line(['If your phone asks, allow Chrome to install apps. A warning about an unknown app is normal for apps that aren\'t from the Play Store.'], true),
        ],
        button: null,
      };
    }
    if (android) {
      return { lines: [line(['Download the app and open it from your home screen, full screen like any other app.'])], button: 'Download' };
    }
    if (offer) return { lines: [line(['Opens full screen from your home screen, like any other app.'])], button: 'Install' };
    if (ios) return { lines: [line(['Tap ', ['Share'], ' (the square with an arrow) in Safari, then ', ['Add to Home Screen'], ', then ', ['Add'], '.'])], button: null };
    return { lines: [line(['Use your browser\'s menu or the install icon in the address bar.'])], button: null };
  };

  const showButtons = () => {
    const show = android || !!offer || (ios && memory.get('xc-app') !== 'installed');
    document.querySelectorAll('[data-install]').forEach((b) => { b.hidden = !show; });
  };

  const fillSheet = () => {
    if (!sheet) return;
    const { lines, button } = sheetContent();
    sheet.querySelector('[data-install-how]').replaceChildren(...lines);
    const go = sheet.querySelector('[data-install-go]');
    go.hidden = !button;
    go.textContent = button || '';
    sheet.querySelector('[data-install-close]').textContent = button ? 'Not now' : 'Got it';
  };
  const openSheet = () => {
    if (!sheet) return;
    clearTimeout(sheetTimer);
    fillSheet();
    sheet.hidden = false;
  };
  const closeSheet = () => {
    if (sheet) sheet.hidden = true;
  };

  const install = async () => {
    if (android) {
      const link = document.createElement('a');
      link.href = APK;
      link.download = 'XCUTION.apk';
      document.body.append(link);
      link.click();
      link.remove();
      downloaded = true;
      memory.set('xc-app', 'downloaded');
      return openSheet(); // what to do with the file
    }
    if (!offer) return openSheet();
    const prompt = offer;
    offer = null; // each offer can only be used once
    closeSheet();
    showButtons();
    prompt.prompt();
    const choice = await prompt.userChoice.catch(() => null);
    if (choice && choice.outcome === 'accepted') memory.set('xc-app', 'installed');
    showButtons();
  };

  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault(); // we show our own button instead of Chrome's banner
    offer = e;
    showButtons();
    if (sheet && !sheet.hidden) fillSheet();
  });
  window.addEventListener('appinstalled', () => {
    offer = null;
    memory.set('xc-app', 'installed');
    closeSheet();
    showButtons();
  });
  document.addEventListener('click', (e) => {
    if (e.target.closest('[data-install], [data-install-go]')) install();
    else if (e.target.closest('[data-install-close]')) {
      memory.set('xc-app-later', String(Date.now()));
      closeSheet();
    }
  });

  showButtons();
  // Offer the app by itself on phones once logged in, but not over a chat's
  // message box, not after it was downloaded, and not again for a week after "Not now".
  const later = Number(memory.get('xc-app-later')) || 0;
  if ((android || ios) && sheet && !memory.get('xc-app') && Date.now() - later > 7 * 24 * 3600 * 1000 &&
      document.querySelector('.nav-user') && !document.querySelector('.main-chat')) {
    sheetTimer = setTimeout(openSheet, 1200);
  }
})();

// ---- Chats: end-to-end encrypted, live, sent without reloading ----
const chatBox = document.querySelector('[data-chat]');
if (chatBox) setUpChat(chatBox);

// "@name" for people in `people` ({ names: Map(lowercase -> name), me }) becomes a profile link.
function mentionNodes(text, people) {
  if (!people || !people.names.size) return [document.createTextNode(text)];
  const out = [];
  const re = /(^|[^A-Za-z0-9_.@/-])@([A-Za-z0-9_.-]{3,20})/g;
  let last = 0;
  let m;
  while ((m = re.exec(text))) {
    let name = m[2];
    while (!people.names.has(name.toLowerCase()) && /[.-]$/.test(name) && name.length > 3) name = name.slice(0, -1);
    const real = people.names.get(name.toLowerCase());
    if (!real) continue;
    const at = m.index + m[1].length;
    if (at > last) out.push(document.createTextNode(text.slice(last, at)));
    const a = document.createElement('a');
    a.className = real.toLowerCase() === people.me ? 'mention mention-me' : 'mention';
    a.href = `/u/${encodeURIComponent(real)}`;
    a.textContent = `@${real}`;
    out.push(a);
    last = at + 1 + name.length;
  }
  if (last < text.length) out.push(document.createTextNode(text.slice(last)));
  return out;
}

function linkify(text, people) {
  const out = [];
  const re = /\bhttps?:\/\/[^\s<]+[^\s<.,:;"')\]!?]/g;
  let last = 0;
  let m;
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(...mentionNodes(text.slice(last, m.index), people));
    const a = document.createElement('a');
    a.href = m[0];
    a.textContent = m[0];
    a.target = '_blank';
    a.rel = 'noopener noreferrer nofollow';
    out.push(a);
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push(...mentionNodes(text.slice(last), people));
  return out;
}

function setUpChat(chat) {
  const Lock = window.XCLock;
  const chatId = chat.dataset.chat;
  const csrf = chat.dataset.csrf;
  const me = chat.dataset.me;
  const meName = chat.dataset.meName || '';
  const canSetKey = chat.hasAttribute('data-can-set-key');
  const viewingHistory = chat.hasAttribute('data-history');
  const scroller = chat.querySelector('.msgs-scroll');
  const list = chat.querySelector('.msgs');
  const form = chat.querySelector('.composer');
  const input = form.querySelector('textarea');
  const fileInput = form.querySelector('input[type=file]');
  const attach = form.querySelector('.attach');
  const sendButton = form.querySelector('.send');
  const preview = chat.querySelector('#chat-preview');
  const errorBox = chat.querySelector('.chat-error');
  const newBelow = chat.querySelector('.new-below');
  const lockBox = chat.querySelector('.chat-lock');
  const setupForm = lockBox.querySelector('.lock-setup');
  const unlockForm = lockBox.querySelector('.lock-unlock');
  const waitingBox = lockBox.querySelector('.lock-waiting');
  const unsupportedBox = lockBox.querySelector('.lock-unsupported');
  const oldKeysBar = chat.querySelector('.old-keys');
  const people = chat.querySelector('.chat-people');
  const maxFiles = Number(fileInput.dataset.max) || 4;
  const maxBytes = (Number(fileInput.dataset.maxMb) || 10) * 1024 * 1024 - 64; // room for the scrambling overhead
  const ALLOWED = ['image/jpeg', 'image/png', 'image/gif', 'image/webp', 'video/mp4', 'video/webm', 'video/quicktime'];
  const GROUP_MS = 5 * 60 * 1000;
  const EMOJIS = ['👍', '❤️', '😂', '🔥', '💀', '😮'];
  const replyBar = chat.querySelector('.reply-bar');
  const seenLine = chat.querySelector('.seen-line');
  const typingLine = chat.querySelector('.typing-line');
  const status = chat.querySelector('.msgs-status');
  const touchOnly = window.matchMedia('(hover: none)').matches;

  // The people in this chat, for @mention links and suggestions.
  const peopleNames = () => new Map([...chat.querySelectorAll('.people-list .who span')]
    .map((el) => [el.textContent.toLowerCase(), el.textContent]));
  const mentionPeople = () => ({ names: peopleNames(), me: meName.toLowerCase() });
  // Set up before the Enter-to-send key below, so Enter picks a suggestion first.
  setUpMentions(input, async () => [...peopleNames().values()].filter((n) => n !== meName).map((name) => ({ name })));

  // Passphrase versions for this chat, and the keys unlocked on this device.
  const keyInfo = new Map(JSON.parse(chat.dataset.keys || '[]').map((k) => [k.v, k]));
  let current = Number(chat.dataset.kv) || 0;
  const unlocked = new Map();
  let screen = null; // which lock screen is showing, if any
  let calls = null; // voice and video calls (call.js), once the live stream is open
  let unlockTarget = 0;

  // Fill the screen below the top bar.
  const fit = () => {
    const top = chat.getBoundingClientRect().top + window.scrollY;
    chat.style.height = `${Math.max(380, window.innerHeight - top - 12)}px`;
  };
  fit();
  window.addEventListener('resize', fit);

  const items = () => list.querySelectorAll('[data-id]');
  const lastId = () => {
    const all = items();
    return all.length ? Number(all[all.length - 1].dataset.id) : 0;
  };
  // The list is anchored to the bottom (column-reverse), so 0 means "at the newest message".
  const atBottom = () => Math.abs(scroller.scrollTop) < 80;
  const toBottom = () => {
    scroller.scrollTop = 0;
    newBelow.hidden = true;
  };

  function showError(message) {
    errorBox.textContent = message;
    errorBox.hidden = false;
  }
  const hideError = () => { errorBox.hidden = true; };

  // ---------- Lock screens ----------
  function show(which) {
    screen = which;
    for (const box of [setupForm, unlockForm, waitingBox, unsupportedBox]) box.hidden = box !== which;
    lockBox.hidden = !which;
    scroller.hidden = Boolean(which);
    const ready = !which && !viewingHistory && current && unlocked.has(current);
    form.hidden = !ready;
    if (calls) calls.setReady(ready);
    for (const el of [input, fileInput, sendButton]) el.disabled = !ready;
    if (which) {
      newBelow.hidden = true;
      oldKeysBar.hidden = true;
      const first = which.querySelector('input');
      if (first) first.focus();
    }
    chat.querySelector('.lock-forget').hidden = unlocked.size === 0;
    chat.querySelector('.lock-state').textContent = current ? 'End-to-end encrypted' : 'No passphrase yet';
    const change = chat.querySelector('.lock-change');
    if (change) change.hidden = !current;
  }

  function formError(f, message) {
    const box = f.querySelector('.lock-error');
    box.textContent = message || '';
    box.hidden = !message;
  }

  function openSetup(changing) {
    setupForm.querySelector('.lock-title').textContent = changing ? 'Change the passphrase' : 'Lock this chat';
    setupForm.querySelector('.lock-submit').textContent = changing ? 'Change passphrase' : 'Lock chat';
    setupForm.querySelector('.lock-cancel').hidden = !changing;
    formError(setupForm, '');
    show(setupForm);
  }

  function openUnlock(version) {
    unlockTarget = version;
    const older = version !== current;
    unlockForm.querySelector('.lock-title').textContent = older ? 'Enter the earlier passphrase' : 'Enter the passphrase';
    unlockForm.querySelector('.lock-text').textContent = older
      ? 'Some older messages were sent before the passphrase was changed. Enter the passphrase that was used then.'
      : 'This chat is end-to-end encrypted. Ask the people in it for the passphrase.';
    unlockForm.querySelector('.lock-cancel').hidden = !older;
    formError(unlockForm, '');
    unlockForm.reset();
    show(unlockForm);
  }

  // Decides what to show: a lock screen, or the chat itself.
  function refresh() {
    if (!Lock || !Lock.supported) return show(unsupportedBox);
    if (!current) return canSetKey && !viewingHistory ? openSetup(false) : show(waitingBox);
    if (!unlocked.has(current)) return openUnlock(current);
    show(null);
    decryptAll();
  }

  setupForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const pass = setupForm.elements.pass.value;
    if (pass.trim().length < 10) return formError(setupForm, 'Use at least 10 characters.');
    if (pass !== setupForm.elements.pass2.value) return formError(setupForm, "The two passphrases don't match.");
    const button = setupForm.querySelector('.lock-submit');
    const label = button.textContent;
    button.disabled = true;
    button.textContent = 'Locking…';
    try {
      const made = await Lock.setup(pass, chatId);
      const body = new URLSearchParams({ _csrf: csrf, salt: made.salt, check: made.check, iterations: String(made.iterations) });
      if (setupForm.elements.wipe && setupForm.elements.wipe.checked) body.set('wipe', '1');
      const res = await fetch(`/chats/${chatId}/key`, {
        method: 'POST', body, headers: { Accept: 'application/json' }, credentials: 'same-origin',
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Could not save the passphrase. Try again.');
      keyInfo.set(data.version, { v: data.version, salt: made.salt, check: made.check, it: made.iterations });
      current = Math.max(current, data.version);
      unlocked.set(data.version, made.key);
      await Lock.keys.put(me, chatId, data.version, made.key);
      setupForm.reset();
      const wipe = setupForm.querySelector('.lock-wipe');
      if (wipe) wipe.remove();
      refresh();
    } catch (err) {
      formError(setupForm, err.message);
    } finally {
      button.disabled = false;
      button.textContent = label;
    }
  });

  unlockForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const pass = unlockForm.elements.pass.value;
    const info = keyInfo.get(unlockTarget);
    if (!info) return refresh();
    const button = unlockForm.querySelector('.lock-submit');
    button.disabled = true;
    button.textContent = 'Checking…';
    try {
      const key = await Lock.unlock(pass, chatId, info);
      if (!key) return formError(unlockForm, "That passphrase isn't right.");
      unlocked.set(info.v, key);
      await Lock.keys.put(me, chatId, info.v, key);
      // The same passphrase may have been reused for other versions.
      for (const other of keyInfo.values()) {
        if (unlocked.has(other.v)) continue;
        const k = await Lock.unlock(pass, chatId, other);
        if (k) {
          unlocked.set(other.v, k);
          await Lock.keys.put(me, chatId, other.v, k);
        }
      }
      refresh();
    } catch {
      formError(unlockForm, "Couldn't check that passphrase. Try again.");
    } finally {
      button.disabled = false;
      button.textContent = 'Unlock';
    }
  });

  lockBox.querySelectorAll('.lock-cancel').forEach((b) => b.addEventListener('click', refresh));
  oldKeysBar.querySelector('.old-keys-unlock').addEventListener('click', () => {
    const missing = [...keyInfo.keys()].filter((v) => !unlocked.has(v) && list.querySelector(`[data-kv="${v}"]`));
    if (missing.length) openUnlock(Math.max(...missing));
  });
  const changeButton = chat.querySelector('.lock-change');
  if (changeButton) {
    changeButton.addEventListener('click', () => {
      people.open = false;
      openSetup(true);
    });
  }
  chat.querySelector('.lock-forget').addEventListener('click', async () => {
    await Lock.keys.forgetChat(me, chatId);
    window.location.reload();
  });

  // ---------- Unscrambling ----------
  async function loadFile(slot, url, type, key) {
    if (!ALLOWED.includes(type)) {
      slot.textContent = 'Unsupported file';
      return;
    }
    try {
      const res = await fetch(url, { credentials: url.startsWith('/') ? 'same-origin' : 'omit' });
      if (!res.ok) throw new Error('Download failed');
      const blob = await Lock.decryptFile(key, chatId, await res.arrayBuffer(), type);
      const src = URL.createObjectURL(blob);
      let el;
      if (type.startsWith('image/')) {
        el = document.createElement('img');
        el.alt = 'Picture';
        el.dataset.lightbox = '';
      } else {
        el = document.createElement('video');
        el.controls = true;
        el.playsInline = true;
        el.preload = 'metadata';
      }
      el.src = src;
      slot.replaceWith(el);
    } catch {
      slot.classList.remove('loading');
      slot.textContent = "Couldn't open this file.";
    }
  }

  // A short description of a message, for reply quotes and the reply bar.
  const texts = new Map();
  function summarize(payload) {
    const t = typeof payload.t === 'string' ? payload.t.replace(/\s+/g, ' ').trim() : '';
    if (t) return t.length > 140 ? `${t.slice(0, 140)}…` : t;
    const files = Array.isArray(payload.f) ? payload.f : [];
    if (files.length > 1) return `${files.length} files`;
    if (files.length) return String(files[0] && files[0].m).startsWith('image/') ? '📷 Picture' : '🎬 Video';
    return 'Message';
  }

  async function decryptQuote(el) {
    const quote = el.querySelector('.msg-quote[data-qenc]');
    if (!quote || quote.dataset.done) return;
    const textEl = quote.querySelector('.quote-text');
    const key = unlocked.get(Number(quote.dataset.qkv));
    if (!key) {
      textEl.textContent = 'Encrypted with an earlier passphrase';
      return;
    }
    quote.dataset.done = '1';
    try {
      textEl.textContent = summarize(await Lock.decryptJson(key, chatId, quote.dataset.qenc));
    } catch {
      textEl.textContent = "Couldn't decrypt this message.";
    }
  }

  // ---------- Reactions ----------
  // Each reaction is scrambled with the message id inside, so the server can't move it.
  const reactionCache = new Map();
  async function readReaction(r, msgId) {
    const cacheKey = `${msgId}|${r.kv}|${r.b}`;
    if (reactionCache.has(cacheKey)) return reactionCache.get(cacheKey);
    const key = unlocked.get(Number(r.kv));
    if (!key) return null;
    let emoji = null;
    try {
      const p = await Lock.decryptJson(key, chatId, r.b);
      if (Number(p.m) === msgId && EMOJIS.includes(p.e)) emoji = p.e;
    } catch { /* not readable */ }
    reactionCache.set(cacheKey, emoji);
    return emoji;
  }
  const reactionsOf = (el) => {
    const box = el.querySelector('.msg-reacts');
    return box ? JSON.parse(box.dataset.reacts || '[]') : [];
  };
  let renderCount = 0;
  async function renderReactions(el) {
    const box = el.querySelector('.msg-reacts');
    if (!box) return;
    const turn = String(++renderCount);
    box.dataset.turn = turn;
    const msgId = Number(el.dataset.id);
    const groups = new Map();
    for (const r of reactionsOf(el)) {
      const emoji = await readReaction(r, msgId);
      if (!emoji) continue;
      if (!groups.has(emoji)) groups.set(emoji, []);
      groups.get(emoji).push(r);
    }
    if (box.dataset.turn !== turn) return; // a newer update is on its way
    box.replaceChildren(...EMOJIS.filter((e) => groups.has(e)).map((emoji) => {
      const who = groups.get(emoji);
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = who.some((r) => String(r.u) === me) ? 'react-chip mine' : 'react-chip';
      chip.dataset.emoji = emoji;
      chip.title = who.map((r) => r.n).join(', ');
      const count = document.createElement('span');
      count.textContent = who.length;
      chip.append(emoji, count);
      chip.setAttribute('aria-label', `${emoji} ${who.length}: ${chip.title}`);
      return chip;
    }));
  }
  function updateReaction(id, change) {
    const el = document.getElementById(`m${id}`);
    const box = el && el.querySelector('.msg-reacts');
    if (!box) return;
    const list = reactionsOf(el).filter((r) => String(r.u) !== String(change.u));
    if (!change.removed) list.push({ u: change.u, n: change.n, b: change.b, kv: change.kv });
    box.dataset.reacts = JSON.stringify(list);
    renderReactions(el);
  }
  async function react(el, emoji) {
    const msgId = Number(el.dataset.id);
    const mine = reactionsOf(el).find((r) => String(r.u) === me);
    const remove = Boolean(mine) && (await readReaction(mine, msgId)) === emoji;
    const key = unlocked.get(current);
    if (!remove && !key) return refresh();
    const body = new URLSearchParams({ _csrf: csrf });
    let b = null;
    if (remove) body.set('remove', '1');
    else {
      b = await Lock.encryptJson(key, chatId, { e: emoji, m: msgId });
      body.set('key_version', String(current));
      body.set('body', b);
    }
    try {
      const res = await fetch(`/chats/${chatId}/messages/${msgId}/react`, {
        method: 'POST', body, headers: { Accept: 'application/json' }, credentials: 'same-origin',
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Couldn't save that reaction.");
      updateReaction(msgId, remove ? { u: me, removed: true } : { u: me, n: meName, b, kv: current });
    } catch (err) {
      showError(err.message);
    }
  }

  // One emoji picker, moved to whichever message it's opened on.
  const picker = document.createElement('div');
  picker.className = 'react-picker';
  picker.setAttribute('role', 'menu');
  picker.hidden = true;
  for (const emoji of EMOJIS) {
    const b = document.createElement('button');
    b.type = 'button';
    b.dataset.emoji = emoji;
    b.textContent = emoji;
    b.setAttribute('aria-label', `React ${emoji}`);
    picker.append(b);
  }
  function closePicker() {
    const open = picker.closest('.msg');
    if (open) open.classList.remove('picking');
    picker.hidden = true;
  }
  function openPicker(el) {
    if (!picker.hidden && picker.closest('.msg') === el) return closePicker();
    closePicker();
    el.querySelector('.msg-tools').append(picker);
    el.classList.add('picking');
    picker.hidden = false;
  }

  async function decryptMessage(el) {
    decryptQuote(el);
    renderReactions(el);
    const body = el.querySelector('.msg-body[data-enc]');
    if (!body || body.dataset.done) return;
    const key = unlocked.get(Number(body.dataset.kv));
    const noteEl = body.querySelector('.enc-note');
    if (!key) {
      if (noteEl) noteEl.textContent = 'Encrypted with an earlier passphrase';
      return;
    }
    body.dataset.done = '1';
    let payload;
    try {
      payload = await Lock.decryptJson(key, chatId, body.dataset.enc);
    } catch {
      if (noteEl) noteEl.textContent = "Couldn't decrypt this message.";
      return;
    }
    const text = typeof payload.t === 'string' ? payload.t : '';
    texts.set(el.dataset.id, summarize(payload));
    // A reply names the message it answers inside the scrambled text. Hide a quote that doesn't match.
    const quote = el.querySelector('.msg-quote[data-quote]');
    if (quote && Number(payload.q) !== Number(quote.dataset.quote)) quote.remove();
    body.classList.remove('enc');
    if (text) body.replaceChildren(...linkify(text, mentionPeople()));
    else body.hidden = true;
    const box = el.querySelector('[data-files]');
    if (box) {
      const urls = JSON.parse(box.dataset.files);
      const types = Array.isArray(payload.f) ? payload.f : [];
      urls.forEach((url, i) => {
        const slot = document.createElement('div');
        slot.className = 'enc-file loading';
        slot.textContent = 'Decrypting…';
        box.append(slot);
        loadFile(slot, url, types[i] && types[i].m, key);
      });
    }
  }

  function decryptAll() {
    items().forEach((el) => decryptMessage(el));
    const missing = [...keyInfo.keys()].some((v) => !unlocked.has(v) && list.querySelector(`[data-enc][data-kv="${v}"]:not([data-done])`));
    oldKeysBar.hidden = !missing || Boolean(screen);
  }

  // ---------- Messages on screen ----------
  // Hide the name and picture on quick follow-up messages from the same person.
  function regroup() {
    let prev = null;
    for (const el of items()) {
      if (el.classList.contains('msg')) {
        const cont = prev && prev.classList.contains('msg') && prev.dataset.user === el.dataset.user &&
          Number(el.dataset.ts) - Number(prev.dataset.ts) < GROUP_MS;
        el.classList.toggle('cont', Boolean(cont));
      }
      prev = el;
    }
  }

  function addMessage(html, { mine = false } = {}) {
    const tpl = document.createElement('template');
    tpl.innerHTML = html.trim();
    const el = tpl.content.firstElementChild;
    if (!el || document.getElementById(el.id)) return;
    const stick = mine || atBottom();
    const oldTop = scroller.scrollTop;
    const oldHeight = scroller.scrollHeight;
    const id = Number(el.dataset.id);
    const later = [...items()].find((m) => Number(m.dataset.id) > id);
    if (later) later.before(el);
    else list.append(el);
    el.classList.add('flash-in');
    list.append(status); // "Seen by" and "typing" stay under the newest message
    const empty = list.querySelector('.msgs-empty');
    if (empty) empty.remove();
    regroup();
    decryptMessage(el);
    typing.delete(el.dataset.user);
    showTyping();
    showSeen();
    if (stick) toBottom();
    else {
      // Reading older messages: keep them still and offer a jump back down.
      scroller.scrollTop = oldTop - (scroller.scrollHeight - oldHeight);
      newBelow.hidden = false;
    }
  }

  function removeMessage(id) {
    const el = document.getElementById(`m${id}`);
    if (el) {
      if (picker.closest('.msg') === el) {
        closePicker();
        chat.append(picker);
      }
      el.remove();
    }
    list.querySelectorAll(`.msg-quote[data-quote="${Number(id)}"]`).forEach((q) => {
      const gone = document.createElement('span');
      gone.className = 'msg-quote quote-gone';
      gone.textContent = 'Original message was deleted';
      q.replaceWith(gone);
    });
    if (replyTo === Number(id)) cancelReply();
    regroup();
    showSeen();
  }

  // ---------- Seen by / typing ----------
  const seen = new Map(JSON.parse(chat.dataset.seen || '[]').map((s) => [String(s.u), s]));
  const typing = new Map(); // user id -> { n, until }
  const joinNames = (names) => (names.length <= 1 ? names.join('')
    : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`);
  function showSeen() {
    const all = list.querySelectorAll('.msg[data-id]');
    const last = all[all.length - 1];
    if (!last || viewingHistory) {
      seenLine.hidden = true;
      return;
    }
    const id = Number(last.dataset.id);
    const names = [...seen.values()]
      .filter((s) => String(s.u) !== me && String(s.u) !== last.dataset.user && Number(s.r) >= id)
      .map((s) => s.n);
    seenLine.hidden = !names.length;
    seenLine.textContent = !names.length ? '' : names.length > 4
      ? `Seen by ${names.slice(0, 3).join(', ')} and ${names.length - 3} others`
      : `Seen by ${joinNames(names)}`;
  }
  function showTyping() {
    const now = Date.now();
    for (const [u, t] of typing) if (t.until <= now) typing.delete(u);
    const names = [...typing.values()].map((t) => t.n);
    typingLine.hidden = !names.length;
    if (!names.length) typingLine.textContent = '';
    else if (names.length > 2) typingLine.textContent = 'Several people are typing…';
    else typingLine.textContent = `${joinNames(names)} ${names.length > 1 ? 'are' : 'is'} typing…`;
  }

  // ---------- Replies ----------
  let replyTo = null;
  function startReply(el) {
    replyTo = Number(el.dataset.id);
    const author = el.querySelector('.msg-head .author');
    replyBar.querySelector('.reply-bar-name').textContent = author ? author.textContent : '';
    replyBar.querySelector('.reply-bar-snippet').textContent = texts.get(el.dataset.id) || '';
    replyBar.hidden = false;
    input.focus();
  }
  function cancelReply() {
    replyTo = null;
    replyBar.hidden = true;
  }
  replyBar.querySelector('.reply-cancel').addEventListener('click', () => {
    cancelReply();
    input.focus();
  });
  // Jump to the message a reply quotes (from further back if it isn't loaded).
  function jumpTo(id) {
    const target = document.getElementById(`m${id}`);
    if (!target) {
      window.location.href = `/chats/${chatId}?before=${Number(id) + 1}`;
      return;
    }
    target.scrollIntoView({ block: 'center', behavior: 'smooth' });
    target.classList.remove('flash-hi');
    void target.offsetWidth; // restart the animation
    target.classList.add('flash-hi');
  }

  // Message tools: react, reply, quotes and reaction chips.
  list.addEventListener('click', (e) => {
    const tool = e.target.closest('.tool[data-act]');
    if (tool) {
      const el = tool.closest('.msg');
      if (tool.dataset.act === 'reply') {
        closePicker();
        startReply(el);
      } else openPicker(el);
      return;
    }
    const pick = e.target.closest('.react-picker button');
    if (pick) {
      const el = pick.closest('.msg');
      closePicker();
      el.classList.remove('tools-open');
      react(el, pick.dataset.emoji);
      return;
    }
    const chip = e.target.closest('.react-chip');
    if (chip) {
      react(chip.closest('.msg'), chip.dataset.emoji);
      return;
    }
    const quote = e.target.closest('.msg-quote[data-quote]');
    if (quote) {
      e.preventDefault();
      jumpTo(quote.dataset.quote);
      return;
    }
    // Phones have no hover: tapping a message shows its tools.
    const msg = e.target.closest('.msg');
    if (touchOnly && msg && !e.target.closest('a, button, img, video, form')) {
      const wasOpen = msg.classList.contains('tools-open');
      list.querySelectorAll('.msg.tools-open').forEach((m) => m.classList.remove('tools-open'));
      closePicker();
      msg.classList.toggle('tools-open', !wasOpen);
    }
  });
  document.addEventListener('click', (e) => {
    if (!picker.hidden && !e.target.closest('.react-picker, .tool[data-act="react"]')) closePicker();
  });

  // Tell the server what's been seen, for unread counts.
  let readUpTo = lastId();
  let readTimer = null;
  function markRead() {
    if (document.visibilityState !== 'visible' || !atBottom() || viewingHistory || screen) return;
    clearTimeout(readTimer);
    readTimer = setTimeout(() => {
      const upTo = lastId();
      if (upTo <= readUpTo) return;
      readUpTo = upTo;
      fetch(`/chats/${chatId}/read`, {
        method: 'POST',
        body: new URLSearchParams({ _csrf: csrf, upTo: String(upTo) }),
        credentials: 'same-origin',
      }).catch(() => {});
    }, 700);
  }
  document.addEventListener('visibilitychange', markRead);
  scroller.addEventListener('scroll', () => {
    if (atBottom()) {
      newBelow.hidden = true;
      markRead();
    }
  }, { passive: true });
  newBelow.addEventListener('click', toBottom);

  // Someone joined, left or renamed the group: update the name and people list.
  async function refreshPeople() {
    try {
      const res = await fetch(window.location.pathname, { credentials: 'same-origin' });
      if (!res.ok) return;
      const page = new DOMParser().parseFromString(await res.text(), 'text/html');
      const fresh = page.querySelector('.chat-title');
      if (fresh) chat.querySelector('.chat-title').replaceChildren(...fresh.childNodes);
      // Only the people list and member forms: the passphrase buttons keep their handlers.
      for (const sel of ['.people-list', '.people-add', '.people-rename']) {
        const now = page.querySelector(sel);
        const old = chat.querySelector(sel);
        if (now && old) old.replaceWith(now);
      }
      const name = page.querySelector('.chat-title h1');
      if (name) input.placeholder = `Message ${name.textContent}`;
    } catch { /* keep what's on screen */ }
  }

  // ---------- Live updates ----------
  // The browser reconnects by itself and the server sends what was missed.
  if (!viewingHistory && 'EventSource' in window) {
    const tab = window.XCCall ? `&tab=${window.XCCall.tab}` : '';
    const stream = new EventSource(`/chats/${chatId}/stream?after=${lastId()}${tab}`);
    if (window.XCCall) {
      calls = window.XCCall.attach({
        chat,
        stream,
        showError,
        key: () => (current && unlocked.has(current) ? { v: current, key: unlocked.get(current) } : null),
        keyFor: (v) => unlocked.get(v) || null,
      });
    }
    stream.addEventListener('msg', (e) => {
      const html = JSON.parse(e.data).html;
      addMessage(html);
      markRead();
      if (html.includes('msg-note')) refreshPeople();
    });
    stream.addEventListener('delete', (e) => removeMessage(JSON.parse(e.data).id));
    stream.addEventListener('react', (e) => {
      const change = JSON.parse(e.data);
      updateReaction(change.id, change);
    });
    stream.addEventListener('seen', (e) => {
      const s = JSON.parse(e.data);
      const before = seen.get(String(s.u));
      seen.set(String(s.u), { ...s, r: Math.max(Number(s.r), before ? Number(before.r) : 0) });
      showSeen();
    });
    stream.addEventListener('typing', (e) => {
      const t = JSON.parse(e.data);
      typing.set(String(t.u), { n: t.n, until: Date.now() + 6000 });
      showTyping();
      setTimeout(showTyping, 6100);
    });
    stream.addEventListener('key', (e) => {
      const k = JSON.parse(e.data);
      keyInfo.set(k.v, k);
      if (k.v > current) current = k.v;
      if (screen !== setupForm) refresh();
    });
    // A page the browser keeps in its back/forward cache lets go of its connection;
    // if it comes back, it reloads to catch up.
    window.addEventListener('pagehide', () => stream.close());
    window.addEventListener('pageshow', (e) => { if (e.persisted) window.location.reload(); });
    stream.addEventListener('gone', (e) => {
      stream.close();
      if (calls) calls.hangUp(false);
      showError(`${JSON.parse(e.data).reason} Taking you back to your chats…`);
      form.querySelectorAll('textarea, button, input').forEach((el) => { el.disabled = true; });
      setTimeout(() => { window.location.href = '/chats'; }, 2500);
    });
  }

  // ---------- Sending ----------
  // Grow the message box with its text.
  const autosize = () => {
    input.style.height = 'auto';
    input.style.height = `${Math.min(input.scrollHeight + 2, 160)}px`;
  };
  input.addEventListener('input', autosize);

  // Enter sends, Shift+Enter makes a new line. On phones Enter is a new line. Escape cancels a reply.
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && !touchOnly) {
      e.preventDefault();
      form.requestSubmit();
    } else if (e.key === 'Escape' && replyTo) {
      e.preventDefault();
      cancelReply();
    }
  });
  // Let the others know someone is typing (at most every 3 seconds).
  let typingSent = 0;
  input.addEventListener('input', () => {
    if (!input.value.trim() || Date.now() - typingSent < 3000) return;
    typingSent = Date.now();
    fetch(`/chats/${chatId}/typing`, {
      method: 'POST', body: new URLSearchParams({ _csrf: csrf }), credentials: 'same-origin',
    }).catch(() => {});
  });

  function clearFiles() {
    fileInput.value = '';
    preview.replaceChildren();
    attach.classList.remove('has-files');
  }
  function fileProblem(files) {
    if (files.length > maxFiles) return `You can attach up to ${maxFiles} files.`;
    const wrongType = files.find((f) => !ALLOWED.includes(f.type));
    if (wrongType) return `"${wrongType.name}" isn't a JPG, PNG, GIF, WEBP picture or an MP4, WEBM, MOV video.`;
    const big = files.find((f) => f.size > maxBytes);
    if (big) return `"${big.name}" is too big. Encrypted chats take files up to ${fileInput.dataset.maxMb} MB each.`;
    return '';
  }
  const addRemove = () => {
    if (preview.querySelector('.clear-files')) return;
    const clear = document.createElement('button');
    clear.type = 'button';
    clear.className = 'link clear-files';
    clear.textContent = 'Remove';
    clear.addEventListener('click', clearFiles);
    preview.append(clear);
  };
  fileInput.addEventListener('change', async () => {
    attach.classList.toggle('has-files', fileInput.files.length > 0);
    if (!fileInput.files.length) return;
    addRemove();
    // Photos are made smaller first (see shrinkImage), so judge the sizes after that.
    await filesReady(fileInput);
    if (!fileInput.files.length) return;
    addRemove(); // the preview was redrawn with the smaller sizes
    const problem = fileProblem([...fileInput.files]);
    if (problem) showError(problem);
    else hideError();
  });

  let sending = false;
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (sending) return;
    const key = unlocked.get(current);
    if (!key) return refresh();
    const text = input.value.trim();
    const files = [...fileInput.files];
    if (!text && !files.length) {
      input.focus();
      return;
    }
    const problem = fileProblem(files);
    if (problem) return showError(problem);
    sending = true;
    sendButton.disabled = true;
    hideError();
    const finish = () => {
      sending = false;
      sendButton.disabled = false;
      sendButton.textContent = 'Send';
    };

    // Scramble everything on this device first.
    let data;
    try {
      if (files.length) sendButton.textContent = 'Encrypting…';
      data = new FormData();
      data.append('_csrf', csrf);
      data.append('key_version', String(current));
      const payload = { t: text, f: files.map((f) => ({ m: f.type })) };
      if (replyTo) {
        payload.q = replyTo;
        data.append('reply_to', String(replyTo));
      }
      data.append('body', await Lock.encryptJson(key, chatId, payload));
      for (const f of files) data.append('media', await Lock.encryptFile(key, chatId, f), 'file.bin');
    } catch {
      showError("Couldn't encrypt that. Try again.");
      finish();
      return;
    }

    const xhr = new XMLHttpRequest();
    xhr.open('POST', form.action);
    xhr.setRequestHeader('Accept', 'application/json');
    if (files.length) {
      xhr.upload.addEventListener('progress', (ev) => {
        if (ev.lengthComputable) sendButton.textContent = `${Math.round((ev.loaded / ev.total) * 100)}%`;
      });
    }
    xhr.addEventListener('load', () => {
      let res = {};
      try { res = JSON.parse(xhr.responseText); } catch { /* not JSON */ }
      if (xhr.status === 200 && res.html) {
        input.value = '';
        autosize();
        clearFiles();
        cancelReply();
        typingSent = 0;
        addMessage(res.html, { mine: true });
        readUpTo = Math.max(readUpTo, res.id);
      } else {
        showError(res.error || 'Could not send that. Try again.');
      }
      finish();
      if (!touchOnly) input.focus();
    });
    xhr.addEventListener('error', () => {
      showError("Couldn't reach the site. Check your connection and try again.");
      finish();
    });
    xhr.send(data);
  });

  // Delete messages without reloading (runs after the "Are you sure?" check above).
  document.addEventListener('submit', async (e) => {
    const del = e.target.closest('.msg-delete');
    if (!del || e.defaultPrevented || !chat.contains(del)) return;
    e.preventDefault();
    try {
      const res = await fetch(del.action, {
        method: 'POST',
        headers: { Accept: 'application/json' },
        body: new URLSearchParams(new FormData(del)),
        credentials: 'same-origin',
      });
      if (!res.ok) throw new Error('Delete failed');
      removeMessage(del.closest('[data-id]').dataset.id);
    } catch {
      del.submit();
    }
  });

  // Load older messages in place.
  list.addEventListener('click', async (e) => {
    const link = e.target.closest('.load-older');
    if (!link) return;
    e.preventDefault();
    link.textContent = 'Loading…';
    try {
      const res = await fetch(link.href, { headers: { Accept: 'application/json' }, credentials: 'same-origin' });
      if (!res.ok) throw new Error('Load failed');
      const data = await res.json();
      const tpl = document.createElement('template');
      tpl.innerHTML = data.html;
      link.after(tpl.content);
      regroup();
      decryptAll();
      if (data.hasMore && data.firstId) {
        link.href = `/chats/${chatId}?before=${data.firstId}`;
        link.textContent = 'Load older messages';
      } else {
        link.remove();
      }
    } catch {
      window.location.href = link.href;
    }
  });

  // Close the people panel when clicking elsewhere.
  document.addEventListener('click', (e) => {
    if (people.open && !people.contains(e.target)) people.open = false;
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && people.open) people.open = false;
  });

  // Start: pick up keys saved on this device, then show the chat or a lock screen.
  (async () => {
    if (Lock && Lock.supported) {
      for (const v of keyInfo.keys()) {
        const key = await Lock.keys.get(me, chatId, v);
        if (key) unlocked.set(v, key);
      }
    }
    refresh();
    showSeen();
  })();
}
