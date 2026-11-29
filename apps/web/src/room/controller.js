// The room's brain, outside React (ADR-009): owns the canvas engine, the
// Socket.IO connection, voice and chat. React subscribes to a small snapshot
// (players, timer, chat, end state) and never re-renders on piece moves.

import { io } from 'socket.io-client';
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
} from '../../../../packages/engine/src/index.js';
import { SERVER } from '../lib/api.js';
import { VoiceClient } from './voice.js';

const MOVE_HZ = 15;
const lowMemory = (navigator.deviceMemory || 4) <= 2;

/** Generated picture for free test rooms (same on every phone: seeded). */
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
  return createImageBitmap(c);
}
export { proceduralImage };

/** The room photo at exactly the size the puzzle was cut for. */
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

export class RoomController {
  constructor({ roomId, canvas, me, name, avatar, onMoment }) {
    this.roomId = roomId;
    this.canvas = canvas;
    this.me = me;
    this.onMoment = onMoment || (() => {});
    this.listeners = new Set();
    this.snap = {
      phase: 'connecting', // connecting | loading | ready | fatal
      fatal: null,
      connected: false,
      players: [],
      voicePeers: [],
      voice: { inCall: false, muted: false },
      timer: null,
      clockOffset: 0,
      chat: [],
      unread: 0,
      progress: { joined: 0, total: 0 },
      end: null, // null | 'completed' | 'expired'
      contrib: {},
      config: null,
      count: 0,
      crop: null,
    };
    this.players = new Map();
    this.locks = new Map();
    this.local = { seq: 0 };
    this.state = null;
    this.renderer = null;
    this.input = null;
    this.drag = null;
    this.smoother = new Smoother(60);
    this.lastFrame = 0;
    this.chatOpen = false;

    this.socket = io(SERVER, { auth: { roomId, playerId: me, name, avatar } });
    this.voice = new VoiceClient({ socket: this.socket, me, onChange: () => this.syncVoice() });
    this.wire();
  }

