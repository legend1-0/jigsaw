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
   * Lay single pieces out in rings tightly around the board (board area kept
   * clear), in random order with a little jitter. Compact on purpose: a wide
   * random spread makes every piece tiny on a phone screen.
   */
  scatter(rng, { rotation }) {
    const { crop, cell } = this.puzzle;
    const spacing = cell * 1.45; // centre to centre, leaves room for tabs
    const slots = [];
    for (let ring = 0; slots.length < this.order.length; ring++) {
      const inset = cell * 0.9 + ring * spacing; // distance from board edge to ring
      const x0 = -inset, y0 = -inset;
      const x1 = crop.w + inset, y1 = crop.h + inset;
      const nx = Math.max(1, Math.round((x1 - x0) / spacing));
      const ny = Math.max(1, Math.round((y1 - y0) / spacing));
      const sx = (x1 - x0) / nx, sy = (y1 - y0) / ny;
      for (let i = 0; i < nx; i++) slots.push([x0 + i * sx, y0], [x1 - i * sx, y1]);
      for (let j = 0; j < ny; j++) slots.push([x1, y0 + j * sy], [x0, y1 - j * sy]);
    }
    // Use the inner rings fully; shuffle which piece goes where.
    const used = slots.slice(0, this.order.length);
    const shuffled = [...this.order];
    for (let i = shuffled.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
    }
    shuffled.forEach((id, k) => {
      const g = this.groups.get(id);
      g.rot = rotation ? Math.floor(rng() * 4) : 0;
      const px = used[k][0] + range(rng, -0.12, 0.12) * cell;
      const py = used[k][1] + range(rng, -0.12, 0.12) * cell;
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
}
