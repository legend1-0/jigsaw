// P4: play the same puzzle together on several phones (M3 start).
// The server decides grabs, drops and snaps; this page predicts only its own
// drag, and applies the server's events (ADR-003).

import { io } from 'socket.io-client';
import { VoiceClient } from './voice.js';
import { showLobby as showCreate, showPaid } from './create.js';
import { pictureBlob, shareCardBlob, downloadBlob, shareOrDownload } from './finish.js';
import {
  generatePuzzle,
  BoardState,
  buildSprites,
  chooseSpriteScale,
  Renderer,
  InputController,
  mulberry32,
  applyEvent,
  checkSeq,
  Smoother,
} from '../../../packages/engine/src/index.js';

const $ = (id) => document.getElementById(id);
const SERVER = import.meta.env.VITE_SERVER_URL || ''; // same origin by default
const MOVE_HZ = 15;
const lowMemory = (navigator.deviceMemory || 4) <= 2;

// ---------- identity (no accounts: a random id kept on this phone) ----------

// crypto.randomUUID only exists on https or localhost; getRandomValues works
// everywhere, including http://192.168.x.x when testing over Wi-Fi.
function randomId() {
  const b = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
}

function playerId() {
  try {
    let id = localStorage.getItem('jigsaw.player');
    if (!id) {
      id = randomId();
      localStorage.setItem('jigsaw.player', id);
    }
    return id;
  } catch {
    return (window.__pid ||= randomId());
  }
}
function savedName() {
  try {
    return localStorage.getItem('jigsaw.name') || '';
  } catch {
    return '';
  }
}

function toast(text, ms = 2500) {
  const el = $('toast');
  el.textContent = text;
  el.hidden = false;
  clearTimeout(toast.t);
  toast.t = setTimeout(() => (el.hidden = true), ms);
}

// ---------- the picture (generated from the seed, same on every phone) ----------