  // ---------- store for React (useSyncExternalStore) ----------
  subscribe = (fn) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };
  getSnapshot = () => this.snap;
  set(patch) {
    this.snap = { ...this.snap, ...patch };
    for (const fn of this.listeners) fn();
  }
  syncPlayers() {
    this.set({ players: [...this.players.values()] });
    this.refreshTints();
  }
  syncVoice() {
    this.set({
      voicePeers: this.voice.peers,
      voice: { inCall: this.voice.inCall, muted: this.voice.muted, error: this.voice.lastError || null },
    });
    this.voice.lastError = null;
  }
  progress() {
    if (!this.state) return;
    const total = this.state.puzzle.count;
    this.set({ progress: { joined: total - this.state.groups.size, total: total - 1 } });
  }
  player(id) {
    return this.players.get(id);
  }

  // ---------- actions ----------
  fit() {
    const r = this.renderer;
    if (!r) return;
    if (Math.abs(r.view.scale - r.fitScale()) / r.fitScale() < 0.02) r.startView();
    else r.fitAll();
  }
  sendChat(text) {
    const t = text.trim();
    if (t) this.socket.emit('chat', { text: t });
  }
  setChatOpen(open) {
    this.chatOpen = open;
    if (open) this.set({ unread: 0 });
  }
  async joinVoice() {
    await this.voice.join();
  }
  toggleMute() {
    this.voice.setMuted(!this.voice.muted);
  }
  leaveVoice() {
    this.voice.leave();
  }
  serverNow() {
    return Date.now() + this.snap.clockOffset;
  }
  destroy() {
    this.voice.leave();
    this.socket.disconnect();
    this.input?.destroy();
    this.renderer?.destroy();
    clearInterval(this.drag?.timer);
  }

  // ---------- engine ----------
  async build(snap) {
    const puzzle = generatePuzzle(snap.config);
    this.state = new BoardState(puzzle);
    this.state.loadSnapshot(snap);
    this.set({ phase: 'loading', config: snap.config, count: puzzle.count, crop: puzzle.crop });
    const source = snap.config.imageUrl ? await loadPhoto(snap.config) : await proceduralImage(snap.config.imageW, snap.config.imageH, snap.config.seed);
    const sprites = await buildSprites(puzzle, source, { scale: chooseSpriteScale(puzzle, { budgetMB: lowMemory ? 32 : 48 }) });
    source.close();
    this.renderer = new Renderer(this.canvas, this.state, sprites, {
      beforeDraw: (t) => {
        const dt = this.lastFrame ? t - this.lastFrame : 16;
        this.lastFrame = t;
        const more = this.smoother.tick(this.state, dt);
        if (!more) this.lastFrame = 0;
        return more;
      },
    });
    this.input = new InputController(this.canvas, this.renderer, this.state, {
      rotation: false, // removed from the product (PD-6)
      localSnap: false, // the server decides snaps (ADR-003)
      canGrab: (g) => !this.snap.end && (!this.locks.has(g) || this.locks.get(g) === this.me),
      onDragStart: (g) => {
        this.smoother.cancel(g);
        const grp = this.state.groups.get(g);
        this.drag = { g, start: { x: grp.x, y: grp.y }, lastSent: null };
        this.socket.emit('grab', { g });
        this.drag.timer = setInterval(() => this.sendMove(), 1000 / MOVE_HZ);
      },
      onDrop: (g) => {
        if (!this.drag || this.drag.g !== g) return;
        clearInterval(this.drag.timer);
        const grp = this.state.groups.get(g);
        if (grp) this.socket.emit('drop', { g, x: grp.x, y: grp.y });
        this.drag = null;
      },
    });
    this.renderer.startView();
    this.refreshTints();
    this.progress();
    this.set({ phase: 'ready' });
  }

  sendMove() {
    if (!this.drag) return;
    const grp = this.state.groups.get(this.drag.g);
    if (!grp) return;
    const x = Math.round(grp.x * 10) / 10;
    const y = Math.round(grp.y * 10) / 10;
    if (this.drag.lastSent && this.drag.lastSent[0] === x && this.drag.lastSent[1] === y) return;
    this.drag.lastSent = [x, y];
    this.socket.emit('move', { g: this.drag.g, x, y });
  }

  abortDrag() {
    if (!this.drag) return;
    clearInterval(this.drag.timer);
    if (this.state.groups.get(this.drag.g)) this.state.setTransform(this.drag.g, this.drag.start.x, this.drag.start.y);
    this.input?.cancelDrag();
    this.drag = null;
    this.renderer?.requestRender();
  }

  /** Outline + name tag on pieces other players hold. */
  refreshTints() {
    const r = this.renderer;
    if (!r) return;
    r.tints.clear();
    r.tags.clear();
    for (const [g, by] of this.locks) {
      if (by === this.me) continue;
      const p = this.players.get(by);
      r.tints.set(g, p?.color || '#888');
      if (p) r.tags.set(g, { text: p.name, color: p.color });
    }
    r.requestRender();
  }

  /** Corner pieces still on their own: joining one is a small moment. */
  cornerJoin(ev) {
    const P = this.state.puzzle;
    const corners = [0, P.cols - 1, (P.rows - 1) * P.cols, P.count - 1];
    const touched = new Set([ev.into, ...ev.from]);
    return corners.some((c) => {
      const g = this.state.groups.get(this.state.pieceGroup[c]);
      return g && g.pieces.length === 1 && touched.has(g.id);
    });
  }

  // ---------- server events ----------
  wire() {
    const s = this.socket;
    s.on('connect', () => this.set({ connected: true }));
    s.on('disconnect', () => {
      this.set({ connected: false });
      this.abortDrag();
    });
    s.on('fatal', (e) => {
      const msg = { ROOM_FULL: 'This room already has 4 players.', ROOM_NOT_FOUND: 'This room does not exist, or it has ended.' }[e.code] || e.code;
      s.disconnect();
      this.set({ phase: 'fatal', fatal: msg });
    });

    s.on('snapshot', async (snap) => {
      this.players.clear();
      for (const p of snap.players) this.players.set(p.id, p);
      this.locks = new Map(snap.locks);
      this.voice.peers = snap.voice || [];
      if (!this.state) {
        this.set({ chat: snap.chat || [] });
        this.building ||= this.build(snap);
        await this.building;
      } else {
        this.abortDrag();
        this.smoother.targets.clear();
        this.state.loadSnapshot(snap);
      }
      this.local.seq = snap.seq;
      this.syncPlayers();
      this.syncVoice();
      this.progress();
      if (snap.timer) this.setTimer(snap.timer);
      this.set({ contrib: snap.contrib || {} });
      if (snap.completed) this.set({ end: 'completed' });
      else if (snap.timer?.expired) this.set({ end: 'expired' });
    });

    const authoritative = (type) => (p) => {
      if (!this.state) return;
      const r = checkSeq(this.local, p.seq);
      if (r === 'gap') return s.emit('resync');
      if (r === 'stale') return;
      const d = this.drag;
      if (d && (p.g === d.g || p.into === d.g || p.from?.includes(d.g))) this.abortDrag();
      if (type === 'merged') {
        const corner = p.by && this.cornerJoin(p);
        this.smoother.cancel(p.into);
        for (const f of p.from) {
          this.smoother.cancel(f);
          this.locks.delete(f);
        }
        applyEvent(this.state, type, p);
        const who = this.players.get(p.by);
        this.renderer.flash(p.into, who?.color || '#D63A26');
        if (p.by === this.me) navigator.vibrate?.(12);
        if (corner && who) this.onMoment(`${p.by === this.me ? 'You' : who.name} found a corner`, who);
      } else if (type === 'placed' && this.state.groups.get(p.g)) {
        this.smoother.set(p.g, p.x, p.y); // glide into the final spot
        this.state.bringToFront(p.g);
      } else {
        applyEvent(this.state, type, p);
      }
      this.renderer.requestRender();
      this.progress();
    };
    s.on('placed', authoritative('placed'));
    s.on('rotated', authoritative('rotated'));
    s.on('merged', authoritative('merged'));
    s.on('room:completed', (p) => {
      if (this.state) checkSeq(this.local, p.seq);
      this.input?.cancelDrag();
      this.set({ end: 'completed', contrib: p.contrib || this.snap.contrib });
    });
    s.on('timer', (t) => this.setTimer(t, true));
    s.on('room:expired', (t) => {
      this.setTimer(t);
      this.input?.cancelDrag();
      if (this.snap.end !== 'completed') this.set({ end: 'expired' });
    });
    s.on('moved', (p) => {
      if (!this.state || (this.drag && this.drag.g === p.g) || !this.state.groups.has(p.g)) return;
      this.smoother.set(p.g, p.x, p.y);
      this.renderer.requestRender();
    });
    s.on('grabbed', ({ g, by }) => {
      this.locks.set(g, by);
      if (by !== this.me && this.state) this.state.bringToFront(g);
      this.refreshTints();
    });
    s.on('released', ({ g }) => {
      this.locks.delete(g);
      this.refreshTints();
    });
    s.on('grab:denied', ({ g }) => {
      if (this.drag && this.drag.g === g) {
        this.abortDrag();
        this.onMoment('Someone else has that piece');
      }
    });
    s.on('resync-needed', () => s.emit('resync'));
    s.on('chat', (m) => {
      const chat = [...this.snap.chat, m].slice(-100);
      this.set({ chat, unread: this.chatOpen || m.from === this.me ? this.snap.unread : this.snap.unread + 1 });
    });
    s.on('chat:slow', () => this.onMoment('Slow down a little'));
    s.on('player:joined', (p) => {
      const isNew = !this.players.has(p.id);
      this.players.set(p.id, p);
      this.syncPlayers();
      if (p.id !== this.me && isNew) this.onMoment(`${p.name} joined`, p);
    });
    s.on('player:left', ({ id }) => {
      const p = this.players.get(id);
      if (p) this.players.set(id, { ...p, connected: false });
      this.syncPlayers();
    });
  }

  setTimer(t, announce = false) {
    const prev = this.snap.timer;
    const patch = { timer: t };
    if (t.now) patch.clockOffset = t.now - Date.now();
    this.set(patch);
    if (announce && prev && t.totalMinutes > prev.totalMinutes) this.onMoment('1 hour added');
  }
}
