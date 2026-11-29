// One live puzzle room held in memory (ADR-003, ADR-004). No sockets here:
// methods take a player id and return what to send, so it is easy to test.
// The socket layer (socket.js) turns results into emits.

import { generatePuzzle } from '../../../packages/engine/src/generate.js';
import { BoardState } from '../../../packages/engine/src/state.js';
import { mulberry32 } from '../../../packages/engine/src/rng.js';

export const MAX_PLAYERS = 4; // PD-1
export const LOCK_TIMEOUT_MS = 8000;
export const CHAT_MAX = 300;
const CHAT_KEEP = 100;
const COLORS = ['#e4572e', '#2e86ab', '#3bb273', '#9d4edd'];

const r1 = (n) => Math.round(n * 10) / 10;

/**
 * @typedef {{seed:number, imageW:number, imageH:number, target:number, rotation:boolean}} PuzzleConfig
 */

export class Room {
  /** @param {string} id @param {PuzzleConfig} config */
  constructor(id, config, { now = () => Date.now() } = {}) {
    this.id = id;
    this.config = config;
    this.now = now;
    this.puzzle = generatePuzzle(config);
    this.state = new BoardState(this.puzzle);
    // Server picks the opening layout so every player sees the same table.
    this.state.scatter(mulberry32(config.seed ^ 0x5bd1e995), { rotation: config.rotation });
    this.seq = 0;
    /** @type {Map<number, {playerId:string, at:number}>} */
    this.locks = new Map();
    /** @type {Map<string, {id:string, name:string, color:string, connected:boolean}>} */
    this.players = new Map();
    this.completedAt = null;
    this.createdAt = now();
    /** Last chat messages, memory only (ADR-004: chat is never stored). */
    this.chat = [];
    this.chatSeq = 0;
    /** Players currently in the voice call. */
    this.voice = new Map(); // playerId → { muted }
  }

  // ---------- chat ----------

  /** Returns the message to broadcast, or null if empty/invalid. */
  addChat(playerId, text) {
    const p = this.players.get(playerId);
    const clean = String(text ?? '')
      .replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '')
      .trim()
      .slice(0, CHAT_MAX);
    if (!p || !clean) return null;
    const msg = { id: ++this.chatSeq, from: playerId, text: clean, ts: this.now() };
    this.chat.push(msg);
    if (this.chat.length > CHAT_KEEP) this.chat.shift();
    return msg;
  }

  // ---------- voice (the server only relays signalling; audio is phone to phone) ----------

  voiceJoin(playerId) {
    if (!this.players.has(playerId)) return false;
    this.voice.set(playerId, { muted: false });
    return true;
  }

  voiceLeave(playerId) {
    return this.voice.delete(playerId);
  }

  voiceMute(playerId, muted) {
    const v = this.voice.get(playerId);
    if (!v) return false;
    v.muted = !!muted;
    return true;
  }

  voicePeers() {
    return [...this.voice].map(([id, v]) => ({ id, muted: v.muted }));
  }

  // ---------- players ----------

  join(playerId, name) {
    let p = this.players.get(playerId);
    if (!p) {
      if (this.players.size >= MAX_PLAYERS) return { error: 'ROOM_FULL' };
      const used = new Set([...this.players.values()].map((x) => x.color));
      p = { id: playerId, name: cleanName(name) || `Player ${this.players.size + 1}`, color: COLORS.find((c) => !used.has(c)) || COLORS[0], connected: true };
      this.players.set(playerId, p);
    } else {
      p.connected = true;
      if (name) p.name = cleanName(name) || p.name;
    }
    return { player: p };
  }

  /** A player's connection dropped: free their locks, keep their seat. */
  disconnect(playerId) {
    const p = this.players.get(playerId);
    if (p) p.connected = false;
    this.voice.delete(playerId);
    return this.releaseLocksOf(playerId);
  }

  releaseLocksOf(playerId) {
    const freed = [];
    for (const [gid, lock] of this.locks) {
      if (lock.playerId === playerId) {
        this.locks.delete(gid);
        freed.push(gid);
      }
    }
    return freed;
  }

  /** Locks idle longer than the timeout (finger lifted but drop lost, etc.). */
  expireLocks() {
    const freed = [];
    const t = this.now();
    for (const [gid, lock] of this.locks) {
      if (t - lock.at > LOCK_TIMEOUT_MS) {
        this.locks.delete(gid);
        freed.push(gid);
      }
    }
    return freed;
  }

  snapshot() {
    return {
      seq: this.seq,
      config: this.config,
      ...this.state.toSnapshot(),
      locks: [...this.locks].map(([gid, l]) => [gid, l.playerId]),
      players: [...this.players.values()],
      completed: !!this.completedAt,
      chat: this.chat,
      voice: this.voicePeers(),
    };
  }

  // ---------- moves ----------

  isLockedByOther(gid, playerId) {
    const l = this.locks.get(gid);
    return !!l && l.playerId !== playerId;
  }

  grab(playerId, gid) {
    if (!this.state.groups.has(gid)) return { denied: true, reason: 'NO_GROUP' };
    if (this.isLockedByOther(gid, playerId)) return { denied: true, reason: 'LOCKED' };
    // One group at a time per player.
    const released = this.releaseLocksOf(playerId).filter((g) => g !== gid);
    this.locks.set(gid, { playerId, at: this.now() });
    this.state.bringToFront(gid);
    return { granted: true, released };
  }

  move(playerId, gid, x, y) {
    const l = this.locks.get(gid);
    if (!l || l.playerId !== playerId || !validNum(x) || !validNum(y)) return null;
    l.at = this.now();
    const g = this.state.groups.get(gid);
    // Moves carry the group's absolute translation.
    g.x = x;
    g.y = y;
    return { g: gid, x: r1(x), y: r1(y), by: playerId };
  }

  /** Finger lifted: place the group, then snap it to matching neighbours. */
  drop(playerId, gid, x, y) {
    const l = this.locks.get(gid);
    if (!l || l.playerId !== playerId || !validNum(x) || !validNum(y)) return { denied: true };
    this.locks.delete(gid);
    this.state.setTransform(gid, x, y);
    return this.afterChange(gid);
  }

  /** Quarter turn around a world point. Allowed on a free group or one you hold. */
  rotate(playerId, gid, px, py) {
    if (!this.config.rotation) return { denied: true };
    if (!this.state.groups.has(gid) || this.isLockedByOther(gid, playerId) || !validNum(px) || !validNum(py)) return { denied: true };
    this.state.bringToFront(gid);
    this.state.rotateGroup(gid, px, py);
    return this.afterChange(gid, true);
  }

  afterChange(gid, rotated = false) {
    const res = this.state.snap(gid, (other) => this.locks.has(other));
    const g = this.state.groups.get(res.id);
    const events = [];
    if (res.merged.length) {
      events.push(['merged', { seq: ++this.seq, into: res.id, from: res.merged, x: g.x, y: g.y, rot: g.rot }]);
    } else {
      events.push([rotated ? 'rotated' : 'placed', { seq: ++this.seq, g: gid, x: g.x, y: g.y, rot: g.rot }]);
    }
    if (this.state.isComplete() && !this.completedAt) {
      this.completedAt = this.now();
      events.push(['room:completed', { seq: ++this.seq, durationMs: this.completedAt - this.createdAt }]);
    }
    return { events };
  }
}

function validNum(n) {
  return typeof n === 'number' && Number.isFinite(n) && Math.abs(n) < 1e6;
}

function cleanName(name) {
  return String(name || '')
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .trim()
    .slice(0, 24);
}
