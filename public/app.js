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

// ---- Preview selected images/videos before posting ----
const IMAGE_MAX = 10 * 1024 * 1024;
const VIDEO_MAX = 100 * 1024 * 1024;
document.querySelectorAll('input[type=file][data-preview]').forEach((input) => {
  const box = document.querySelector(input.dataset.preview);
  input.addEventListener('change', () => {
    box.replaceChildren();
    for (const file of input.files) {
      const fig = document.createElement('figure');
      const isVideo = file.type.startsWith('video/');
      const el = document.createElement(isVideo ? 'video' : 'img');
      el.src = URL.createObjectURL(file);
      if (isVideo) el.muted = true;
      const cap = document.createElement('figcaption');
      const mb = (file.size / 1024 / 1024).toFixed(1);
      const tooBig = file.size > (isVideo ? VIDEO_MAX : IMAGE_MAX);
      cap.textContent = tooBig ? `Too big (${mb} MB)` : `${file.name} · ${mb} MB`;
      if (tooBig) fig.classList.add('too-big');
      fig.append(el, cap);
      box.append(fig);
    }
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
  input.addEventListener('input', () => {
    const q = input.value.trim().toLowerCase();
    list.querySelectorAll('[data-name]').forEach((item) => { item.hidden = Boolean(q) && !item.dataset.name.includes(q); });
  });
});

// ---- Chats: live messages, sending without reloading, older messages ----
const chatBox = document.querySelector('[data-chat]');
if (chatBox) setUpChat(chatBox);

function setUpChat(chat) {
  const chatId = chat.dataset.chat;
  const csrf = chat.dataset.csrf;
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
  const maxFiles = Number(fileInput.dataset.max) || 4;
  const GROUP_MS = 5 * 60 * 1000;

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
    const empty = list.querySelector('.msgs-empty');
    if (empty) empty.remove();
    regroup();
    if (stick) toBottom();
    else {
      // Reading older messages: keep them still and offer a jump back down.
      scroller.scrollTop = oldTop - (scroller.scrollHeight - oldHeight);
      newBelow.hidden = false;
    }
  }

  function removeMessage(id) {
    const el = document.getElementById(`m${id}`);
    if (el) el.remove();
    regroup();
  }

  function showError(message) {
    errorBox.textContent = message;
    errorBox.hidden = false;
  }
  const hideError = () => { errorBox.hidden = true; };

  // Tell the server what's been seen, for unread counts.
  let readUpTo = lastId();
  let readTimer = null;
  function markRead() {
    if (document.visibilityState !== 'visible' || !atBottom() || viewingHistory) return;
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

  // Live updates. The browser reconnects by itself and the server sends what was missed.
  let stream = null;
  if (!viewingHistory && 'EventSource' in window) {
    stream = new EventSource(`/chats/${chatId}/stream?after=${lastId()}`);
    stream.addEventListener('msg', (e) => {
      const html = JSON.parse(e.data).html;
      addMessage(html);
      markRead();
      if (html.includes('msg-note')) refreshPeople();
    });
    stream.addEventListener('delete', (e) => removeMessage(JSON.parse(e.data).id));
    stream.addEventListener('gone', (e) => {
      stream.close();
      showError(`${JSON.parse(e.data).reason} Taking you back to your chats…`);
      form.querySelectorAll('textarea, button, input').forEach((el) => { el.disabled = true; });
      setTimeout(() => { window.location.href = '/chats'; }, 2500);
    });
  }

  // Someone joined, left or renamed the group: update the name and people list.
  async function refreshPeople() {
    try {
      const res = await fetch(window.location.pathname, { credentials: 'same-origin' });
      if (!res.ok) return;
      const page = new DOMParser().parseFromString(await res.text(), 'text/html');
      for (const sel of ['.chat-title', '.people-panel']) {
        const fresh = page.querySelector(sel);
        const current = chat.querySelector(sel);
        if (fresh && current) current.replaceChildren(...fresh.childNodes);
      }
      const name = page.querySelector('.chat-title h1');
      if (name) input.placeholder = `Message ${name.textContent}`;
    } catch { /* keep what's on screen */ }
  }

  // Grow the message box with its text.
  const autosize = () => {
    input.style.height = 'auto';
    input.style.height = `${Math.min(input.scrollHeight + 2, 160)}px`;
  };
  input.addEventListener('input', autosize);

  // Enter sends, Shift+Enter makes a new line. On phones Enter is a new line.
  const touchOnly = window.matchMedia('(hover: none)').matches;
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && !touchOnly) {
      e.preventDefault();
      form.requestSubmit();
    }
  });

  function clearFiles() {
    fileInput.value = '';
    preview.replaceChildren();
    attach.classList.remove('has-files');
  }
  fileInput.addEventListener('change', () => {
    attach.classList.toggle('has-files', fileInput.files.length > 0);
    if (!fileInput.files.length) return;
    const clear = document.createElement('button');
    clear.type = 'button';
    clear.className = 'link clear-files';
    clear.textContent = 'Remove';
    clear.addEventListener('click', clearFiles);
    preview.append(clear);
    if (fileInput.files.length > maxFiles) showError(`You can attach up to ${maxFiles} files.`);
    else hideError();
  });

  if (!viewingHistory) {
    let sending = false;
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      if (sending) return;
      const hasFiles = fileInput.files.length > 0;
      if (!input.value.trim() && !hasFiles) {
        input.focus();
        return;
      }
      if (fileInput.files.length > maxFiles) {
        showError(`You can attach up to ${maxFiles} files.`);
        return;
      }
      sending = true;
      sendButton.disabled = true;
      hideError();
      const xhr = new XMLHttpRequest();
      xhr.open('POST', form.action);
      xhr.setRequestHeader('Accept', 'application/json');
      if (hasFiles) {
        xhr.upload.addEventListener('progress', (ev) => {
          if (ev.lengthComputable) sendButton.textContent = `${Math.round((ev.loaded / ev.total) * 100)}%`;
        });
      }
      const finish = () => {
        sending = false;
        sendButton.disabled = false;
        sendButton.textContent = 'Send';
      };
      xhr.addEventListener('load', () => {
        let data = {};
        try { data = JSON.parse(xhr.responseText); } catch { /* not JSON */ }
        if (xhr.status === 200 && data.html) {
          input.value = '';
          autosize();
          clearFiles();
          addMessage(data.html, { mine: true });
          readUpTo = Math.max(readUpTo, data.id);
        } else {
          showError(data.error || 'Could not send that. Try again.');
        }
        finish();
        if (!touchOnly) input.focus();
      });
      xhr.addEventListener('error', () => {
        showError("Couldn't reach the site. Check your connection and try again.");
        finish();
      });
      xhr.send(new FormData(form));
    });
  }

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
  const people = chat.querySelector('.chat-people');
  document.addEventListener('click', (e) => {
    if (people.open && !people.contains(e.target)) people.open = false;
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && people.open) people.open = false;
  });
}