function proceduralImage(w, h, seed) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d');
  const rng = mulberry32(seed);
  const base = rng() * 360;
  const g = ctx.createLinearGradient(0, 0, w, h);
  for (let i = 0; i <= 6; i++) g.addColorStop(i / 6, `hsl(${(base + i * 50) % 360}, 65%, ${55 + (i % 2) * 12}%)`);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, w, h);
  for (let i = 0; i < 160; i++) {
    ctx.beginPath();
    ctx.fillStyle = `hsla(${rng() * 360}, 75%, ${35 + rng() * 45}%, 0.75)`;
    ctx.arc(rng() * w, rng() * h, 20 + rng() * 140, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.fillStyle = 'rgba(255,255,255,0.9)';
  ctx.font = `bold ${Math.round(h / 9)}px system-ui, sans-serif`;
  ctx.textAlign = 'center';
  ctx.fillText('TOGETHER', w / 2, h / 2);
  return createImageBitmap(c);
}

/** The room's photo, at exactly the size the puzzle was cut for. */
async function loadPhoto({ imageUrl, imageW, imageH }) {
  const blob = await fetch(`${SERVER}${imageUrl}`).then((r) => {
    if (!r.ok) throw new Error('photo missing');
    return r.blob();
  });
  const bmp = await createImageBitmap(blob);
  if (bmp.width === imageW && bmp.height === imageH) return bmp;
  const c = document.createElement('canvas');
  c.width = imageW;
  c.height = imageH;
  c.getContext('2d').drawImage(bmp, 0, 0, imageW, imageH);
  bmp.close();
  return createImageBitmap(c);
}

// ---------- room ----------

async function enterRoom(roomId) {
  $('room').hidden = false;
  let name = savedName();
  if (!name) {
    name = (prompt('Your name?') || '').trim().slice(0, 24);
    try {
      localStorage.setItem('jigsaw.name', name);
    } catch {}
  }
  const me = playerId();
  const canvas = $('board');
  const players = new Map();
  const locks = new Map(); // gid → playerId
  const local = { seq: 0 };
  let state = null;
  let renderer = null;
  let input = null;
  let building = null;
  let drag = null; // { g, start:{x,y,rot}, timer, lastSent }
  const smoother = new Smoother(60);
  let lastFrame = 0;

  // Default transports: start on HTTP long-polling, then upgrade to WebSocket when
  // the network and host allow it. Works on hosts or carriers that block WebSockets.
  const socket = io(SERVER, { auth: { roomId, playerId: me, name } });

  // Keep the chat panel sitting exactly on top of the bottom bar, whatever its height.
  new ResizeObserver(() => $('room').style.setProperty('--bar-h', `${$('bottom').offsetHeight}px`)).observe($('bottom'));

  // ----- chat -----
  let unread = 0;
  const chatOpen = () => !$('chat').hidden;
  function addMessage(m) {
    const li = document.createElement('li');
    const p = players.get(m.from);
    if (m.from === me) li.className = 'mine';
    const who = document.createElement('b');
    who.textContent = m.from === me ? 'You' : p?.name || 'Someone';
    who.style.color = p?.color || 'inherit';
    li.append(who, document.createTextNode(m.text));
    $('messages').append(li);
    while ($('messages').children.length > 100) $('messages').firstChild.remove();
    $('messages').scrollTop = $('messages').scrollHeight;
    if (!chatOpen() && m.from !== me) {
      unread++;
      $('unread').textContent = String(unread);
      $('unread').hidden = false;
    }
  }
  $('chat-toggle').onclick = () => {
    $('chat').hidden = !$('chat').hidden;
    if (chatOpen()) {
      unread = 0;
      $('unread').hidden = true;
      $('messages').scrollTop = $('messages').scrollHeight;
    }
  };
  $('chat-form').onsubmit = (e) => {
    e.preventDefault();
    const text = $('chat-input').value.trim();
    if (!text) return;
    socket.emit('chat', { text });
    $('chat-input').value = '';
  };

  // ----- voice -----
  const voice = new VoiceClient({ socket, me, onChange: () => updateVoiceUi() });
  function updateVoiceUi() {
    $('voice-join').hidden = voice.inCall;
    $('voice-mute').hidden = !voice.inCall;
    $('voice-leave').hidden = !voice.inCall;
    $('voice-mute').textContent = voice.muted ? 'Unmute' : 'Mute';
    if (voice.lastError) {
      toast(voice.lastError, 4000);
      voice.lastError = null;
    }
    renderPlayers();
  }
  $('voice-join').onclick = async () => {
    $('voice-join').disabled = true;
    try {
      await voice.join();
      // Two phones in one room feed each other's speakers back into the mic.
      // Each phone cancels its own speaker, not the other phone's.
      toast('In the same room as another player? Use earphones to avoid echo.', 4500);
    } catch (err) {
      const denied = err?.name === 'NotAllowedError';
      toast(denied ? 'Microphone blocked. Allow it in the browser settings.' : err.message || 'Could not start voice', 4000);
    } finally {
      $('voice-join').disabled = false;
    }
  };
  $('voice-mute').onclick = () => voice.setMuted(!voice.muted);
  $('voice-leave').onclick = () => voice.leave();

  const setStatus = (s) => {
    $('status').className = `dot ${s}`;
    $('banner').hidden = s !== 'off';
    $('banner').textContent = 'Reconnecting…';
  };

  function renderPlayers() {
    $('players').innerHTML = '';
    for (const p of players.values()) {
      const chip = document.createElement('span');
      chip.className = `chip${p.connected ? '' : ' away'}`;
      const dot = document.createElement('i');
      dot.style.background = p.color;
      chip.append(dot, document.createTextNode(p.id === me ? `${p.name} (you)` : p.name));
      const v = voice?.peers.find((x) => x.id === p.id);
      if (v) {
        const mic = document.createElement('span');
        const state = p.id === me ? 'connected' : voice.linkState(p.id);
        mic.className = `mic${v.muted ? ' muted' : ''}`;
        mic.textContent = v.muted ? 'mic off' : state === 'connected' || !voice.inCall ? 'mic' : '…';
        mic.title = v.muted ? 'muted' : `voice: ${state || 'in call'}`;
        chip.append(mic);
      }
      $('players').append(chip);
    }
  }

  function refreshTints() {
    if (!renderer) return;
    renderer.tints.clear();
    for (const [g, by] of locks) if (by !== me) renderer.tints.set(g, players.get(by)?.color || '#888');
    renderer.requestRender();
  }

  function updateProgress() {
    if (!state) return;
    const total = state.puzzle.count;
    const placed = total - state.groups.size + 1;
    $('progress').textContent = state.isComplete() ? 'Complete!' : `${total - state.groups.size}/${total - 1} joins`;
    void placed;
  }

  let currentConfig = null;
  async function build(snap) {
    currentConfig = snap.config;
    const puzzle = generatePuzzle(snap.config);
    state = new BoardState(puzzle);
    state.loadSnapshot(snap);
    const source = snap.config.imageUrl ? await loadPhoto(snap.config) : await proceduralImage(snap.config.imageW, snap.config.imageH, snap.config.seed);
    const spriteSet = await buildSprites(puzzle, source, { scale: chooseSpriteScale(puzzle, { budgetMB: lowMemory ? 32 : 48 }) });
    source.close();
    renderer = new Renderer(canvas, state, spriteSet, {
      // Glide other players' pieces between their position updates.
      beforeDraw: (t) => {
        const dt = lastFrame ? t - lastFrame : 16;
        lastFrame = t;
        const more = smoother.tick(state, dt);
        if (!more) lastFrame = 0;
        return more;
      },
    });
    input = new InputController(canvas, renderer, state, {
      rotation: false, // no rotation in the product (PD-6 changed)
      localSnap: false,
      canGrab: (g) => !locks.has(g) || locks.get(g) === me,
      onDragStart: (g) => {
        smoother.cancel(g);
        const grp = state.groups.get(g);
        drag = { g, start: { x: grp.x, y: grp.y, rot: grp.rot }, lastSent: null };
        socket.emit('grab', { g });
        drag.timer = setInterval(sendMove, 1000 / MOVE_HZ);
      },
      onDrop: (g) => {
        if (!drag || drag.g !== g) return;
        clearInterval(drag.timer);
        const grp = state.groups.get(g);
        if (grp) socket.emit('drop', { g, x: grp.x, y: grp.y });
        drag = null;
      },
    });
    renderer.startView();
    $('fit').onclick = () => {
      if (Math.abs(renderer.view.scale - renderer.fitScale()) / renderer.fitScale() < 0.02) renderer.startView();
      else renderer.fitAll();
    };
  }

  function sendMove() {
    if (!drag) return;
    const grp = state.groups.get(drag.g);
    if (!grp) return;
    const x = Math.round(grp.x * 10) / 10;
    const y = Math.round(grp.y * 10) / 10;
    if (drag.lastSent && drag.lastSent[0] === x && drag.lastSent[1] === y) return;
    drag.lastSent = [x, y];
    socket.emit('move', { g: drag.g, x, y });
  }

  function abortDrag() {
    if (!drag) return;
    clearInterval(drag.timer);
    const grp = state.groups.get(drag.g);
    if (grp) state.setTransform(drag.g, drag.start.x, drag.start.y, drag.start.rot);
    input?.cancelDrag();
    drag = null;
    renderer?.requestRender();
  }

  // ----- timer, extension, end (PD-3, PD-11) -----
  let timer = null;
  let clockOffset = 0; // server time minus this phone's time
  let completed = false;
  const serverNow = () => Date.now() + clockOffset;
  const fmt = (ms) => {
    const s = Math.max(0, Math.round(ms / 1000));
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const sec = String(s % 60).padStart(2, '0');
    return h ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`;
  };
  function setTimer(t, { announce = false } = {}) {
    const added = timer && t.totalMinutes > timer.totalMinutes;
    timer = t;
    if (t.now) clockOffset = t.now - Date.now();
    if (announce && added) toast('1 hour added', 2500);
    if (t.expired) showEnd('expired');
    renderClock();
  }
  function renderClock() {
    const el = $('clock');
    if (!timer) return void (el.hidden = true);
    el.hidden = false;
    if (timer.expired) {
      el.textContent = "Time's up";
      el.className = 'clock low';
      $('extend-bar').hidden = true;
      return;
    }
    if (!timer.startedAt) {
      el.textContent = 'Clock starts when a friend joins';
      el.className = 'clock';
      $('extend-bar').hidden = true;
      return;
    }
    const left = timer.expiresAt - serverNow();
    el.textContent = `${fmt(left)} left`;
    el.className = `clock${left < 10 * 60_000 ? ' low' : ''}`;
    const canExtend = !completed && left < 10 * 60_000 && left > 0 && timer.totalMinutes + 60 <= timer.maxMinutes;
    $('extend-bar').hidden = !canExtend;
    if (canExtend) $('extend-text').textContent = `${Math.ceil(left / 60_000)} min left. Add an hour for ₦100?`;
  }
  setInterval(renderClock, 1000);

  $('extend').onclick = async () => {
    $('extend').disabled = true;
    try {
      const res = await fetch(`${SERVER}/api/rooms/${roomId}/extensions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ returnOrigin: location.origin }),
      });
      const j = await res.json();
      if (!res.ok) throw new Error(j.error?.message || j.error?.code);
      if (j.checkoutUrl) location.href = j.checkoutUrl; // back to this room afterwards (?ext=1)
      else toast('1 hour added', 2500);
    } catch (err) {
      toast(err.message || 'Could not add time', 3000);
    } finally {
      $('extend').disabled = false;
    }
  };

  // Back from paying for an extension: ask our server (which asks Bachs) until it lands.
  if (new URLSearchParams(location.search).get('ext')) {
    history.replaceState(null, '', location.pathname);
    toast('Confirming your extra hour…', 3000);
    (async () => {
      for (let i = 0; i < 60; i++) {
        const j = await fetch(`${SERVER}/api/rooms/${roomId}`).then((r) => r.json()).catch(() => null);
        if (j?.timer && timer && j.timer.totalMinutes > timer.totalMinutes) return setTimer(j.timer, { announce: true });
        await new Promise((r) => setTimeout(r, 2000));
      }
    })();
  }

  let endShown = null;
  async function showEnd(kind) {
    if (!state || endShown === kind) return;
    endShown = kind;
    completed ||= kind === 'completed';
    input?.cancelDrag();
    const names = [...players.values()].map((p) => p.name);
    const minutes = timer?.startedAt ? Math.max(1, Math.round((serverNow() - timer.startedAt) / 60000)) : null;
    $('end-title').textContent = kind === 'completed' ? 'You did it!' : "Time's up";
    $('end-sub').textContent =
      kind === 'completed'
        ? `${state.puzzle.count} pieces${minutes ? ` in ${minutes} min` : ''} · ${names.join(', ')}`
        : 'The room has ended. Here is your picture to keep.';
    $('share-card').hidden = kind !== 'completed';
    $('end').hidden = false;
    const config = currentConfig;
    const crop = state.puzzle.crop;
    const blob = await pictureBlob(config, crop, proceduralImage);
    $('end-img').src = URL.createObjectURL(blob);
    $('download').onclick = () => downloadBlob(blob, 'jigsaw.jpg');
    $('share-card').onclick = async () => {
      const card = await shareCardBlob({ config, crop, pieces: state.puzzle.count, minutes: minutes || 1, names, fallback: proceduralImage });
      await shareOrDownload(card, 'we-finished.png', 'We finished our jigsaw!');
    };
  }
  $('end-close').onclick = () => ($('end').hidden = true);

  // ----- server events -----

  socket.on('connect', () => setStatus('on'));
  socket.on('disconnect', () => {
    setStatus('off');
    abortDrag();
  });
  socket.on('fatal', (e) => {
    const msg = { ROOM_FULL: 'This room already has 4 players.', ROOM_NOT_FOUND: 'This room does not exist (or the server restarted).' }[e.code] || e.code;
    socket.disconnect();
    $('banner').hidden = false;
    $('banner').textContent = msg;
  });

  socket.on('snapshot', async (snap) => {
    players.clear();
    for (const p of snap.players) players.set(p.id, p);
    locks.clear();
    for (const [g, by] of snap.locks) locks.set(g, by);
    voice.peers = snap.voice || [];
    if (!state) for (const m of snap.chat || []) addMessage(m);
    renderPlayers();
    if (!state) {
      building ||= build(snap);
      await building;
    } else {
      abortDrag();
      smoother.targets.clear();
      state.loadSnapshot(snap);
    }
    local.seq = snap.seq;
    refreshTints();
    updateProgress();
    if (snap.timer) setTimer(snap.timer);
    if (snap.completed) showEnd('completed');
  });

  const authoritative = (type) => (p) => {
    if (!state) return;
    const r = checkSeq(local, p.seq);
    if (r === 'gap') return socket.emit('resync');
    if (r === 'stale') return;
    // If the server moved the group I'm dragging (shouldn't happen), stop my drag.
    if (drag && (p.g === drag.g || p.into === drag.g || p.from?.includes(drag.g))) abortDrag();
    if (type === 'placed' && state.groups.get(p.g)?.rot === p.rot) {
      smoother.set(p.g, p.x, p.y); // glide into the final spot
      state.bringToFront(p.g);
    } else {
      smoother.cancel(p.g ?? p.into);
      for (const f of p.from || []) smoother.cancel(f);
      applyEvent(state, type, p);
    }
    if (type === 'merged') for (const f of p.from) locks.delete(f);
    renderer.requestRender();
    updateProgress();
  };
  socket.on('placed', authoritative('placed'));
  socket.on('rotated', authoritative('rotated'));
  socket.on('merged', authoritative('merged'));
  socket.on('room:completed', (p) => {
    if (state) checkSeq(local, p.seq);
    showEnd('completed');
  });
  socket.on('timer', (t) => setTimer(t, { announce: true }));
  socket.on('room:expired', (t) => setTimer(t));

  socket.on('moved', (p) => {
    if (!state || (drag && drag.g === p.g) || !state.groups.has(p.g)) return;
    smoother.set(p.g, p.x, p.y);
    renderer.requestRender();
  });
  socket.on('grabbed', ({ g, by }) => {
    locks.set(g, by);
    if (by !== me && state) state.bringToFront(g);
    refreshTints();
  });
  socket.on('released', ({ g }) => {
    locks.delete(g);
    refreshTints();
  });
  socket.on('grab:denied', ({ g }) => {
    if (drag && drag.g === g) {
      abortDrag();
      toast('Someone else has that piece', 1200);
    }
  });
  socket.on('resync-needed', () => socket.emit('resync'));
  socket.on('chat', (m) => addMessage(m));
  socket.on('chat:slow', () => toast('Slow down a little', 1200));
  socket.on('player:joined', (p) => {
    players.set(p.id, p);
    renderPlayers();
    if (p.id !== me) toast(`${p.name} joined`, 1500);
  });
  socket.on('player:left', ({ id }) => {
    const p = players.get(id);
    if (p) p.connected = false;
    renderPlayers();
  });

  // ----- invite -----
  $('invite').onclick = async () => {
    const url = location.href;
    try {
      if (navigator.share) await navigator.share({ title: 'Solve a jigsaw with me', url });
      else if (navigator.clipboard) {
        await navigator.clipboard.writeText(url);
        toast('Link copied');
      } else prompt('Copy this link', url); // plain http has no clipboard API
    } catch {}
  };

  window.__p4 = { get state() { return state; }, get renderer() { return renderer; }, socket, locks, local, voice };
}

const saveName = (n) => {
  try {
    localStorage.setItem('jigsaw.name', n);
  } catch {}
};
const match = location.pathname.match(/^\/r\/([\w-]{6,40})$/);
if (match) enterRoom(match[1]);
else if (location.pathname === '/paid') showPaid();
else {
  playerId(); // make sure this phone has an id before creating (it becomes the room's creator)
  showCreate({ toast, savedName, saveName });
}
