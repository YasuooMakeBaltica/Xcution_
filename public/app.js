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
