// Board state: groups of pieces, moving, rotating and snapping.
// Pure data, no DOM. The server will run the same rules (ADR-003).
//
// A group has a transform: rot (0..3, quarter turns clockwise) and a
// translation (x, y). A piece's world position is R(rot) · solved + (x, y),
// where `solved` is where the piece sits in the finished picture.
// Two groups fit together exactly when their transforms are equal, so a snap
// check only compares transforms of grid neighbours. No geometry needed.

import { neighbours, pieceRowCol } from './generate.js';
import { range } from './rng.js';

export function rotateVec(x, y, rot) {
  switch (rot & 3) {
    case 0: return [x, y];
    case 1: return [-y, x];
    case 2: return [-x, -y];
    default: return [y, -x];
  }
}

export class BoardState {
  constructor(puzzle) {
    this.puzzle = puzzle;
    this.pieceGroup = new Int32Array(puzzle.count);
    /** @type {Map<number, {id:number, x:number, y:number, rot:number, pieces:number[]}>} */
    this.groups = new Map();
    /** z-order, bottom first */
    this.order = [];
    this.snapTolerance = puzzle.cell * 0.2;
    // Solved centres as a flat array, so the render loop allocates nothing.
    this.centers = new Float64Array(puzzle.count * 2);
    for (let i = 0; i < puzzle.count; i++) {
      this.pieceGroup[i] = i;
      this.groups.set(i, { id: i, x: 0, y: 0, rot: 0, pieces: [i] });
      this.order.push(i);
      const { r, c } = pieceRowCol(puzzle, i);
      this.centers[i * 2] = (c + 0.5) * puzzle.cell;
      this.centers[i * 2 + 1] = (r + 0.5) * puzzle.cell;
    }
  }

  solvedCenter(index) {
    return [this.centers[index * 2], this.centers[index * 2 + 1]];
  }

  pieceWorldCenter(index) {
    const g = this.groups.get(this.pieceGroup[index]);
    const [sx, sy] = this.solvedCenter(index);
    const [rx, ry] = rotateVec(sx, sy, g.rot);
    return [rx + g.x, ry + g.y];
  }

  /** World point → solved-picture coordinates for a group. */
  worldToSolved(group, wx, wy) {
    return rotateVec(wx - group.x, wy - group.y, 4 - group.rot);
  }

  /**
   * Scatter single pieces in a loose, uneven cloud around the board (board
   * area kept clear). Pieces keep a minimum gap so none hide under another,
   * and the cloud stays compact so pieces are near where they are needed.
   */
  scatter(rng, { rotation }) {
    const used = scatterPoints(rng, this.puzzle, this.order.length);
    const shuffled = [...this.order];
    for (let i = shuffled.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
    }
    shuffled.forEach((id, k) => {
      const g = this.groups.get(id);
      g.rot = rotation ? Math.floor(rng() * 4) : 0;
      const [px, py] = used[k];
      const [sx, sy] = this.solvedCenter(g.pieces[0]);
      const [rx, ry] = rotateVec(sx, sy, g.rot);
      g.x = px - rx;
      g.y = py - ry;
    });
    this.order = shuffled;
  }

  bringToFront(id) {
    const i = this.order.indexOf(id);
    if (i >= 0 && i !== this.order.length - 1) {
      this.order.splice(i, 1);
      this.order.push(id);
    }
  }

  moveGroup(id, dx, dy) {
    const g = this.groups.get(id);
    g.x += dx;
    g.y += dy;
  }

  /** Quarter turn clockwise around a world point. */
  rotateGroup(id, px, py) {
    const g = this.groups.get(id);
    const [tx, ty] = rotateVec(g.x - px, g.y - py, 1);
    g.x = tx + px;
    g.y = ty + py;
    g.rot = (g.rot + 1) & 3;
  }

  /**
   * After a drop: join every neighbouring group whose transform matches within
   * tolerance. The moved group jumps onto the stationary one. Returns the ids
   * merged in (empty if nothing snapped) and the surviving group id.
   */
  snap(id, isLocked = () => false) {
    if (!this.groups.has(id)) return { id, merged: [] };
    let current = id;
    const merged = [];
    let changed = true;
    while (changed) {
      changed = false;
      const g = this.groups.get(current);
      for (const p of g.pieces) {
        for (const q of neighbours(this.puzzle, p)) {
          const otherId = this.pieceGroup[q];
          if (otherId === current || isLocked(otherId)) continue;
          const o = this.groups.get(otherId);
          if (o.rot !== g.rot) continue;
          if (Math.hypot(o.x - g.x, o.y - g.y) > this.snapTolerance) continue;
          // Merge into the lower id so every device agrees on the survivor.
          const keep = Math.min(current, otherId);
          const drop = keep === current ? otherId : current;
          const kg = this.groups.get(keep);
          const dg = this.groups.get(drop);
          // The stationary group's transform wins.
          kg.x = o.x;
          kg.y = o.y;
          for (const piece of dg.pieces) {
            this.pieceGroup[piece] = keep;
            kg.pieces.push(piece);
          }
          this.groups.delete(drop);
          this.order.splice(this.order.indexOf(drop), 1);
          merged.push(drop);
          current = keep;
          changed = true;
          break;
        }
        if (changed) break;
      }
    }
    if (merged.length) this.bringToFront(current);
    return { id: current, merged };
  }

