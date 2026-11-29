// One live puzzle room held in memory (ADR-003, ADR-004). No sockets here:
// methods take a player id and return what to send, so it is easy to test.
// The socket layer (socket.js) turns results into emits.

import { generatePuzzle } from '../../../packages/engine/src/generate.js';
import { BoardState } from '../../../packages/engine/src/state.js';
import { mulberry32 } from '../../../packages/engine/src/rng.js';

export const MAX_PLAYERS = 4; // PD-1
export const LOCK_TIMEOUT_MS = 8000;
export const MAX_ROOM_MINUTES = 6 * 60; // PD-3 hard cap including extensions
export const UNSTARTED_TTL_MS = 24 * 60 * 60 * 1000; // paid but nobody ever joined
/** Play time included with the puzzle (PD-3): 1 h up to 199 pieces, 2 h for 200-500. */
export const includedMinutesFor = (target) => (target < 200 ? 60 : 120);
export const CHAT_MAX = 300;
const CHAT_KEEP = 100;
// Player colours from the design system (never the coral accent).
const COLORS = ['#0F9D94', '#5B5BD6', '#9C36B5', '#D39B00'];
// Character parts a client may choose (anything else falls back to a default).
export const SKINS = ['#F1C27D', '#C68642', '#8D5524', '#6B3E26', '#3D2314'];
export const HAIRS = ['afro', 'lowcut', 'locs', 'braids', 'wrap'];
function cleanAvatar(a) {
  return {
    skin: SKINS.includes(a?.skin) ? a.skin : SKINS[2],
    hair: HAIRS.includes(a?.hair) ? a.hair : HAIRS[0],
  };
}

const r1 = (n) => Math.round(n * 10) / 10;

/**
 * @typedef {{seed:number, imageW:number, imageH:number, target:number, rotation:boolean}} PuzzleConfig
 */

export class Room {
  /** @param {string} id @param {PuzzleConfig} config */
  /**
   * @param {{creatorId?: string}} [opts] creatorId: the clock starts when someone else joins (PD-3)
   */
  constructor(id, config, { now = () => Date.now(), creatorId = config.creatorId || null } = {}) {
    this.id = id;
    this.config = config;
    this.creatorId = creatorId;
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
    /** Pieces each player has joined to the picture (finish screen, friendly). */
    this.contrib = new Map();
    /** Players currently in the voice call. */
    this.voice = new Map(); // playerId → { muted }
    // Timer (PD-3): starts when the first friend joins, not at payment.
    this.totalMinutes = includedMinutesFor(config.target);
    this.startedAt = null;
    this.expiresAt = null;
    this.expiredAt = null;
  }

  // ---------- timer ----------

  timer() {
    return {
      startedAt: this.startedAt,
      expiresAt: this.expiresAt,
      totalMinutes: this.totalMinutes,
      maxMinutes: MAX_ROOM_MINUTES,
      expired: !!this.expiredAt,
      now: this.now(), // lets clients correct for a wrong phone clock
    };
  }

  get expired() {
    return !!this.expiredAt;
  }

  /** Start the clock if this join is the first friend. Returns true if it started now. */
  maybeStart(playerId) {
    if (this.startedAt || this.expiredAt) return false;
    const friend = this.creatorId ? playerId !== this.creatorId : this.players.size >= 2;
    if (!friend) return false;
    this.startedAt = this.now();
    this.expiresAt = this.startedAt + this.totalMinutes * 60_000;
    return true;
  }

  /** Add play time (a paid extension). */
  extend(minutes = 60) {
    if (this.expiredAt) return { error: 'ROOM_EXPIRED' };
    if (!this.startedAt) return { error: 'NOT_STARTED' };
    if (this.totalMinutes + minutes > MAX_ROOM_MINUTES) return { error: 'ROOM_AT_LIMIT' };
    this.totalMinutes += minutes;
    this.expiresAt += minutes * 60_000;
    return { ok: true };
  }

  /** Set the timer from the payments record (after an extension was paid elsewhere). */
  syncTimer({ expiresAt, totalMinutes }) {
    if (this.expiredAt || !this.startedAt) return false;
    if (expiresAt > this.expiresAt) this.expiresAt = expiresAt;
    if (totalMinutes > this.totalMinutes) this.totalMinutes = totalMinutes;
    return true;
  }

  /** Called every few seconds. Returns true once, when the room expires. */
  tick() {
    if (this.expiredAt) return false;
    const t = this.now();
    const timeUp = this.expiresAt && t >= this.expiresAt;
    const neverStarted = !this.startedAt && t - this.createdAt > UNSTARTED_TTL_MS;
    if (!timeUp && !neverStarted) return false;
    this.expiredAt = t;
    this.locks.clear();
    return true;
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

  join(playerId, name, avatar) {
    let p = this.players.get(playerId);
    if (!p) {
      if (this.players.size >= MAX_PLAYERS) return { error: 'ROOM_FULL' };
      const used = new Set([...this.players.values()].map((x) => x.color));
      p = {
        id: playerId,
        name: cleanName(name) || `Player ${this.players.size + 1}`,
        color: COLORS.find((c) => !used.has(c)) || COLORS[0],
        avatar: cleanAvatar(avatar),
        connected: true,
      };
      this.players.set(playerId, p);
    } else {
      p.connected = true;
      if (name) p.name = cleanName(name) || p.name;
      if (avatar) p.avatar = cleanAvatar(avatar);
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
      timer: this.timer(),
      contrib: Object.fromEntries(this.contrib),
    };
  }

  // ---------- moves ----------

  isLockedByOther(gid, playerId) {
    const l = this.locks.get(gid);
    return !!l && l.playerId !== playerId;
  }

  grab(playerId, gid) {
    if (this.expiredAt) return { denied: true, reason: 'ROOM_EXPIRED' };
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
    if (this.expiredAt || !l || l.playerId !== playerId || !validNum(x) || !validNum(y)) return null;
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
    if (this.expiredAt || !l || l.playerId !== playerId || !validNum(x) || !validNum(y)) return { denied: true };
    this.locks.delete(gid);
    this.state.setTransform(gid, x, y);
    return this.afterChange(gid, false, playerId);
  }

  /** Quarter turn around a world point. Allowed on a free group or one you hold. */
  rotate(playerId, gid, px, py) {
    if (!this.config.rotation) return { denied: true };
    if (!this.state.groups.has(gid) || this.isLockedByOther(gid, playerId) || !validNum(px) || !validNum(py)) return { denied: true };
    this.state.bringToFront(gid);
    this.state.rotateGroup(gid, px, py);
    return this.afterChange(gid, true, playerId);
  }

  afterChange(gid, rotated = false, by = null) {
    const movedPieces = this.state.groups.get(gid)?.pieces.length || 0;
    const res = this.state.snap(gid, (other) => this.locks.has(other));
    const g = this.state.groups.get(res.id);
    const events = [];
    if (res.merged.length) {
      // Credit whoever made the join with the pieces they brought.
      if (by) this.contrib.set(by, (this.contrib.get(by) || 0) + movedPieces);
      events.push(['merged', { seq: ++this.seq, into: res.id, from: res.merged, x: g.x, y: g.y, rot: g.rot, by }]);
    } else {
      events.push([rotated ? 'rotated' : 'placed', { seq: ++this.seq, g: gid, x: g.x, y: g.y, rot: g.rot, by }]);
    }
    if (this.state.isComplete() && !this.completedAt) {
      this.completedAt = this.now();
      events.push(['room:completed', { seq: ++this.seq, durationMs: this.completedAt - (this.startedAt || this.createdAt), contrib: Object.fromEntries(this.contrib) }]);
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
