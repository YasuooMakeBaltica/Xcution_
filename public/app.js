// Ask before destructive actions (forms with data-confirm).
document.addEventListener('submit', (e) => {
  const form = e.target;
  if (form.dataset.confirm && !window.confirm(form.dataset.confirm)) {
    e.preventDefault();
    return;
  }
  // Show a busy state on upload buttons so people don't double-submit.
  const busy = form.querySelector('[data-busy]');
  if (busy) {
    busy.disabled = true;
    busy.textContent = busy.dataset.busy;
  }
});

// Copy buttons (admin invite codes).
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

// Preview selected images/videos before posting.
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
