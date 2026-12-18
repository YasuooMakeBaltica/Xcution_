'use strict';
// Voice and video calls (on chat pages) and the "incoming call" popup (on every page).
//
// Browsers in a call connect straight to each other (WebRTC), everyone to
// everyone, so a call holds at most 5 people. Sound and video are always
// encrypted between the devices. The server only passes on the setup messages
// (offers, answers and network addresses), and those are encrypted with the
// chat's passphrase key before they leave the browser, so the server can't
// listen in or redirect a call. The server side is in src/calls.js.
(() => {
  const me = document.body.dataset.me || '';
  const csrf = document.body.dataset.csrf || '';
  const TAB = [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, '0')).join('');
  const AUDIO = { echoCancellation: true, noiseSuppression: true, autoGainControl: true };
  const VIDEO = { width: { ideal: 640 }, height: { ideal: 480 }, frameRate: { ideal: 24, max: 30 }, facingMode: 'user' };
  const VIDEO_BITRATE = 600000; // per person: everyone sends to everyone, so keep it light for phones
  const PHONE_ICON = '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72c.13.96.36 1.9.7 2.81a2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45c.91.34 1.85.57 2.81.7A2 2 0 0 1 22 16.92z"/></svg>';

  const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

  function post(url, data) {
    return fetch(url, {
      method: 'POST',
      body: new URLSearchParams({ _csrf: csrf, ...data }),
      headers: { Accept: 'application/json' },
      credentials: 'same-origin',
    });
  }

  // ---------- Ringing ----------
  const rings = new Map(); // call id -> { el, stopSound, timer }
  let controller = null; // the call of the chat that's open on this page, if any

  // Two-tone chime every 2.5 seconds, and a buzz on phones.
  async function ringtone() {
    const AC = window.AudioContext || window.webkitAudioContext;
    let ac = null;
    if (AC) {
      try {
        ac = new AC();
        if (ac.state !== 'running') await Promise.race([ac.resume(), sleep(400)]);
      } catch { ac = null; }
      if (ac && ac.state !== 'running') {
        ac.close().catch(() => {});
        ac = null; // the browser won't play sound before you've tapped the page
      }
    }
    const buzz = Boolean(navigator.vibrate) && (!navigator.userActivation || navigator.userActivation.hasBeenActive);
    if (!ac && !buzz) return null;
    let timer = null;
    const once = () => {
      if (ac) {
        const t = ac.currentTime + 0.05;
        for (const [at, freq] of [[0, 880], [0.2, 660], [0.55, 880], [0.75, 660]]) {
          const osc = ac.createOscillator();
          const gain = ac.createGain();
          osc.type = 'sine';
          osc.frequency.value = freq;
          gain.gain.setValueAtTime(0.0001, t + at);
          gain.gain.exponentialRampToValueAtTime(0.2, t + at + 0.02);
          gain.gain.exponentialRampToValueAtTime(0.0001, t + at + 0.18);
          osc.connect(gain);
          gain.connect(ac.destination);
          osc.start(t + at);
          osc.stop(t + at + 0.2);
        }
      }
      if (buzz) navigator.vibrate([200, 100, 200]);
      timer = setTimeout(once, 2500);
    };
    once();
    return () => {
      clearTimeout(timer);
      if (ac) ac.close().catch(() => {});
      if (buzz) navigator.vibrate(0);
    };
  }

  // With the site open in several tabs, only one of them makes the sound.
  function playRing(callId) {
    let release = () => {};
    const finished = new Promise((resolve) => { release = resolve; });
    const ring = async () => {
      const stop = await ringtone();
      await finished;
      if (stop) stop();
    };
    if (navigator.locks) {
      navigator.locks.request(`xcution-ring-${callId}`, { ifAvailable: true }, (lock) => (lock ? ring() : null)).catch(() => {});
    } else {
      ring();
    }
    return () => release();
  }

  function button(text, className) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = className;
    b.textContent = text;
    return b;
  }

  // info: { call, chat, name, from, video, quiet, ms }. Quiet calls (Public and
  // Admins) only show the popup; group calls ring.
  function showRing(info) {
    if (!info || !info.call || rings.has(info.call)) return;
    if (controller && controller.inCall(info.call)) return;
    const el = document.createElement('div');
    el.className = 'ring';
    el.setAttribute('role', 'alertdialog');
    el.setAttribute('aria-label', `${info.from} ${info.quiet ? 'started a call' : 'is calling'}`);
    const icon = document.createElement('span');
    icon.className = 'ring-icon';
    icon.innerHTML = PHONE_ICON;
    const text = document.createElement('div');
    text.className = 'ring-text';
    const who = document.createElement('strong');
    who.textContent = info.from;
    const what = document.createTextNode(info.quiet ? ` started a ${info.video ? 'video ' : ''}call` : ` is calling${info.video ? ' (video)' : ''}`);
    const where = document.createElement('small');
    where.textContent = info.name;
    text.append(who, what, where);
    const no = button(info.quiet ? 'Dismiss' : 'Decline', 'btn btn-small btn-ghost');
    const yes = button('Join', 'btn btn-small');
    el.append(icon, text, no, yes);
    document.body.append(el);
    const stopSound = info.quiet ? () => {} : playRing(info.call);
    const timer = setTimeout(() => stopRing(info.call), info.ms > 0 ? info.ms : 30000);
    rings.set(info.call, { el, stopSound, timer });
    no.addEventListener('click', () => {
      stopRing(info.call);
      post(`/chats/${info.chat}/call/decline`, {}).catch(() => {});
    });
    yes.addEventListener('click', () => {
      stopRing(info.call);
      if (controller && controller.chatId === String(info.chat)) controller.join(info.video);
      else window.location.href = `/chats/${info.chat}#${info.video ? 'join-video' : 'join'}`;
    });
  }

  function stopRing(callId) {
    const r = rings.get(callId);
    if (!r) return;
    rings.delete(callId);
    clearTimeout(r.timer);
    r.stopSound();
    r.el.remove();
  }

  function listenForRings(stream) {
    stream.addEventListener('ring', (e) => showRing(JSON.parse(e.data)));
    stream.addEventListener('ring-stop', (e) => stopRing(JSON.parse(e.data).call));
  }

  // ---------- The call on a chat page ----------
  // Set up by app.js once the chat's live stream is open.
  // key(): the current passphrase key { v, key } (or null); keyFor(v): an older one.
  function attach({ chat, stream, key, keyFor, showError }) {
    const Lock = window.XCLock;
    const chatId = chat.dataset.chat;
    const startBox = chat.querySelector('.call-start');
    const bar = chat.querySelector('.call-bar');
    const barText = bar.querySelector('.call-bar-text');
    const panel = chat.querySelector('.call-panel');
    const grid = panel.querySelector('.call-grid');
    const note = panel.querySelector('.call-note');
    const clock = panel.querySelector('.call-clock');
    const soundButton = panel.querySelector('.call-sound');
    const micButton = panel.querySelector('[data-call-mic]');
    const camButton = panel.querySelector('[data-call-cam]');
    const bigButton = panel.querySelector('[data-call-big]');
    const template = chat.querySelector('#call-tile');
    const supported = Boolean(window.RTCPeerConnection && navigator.mediaDevices && navigator.mediaDevices.getUserMedia
      && Lock && Lock.supported);

    let state = JSON.parse(chat.dataset.call || '{"id":null,"people":[]}'); // as the server last told us
    let ready = false; // the passphrase is unlocked
    let joined = null; // { id } of the call we're in
    let joining = false;
    let joinWait = null; // setup messages wait for our own "join" to finish
    let inbox = Promise.resolve(); // setup messages, handled one at a time
    let iceServers = [];
    let local = null; // { mic, cam } tracks
    let micOn = true;
    let camOn = false;
    let camBusy = false;
    let audio = null; // AudioContext, to see who's talking
    let tick = null;
    let startedAt = Date.now();
    let noteTimer = null;
    const peers = new Map(); // user id -> { pc, iOffer, waiting, out, queue, tries }
    const tiles = new Map(); // user id (or 'me') -> tile
    const meters = new Map(); // user id (or 'me') -> { an, buf, level }

    const person = (u) => state.people.find((p) => String(p.u) === String(u));

    function say(message, ms) {
      clearTimeout(noteTimer);
      note.textContent = message || '';
      if (message && ms) noteTimer = setTimeout(() => { note.textContent = ''; }, ms);
    }

    function render() {
      const live = Boolean(state.id && state.people.length);
      const usable = supported && ready;
      const inIt = Boolean(joined) || joining;
      startBox.hidden = !usable || inIt || live;
      bar.hidden = !usable || inIt || !live;
      panel.hidden = !inIt;
      chat.classList.toggle('in-call', inIt);
      if (!inIt) chat.classList.remove('call-big');
      if (live && !inIt) {
        const names = state.people.map((p) => (String(p.u) === String(me) ? 'you (another tab)' : p.n));
        const full = state.people.length >= 5;
        barText.textContent = `${full ? 'Call is full' : 'Call going on'} · ${names.slice(0, 3).join(', ')}${names.length > 3 ? ` and ${names.length - 3} more` : ''}`;
        bar.querySelectorAll('[data-call-join]').forEach((b) => { b.disabled = full; });
      }
      micButton.setAttribute('aria-pressed', String(!micOn));
      micButton.title = micOn ? 'Mute' : 'Unmute';
      micButton.setAttribute('aria-label', micButton.title);
      camButton.setAttribute('aria-pressed', String(!camOn));
      camButton.title = camOn ? 'Turn camera off' : 'Turn camera on';
      camButton.setAttribute('aria-label', camButton.title);
      const big = chat.classList.contains('call-big');
      bigButton.setAttribute('aria-pressed', String(big));
      bigButton.title = big ? 'Smaller' : 'Bigger';
      if (joined) syncTiles();
    }

    // ----- Tiles -----
    function makeTile(id, name) {
      const tile = template.content.firstElementChild.cloneNode(true);
      tile.dataset.u = id;
      tile.querySelector('.call-name span').textContent = name;
      const face = [...chat.querySelectorAll('.people-list .who')]
        .find((a) => a.querySelector('span') && a.querySelector('span').textContent === (id === 'me' ? chat.dataset.meName : name));
      const avatar = face && face.querySelector('.avatar');
      if (avatar) {
        const copy = avatar.cloneNode(true);
        copy.classList.remove('avatar-xs');
        copy.classList.add('avatar-md');
        tile.querySelector('.call-letter').replaceWith(copy);
      } else {
        tile.querySelector('.call-letter').textContent = (name || '?').charAt(0).toUpperCase();
      }
      if (id === 'me') tile.classList.add('call-me');
      grid.append(tile);
      tiles.set(id, tile);
      return tile;
    }

    function setTileState(id, s) {
      const tile = tiles.get(id);
      if (!tile) return;
      tile.dataset.state = s;
      tile.querySelector('.call-state').textContent = {
        new: 'Connecting…', connecting: 'Connecting…', disconnected: 'Reconnecting…', failed: "Couldn't connect",
      }[s] || '';
    }

    // Tiles follow the server's list; the camera and mic icons follow what each person said.
    function syncTiles() {
      const here = new Set(state.people.map((p) => String(p.u)).filter((u) => u !== String(me)));
      for (const id of [...tiles.keys()]) {
        if (id !== 'me' && !here.has(id)) {
          tiles.get(id).remove();
          tiles.delete(id);
          meters.delete(id);
        }
      }
      if (!tiles.has('me')) makeTile('me', 'You');
      for (const p of state.people) {
        const id = String(p.u);
        if (id === String(me)) continue;
        const tile = tiles.get(id) || makeTile(id, p.n);
        if (!tile.dataset.state) setTileState(id, 'new');
        tile.classList.toggle('cam-on', Boolean(p.cam));
        tile.classList.toggle('mic-off', !p.mic);
      }
      const mine = tiles.get('me');
      mine.classList.toggle('cam-on', camOn);
      mine.classList.toggle('mic-off', !micOn);
      grid.dataset.count = String(tiles.size);
    }

    function showTrack(u, track) {
      const tile = tiles.get(u) || makeTile(u, (person(u) || {}).n || '');
      if (track.kind === 'audio') {
        const el = tile.querySelector('audio');
        el.srcObject = new MediaStream([track]);
        const playing = el.play();
        if (playing) playing.catch(() => { soundButton.hidden = false; });
        meter(u, track);
      } else {
        const v = tile.querySelector('video');
        v.srcObject = new MediaStream([track]);
        v.play().catch(() => {});
      }
    }

    function showLocalVideo() {
      const v = tiles.get('me') && tiles.get('me').querySelector('video');
      if (!v) return;
      v.srcObject = local && local.cam ? new MediaStream([local.cam]) : null;
      if (v.srcObject) v.play().catch(() => {});
    }

    // Who's talking: a ring around their tile.
    function meter(id, track) {
      if (!audio) return;
      try {
        const source = audio.createMediaStreamSource(new MediaStream([track]));
        const an = audio.createAnalyser();
        an.fftSize = 2048;
        source.connect(an);
        meters.set(id, { an, buf: new Uint8Array(an.fftSize), level: 0 });
      } catch { /* just no ring */ }
    }

    function measure() {
      for (const [id, m] of meters) {
        m.an.getByteTimeDomainData(m.buf);
        let sum = 0;
        for (const x of m.buf) sum += ((x - 128) / 128) ** 2;
        m.level = Math.max(Math.sqrt(sum / m.buf.length), m.level * 0.85);
        const tile = tiles.get(id);
        const muted = id === 'me' ? !micOn : tile && tile.classList.contains('mic-off');
        if (tile) tile.classList.toggle('speaking', m.level > 0.035 && !muted);
      }
      const s = Math.max(0, Math.floor((Date.now() - startedAt) / 1000));
      const h = Math.floor(s / 3600);
      const mm = String(Math.floor((s % 3600) / 60));
      const ss = String(s % 60).padStart(2, '0');
      const time = h ? `${h}:${mm.padStart(2, '0')}:${ss}` : `${mm}:${ss}`;
      if (clock.textContent !== time) clock.textContent = time;
    }

    // ----- Connections -----
    const videoSender = (pc) => {
      const t = pc.getTransceivers().find((x) => x.receiver.track && x.receiver.track.kind === 'video');
      return t ? t.sender : null;
    };

    function closePeer(u) {
      const peer = peers.get(u);
      if (!peer) return;
      peers.delete(u);
      clearTimeout(peer.flushTimer);
      peer.pc.onicecandidate = null;
      peer.pc.ontrack = null;
      peer.pc.onconnectionstatechange = null;
      peer.pc.close();
    }

    function makePeer(u, iOffer, tries = 0) {
      closePeer(u);
      const pc = new RTCPeerConnection({ iceServers });
      const peer = { u, pc, iOffer, tries, waiting: [], out: [], flushTimer: null, queue: Promise.resolve() };
      peers.set(u, peer);
      pc.onicecandidate = (e) => {
        if (e.candidate) peer.out.push(e.candidate.toJSON());
        clearTimeout(peer.flushTimer);
        peer.flushTimer = setTimeout(() => flushCandidates(peer), e.candidate ? 150 : 0);
      };
      pc.ontrack = (e) => showTrack(u, e.track);
      pc.onconnectionstatechange = () => {
        if (peers.get(u) !== peer) return;
        const s = pc.connectionState;
        setTileState(u, s);
        if (s === 'connected') {
          const sender = videoSender(pc);
          if (sender) {
            const params = sender.getParameters();
            if (params.encodings && params.encodings.length) {
              params.encodings[0].maxBitrate = VIDEO_BITRATE;
              sender.setParameters(params).catch(() => {});
            }
          }
        }
        // The one who started this connection tries again (twice) with a fresh one.
        if (s === 'failed' && peer.iOffer && peer.tries < 2) {
          setTimeout(() => { if (peers.get(u) === peer && joined) offerTo(u, peer.tries + 1).catch(() => {}); }, 1000);
        }
      };
      setTileState(u, 'new');
      return peer;
    }

    function flushCandidates(peer) {
      if (!peer.out.length || peers.get(peer.u) !== peer) return;
      signal(peer, { t: 'ice', cands: peer.out.splice(0) });
    }

    // Encrypts a setup message for one person and sends it, in order.
    function signal(peer, message) {
      const k = key();
      const callId = joined && joined.id;
      if (!k || !callId) return;
      peer.queue = peer.queue.then(async () => {
        const body = await Lock.encryptJson(k.key, chatId, { ...message, c: callId, f: String(me), to: peer.u });
        const res = await post(`/chats/${chatId}/call/signal`, { tab: TAB, to: peer.u, kv: String(k.v), body });
        if (res.status === 409 && message.t !== 'ice') say((await res.json().catch(() => ({}))).error || '', 6000);
      }).catch(() => {});
    }

    // We joined after them: we start the connection.
    async function offerTo(u, tries = 0) {
      const peer = makePeer(u, true, tries);
      peer.pc.addTransceiver(local.mic, { direction: 'sendrecv' });
      // Always a video slot, so the camera can go on and off without starting over.
      peer.pc.addTransceiver(local.cam || 'video', { direction: 'sendrecv' });
      await peer.pc.setLocalDescription(await peer.pc.createOffer());
      signal(peer, { t: 'offer', sdp: peer.pc.localDescription.sdp });
    }

    async function addWaiting(peer) {
      for (const c of peer.waiting.splice(0)) await peer.pc.addIceCandidate(c).catch(() => {});
    }

    async function receive({ from, kv, body }) {
      if (!joined || !local) return;
      const k = keyFor(Number(kv));
      if (!k) return;
      let msg;
      try {
        msg = await Lock.decryptJson(k, chatId, body);
      } catch {
        return; // not from someone with the passphrase
      }
      const u = String(from);
      if (!msg || msg.c !== joined.id || String(msg.f) !== u || String(msg.to) !== String(me)) return;
      if (msg.t === 'offer' && typeof msg.sdp === 'string') {
        const peer = makePeer(u, false);
        await peer.pc.setRemoteDescription({ type: 'offer', sdp: msg.sdp });
        for (const t of peer.pc.getTransceivers()) {
          t.direction = 'sendrecv';
          const track = t.receiver.track.kind === 'audio' ? local.mic : local.cam;
          if (track) await t.sender.replaceTrack(track);
        }
        await peer.pc.setLocalDescription(await peer.pc.createAnswer());
        signal(peer, { t: 'answer', sdp: peer.pc.localDescription.sdp });
        await addWaiting(peer);
      } else if (msg.t === 'answer' && typeof msg.sdp === 'string') {
        const peer = peers.get(u);
        if (!peer || peer.pc.signalingState !== 'have-local-offer') return;
        await peer.pc.setRemoteDescription({ type: 'answer', sdp: msg.sdp });
        await addWaiting(peer);
      } else if (msg.t === 'ice' && Array.isArray(msg.cands)) {
        const peer = peers.get(u);
        if (!peer) return;
        if (!peer.pc.remoteDescription) peer.waiting.push(...msg.cands);
        else for (const c of msg.cands) await peer.pc.addIceCandidate(c).catch(() => {});
      }
    }

    function sendState() {
      if (joined) post(`/chats/${chatId}/call/state`, { tab: TAB, mic: micOn ? '1' : '0', cam: camOn ? '1' : '0' }).catch(() => {});
    }

    function stopLocal() {
      if (local) {
        for (const t of [local.mic, local.cam]) if (t) t.stop();
      }
      local = null;
    }

    async function getMedia(video) {
      try {
        const media = await navigator.mediaDevices.getUserMedia({ audio: AUDIO, video: video ? VIDEO : false });
        return { mic: media.getAudioTracks()[0], cam: media.getVideoTracks()[0] || null };
      } catch (err) {
        if (!video) throw err;
        // No camera, or not allowed: join with sound only.
        const media = await navigator.mediaDevices.getUserMedia({ audio: AUDIO });
        say("Couldn't turn the camera on.", 6000);
        return { mic: media.getAudioTracks()[0], cam: null };
      }
    }

    // Leaving the page leaves the call. Sent as soon as the page starts to go
    // (beforeunload): browsers drop messages that pages with a service worker
    // send any later. pagehide is the backup for browsers without beforeunload.
    function leaveOnClose() {
      if (joined) navigator.sendBeacon(`/chats/${chatId}/call/leave`, new URLSearchParams({ _csrf: csrf, tab: TAB }));
    }

    async function join(video) {
      if (joined || joining || !supported) return;
      if (!ready || !key()) {
        showError('Enter the chat passphrase first, then join the call.');
        return;
      }
      joining = true;
      let done = () => {};
      joinWait = new Promise((resolve) => { done = resolve; });
      say('Connecting…');
      render();
      // Made while the click still counts, so the browser lets it play.
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!audio && AC) {
        try { audio = new AC(); } catch { audio = null; }
      }
      try {
        try {
          local = await getMedia(video);
        } catch {
          throw new Error('Allow the microphone to join the call (in the browser or app settings).');
        }
        micOn = true;
        camOn = Boolean(local.cam);
        let res = null;
        let data = {};
        try {
          res = await post(`/chats/${chatId}/call/join`, { tab: TAB, video: camOn ? '1' : '0' });
          data = await res.json().catch(() => ({}));
        } catch { /* below */ }
        if (!res || !res.ok || !data.call) throw new Error(data.error || "Couldn't join the call. Check your connection.");
        iceServers = data.iceServers || [];
        joined = { id: data.call.id };
        joining = false;
        state = data.call;
        startedAt = Date.now() - (state.age || 0);
        say('');
        render();
        showLocalVideo();
        if (local.mic) meter('me', local.mic);
        tick = setInterval(measure, 50);
        stopRing(joined.id);
        window.addEventListener('beforeunload', leaveOnClose);
        window.addEventListener('pagehide', leaveOnClose);
        // The people already here get a connection from us; people who come later connect to us.
        for (const p of state.people) {
          if (String(p.u) !== String(me)) offerTo(String(p.u)).catch(() => setTileState(String(p.u), 'failed'));
        }
      } catch (err) {
        joining = false;
        stopLocal();
        if (audio) audio.close().catch(() => {});
        audio = null;
        say('');
        showError(err.message);
        render();
      } finally {
        joinWait = null;
        done();
      }
    }

    function hangUp(tellServer = true) {
      if (!joined && !joining) return;
      const was = joined;
      for (const u of [...peers.keys()]) closePeer(u);
      for (const tile of tiles.values()) tile.remove();
      tiles.clear();
      meters.clear();
      stopLocal();
      clearInterval(tick);
      tick = null;
      if (audio) audio.close().catch(() => {});
      audio = null;
      joined = null;
      soundButton.hidden = true;
      say('');
      window.removeEventListener('beforeunload', leaveOnClose);
      window.removeEventListener('pagehide', leaveOnClose);
      if (tellServer && was) post(`/chats/${chatId}/call/leave`, { tab: TAB }).catch(() => {});
      render();
    }

    function applyState(s) {
      state = s;
      if (joined) {
        const stillIn = s.id === joined.id && s.people.some((p) => String(p.u) === String(me));
        if (!stillIn) {
          hangUp(false);
          showError('You were disconnected from the call.');
          return;
        }
        startedAt = Date.now() - (s.age || 0);
        const here = new Set(s.people.map((p) => String(p.u)));
        for (const u of [...peers.keys()]) if (!here.has(u)) closePeer(u);
      }
      render();
    }

    // ----- Buttons -----
    chat.querySelectorAll('[data-call-join]').forEach((b) => {
      b.addEventListener('click', () => join(b.dataset.callJoin === 'video'));
    });
    panel.querySelector('[data-call-leave]').addEventListener('click', () => hangUp(true));
    micButton.addEventListener('click', () => {
      if (!local || !local.mic) return;
      micOn = !micOn;
      local.mic.enabled = micOn;
      sendState();
      render();
    });
    camButton.addEventListener('click', async () => {
      if (!local || camBusy) return;
      camBusy = true;
      try {
        if (!camOn) {
          let track;
          try {
            track = (await navigator.mediaDevices.getUserMedia({ video: VIDEO })).getVideoTracks()[0];
          } catch {
            say("Couldn't turn the camera on.", 6000);
            return;
          }
          if (!joined || !local) {
            track.stop();
            return;
          }
          local.cam = track;
          camOn = true;
        } else {
          if (local.cam) local.cam.stop();
          local.cam = null;
          camOn = false;
        }
        for (const peer of peers.values()) {
          const sender = videoSender(peer.pc);
          if (sender) await sender.replaceTrack(local.cam).catch(() => {});
        }
        showLocalVideo();
        sendState();
        render();
      } finally {
        camBusy = false;
      }
    });
    bigButton.addEventListener('click', () => {
      chat.classList.toggle('call-big');
      render();
    });
    soundButton.addEventListener('click', () => {
      soundButton.hidden = true;
      if (audio) audio.resume().catch(() => {});
      grid.querySelectorAll('audio').forEach((a) => { if (a.srcObject) a.play().catch(() => {}); });
    });

    // ----- Live updates -----
    listenForRings(stream);
    stream.addEventListener('call', (e) => applyState(JSON.parse(e.data)));
    stream.addEventListener('signal', (e) => {
      const data = JSON.parse(e.data);
      inbox = inbox.then(async () => {
        if (joinWait) await joinWait;
        await receive(data);
      }).catch(() => {});
    });
    stream.addEventListener('declined', (e) => say(`${JSON.parse(e.data).n} declined`, 5000));
    stream.addEventListener('call-moved', () => {
      if (!joined) return;
      hangUp(false);
      showError('You joined this call somewhere else, so it ended here.');
    });

    let autoJoined = false;
    controller = {
      chatId,
      join,
      hangUp,
      inCall: (callId) => Boolean(joined && joined.id === callId),
      // app.js: whether the chat is unlocked and usable.
      setReady(value) {
        ready = Boolean(value);
        render();
        // Came here from "Join" on a ringing call.
        const hash = window.location.hash;
        if (ready && !autoJoined && (hash === '#join' || hash === '#join-video')) {
          autoJoined = true;
          window.history.replaceState(null, '', window.location.pathname + window.location.search);
          if (state.id) join(hash === '#join-video');
        }
      },
    };
    render();
    return controller;
  }

  // Pages that aren't an open chat hear about calls on a stream of their own
  // (an open chat's stream carries them already, see attach()). It's closed
  // while the browser keeps the page in its back/forward cache, so hidden pages
  // don't hold on to connections, and opened again if the page comes back.
  if (me && 'EventSource' in window && !document.querySelector('.chat[data-chat]:not([data-history])')) {
    let stream = null;
    let stopped = false;
    const open = () => {
      stream = new EventSource(`/events?tab=${TAB}`);
      listenForRings(stream);
      stream.addEventListener('gone', () => {
        stopped = true; // logged out, or too many tabs
        stream.close();
      });
    };
    open();
    window.addEventListener('pagehide', () => stream.close());
    window.addEventListener('pageshow', (e) => { if (e.persisted && !stopped) open(); });
  }

  window.XCCall = { tab: TAB, attach };
})();