  isComplete() {
    return this.groups.size === 1;
  }

  // ---------- sync helpers (server sends, clients apply) ----------

  /** Compact full state: groups in z-order as [id, x, y, rot], plus piece→group. */
  toSnapshot() {
    const round = (n) => Math.round(n * 10) / 10;
    return {
      groups: this.order.map((id) => {
        const g = this.groups.get(id);
        return [id, round(g.x), round(g.y), g.rot];
      }),
      pieceGroup: Array.from(this.pieceGroup),
    };
  }

  loadSnapshot({ groups, pieceGroup }) {
    this.pieceGroup = Int32Array.from(pieceGroup);
    this.groups = new Map();
    this.order = [];
    for (const [id, x, y, rot] of groups) {
      this.groups.set(id, { id, x, y, rot, pieces: [] });
      this.order.push(id);
    }
    for (let p = 0; p < this.pieceGroup.length; p++) this.groups.get(this.pieceGroup[p]).pieces.push(p);
  }

  setTransform(id, x, y, rot = undefined) {
    const g = this.groups.get(id);
    if (!g) return false;
    g.x = x;
    g.y = y;
    if (rot !== undefined) g.rot = rot;
    return true;
  }

  /** Apply a merge decided elsewhere: absorb `from` groups into `into`. */
  mergeInto(into, from, x, y, rot) {
    if (!this.groups.has(into)) return false;
    const target = this.groups.get(into);
    for (const f of from) {
      const g = this.groups.get(f);
      if (!g) continue;
      for (const p of g.pieces) {
        this.pieceGroup[p] = into;
        target.pieces.push(p);
      }
      this.groups.delete(f);
      const i = this.order.indexOf(f);
      if (i >= 0) this.order.splice(i, 1);
    }
    target.x = x;
    target.y = y;
    target.rot = rot;
    this.bringToFront(into);
    return true;
  }
}

/**
 * Random points around the board for loose pieces ("dart throwing"):
 * - never inside the board (plus a small margin),
 * - at least `gap` apart, so pieces do not cover each other,
 * - inside a wobbly band around the board whose width varies with angle, so
 *   the cloud has an organic outline instead of a rectangle.
 * The band widens until every piece fits. Deterministic for a given rng.
 */
export function scatterPoints(rng, puzzle, count) {
  const { crop, cell } = puzzle;
  const gap = cell * 1.3; // centre to centre
  const margin = cell * 0.8;
  const cx = crop.w / 2;
  const cy = crop.h / 2;

  // Wobble: a few random low-frequency waves around the board.
  const waves = [1, 2, 3, 5].map((k) => ({ k, amp: range(rng, 0.1, 0.35) / k, phase: range(rng, 0, Math.PI * 2) }));
  const wobble = (angle) => 1 + waves.reduce((sum, w) => sum + w.amp * Math.sin(w.k * angle + w.phase), 0);

  // Band width so that the band's area holds `count` pieces at about 55% packing.
  const need = (count * gap * gap) / 0.55;
  const perim = 2 * (crop.w + crop.h + 4 * margin);
  let band = (-perim + Math.sqrt(perim * perim + 4 * Math.PI * need)) / (2 * Math.PI);

  // Spatial hash for the minimum-distance check.
  const grid = new Map();
  const key = (x, y) => `${Math.floor(x / gap)},${Math.floor(y / gap)}`;
  const tooClose = (x, y) => {
    const gx = Math.floor(x / gap);
    const gy = Math.floor(y / gap);
    for (let i = gx - 1; i <= gx + 1; i++) {
      for (let j = gy - 1; j <= gy + 1; j++) {
        const bucket = grid.get(`${i},${j}`);
        if (!bucket) continue;
        for (const [px, py] of bucket) if ((px - x) ** 2 + (py - y) ** 2 < gap * gap) return true;
      }
    }
    return false;
  };

  const points = [];
  let tries = 0;
  while (points.length < count) {
    const reach = margin + band * 1.4;
    const x = range(rng, -reach, crop.w + reach);
    const y = range(rng, -reach, crop.h + reach);
    // Distance from the board rectangle (0 inside it).
    const dx = Math.max(-x, 0, x - crop.w);
    const dy = Math.max(-y, 0, y - crop.h);
    const d = Math.hypot(dx, dy);
    const angle = Math.atan2(y - cy, x - cx);
    if (d >= margin && d <= margin + band * wobble(angle) && !tooClose(x, y)) {
      points.push([x, y]);
      const k = key(x, y);
      if (!grid.has(k)) grid.set(k, []);
      grid.get(k).push([x, y]);
    }
    // Crowded: widen the band a little and keep going.
    if (++tries > 400 + points.length * 40) {
      band *= 1.12;
      tries = 0;
    }
  }
  return points;
}
