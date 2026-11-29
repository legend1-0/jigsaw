// Canvas 2D renderer (ADR-001). Draws only when something changed, skips
// pieces outside the viewport, and caps the pixel ratio to save memory.

import { pieceRowCol } from './generate.js';
import { tracePiece } from './shapes.js';

export function pickPixelRatio() {
  const dpr = globalThis.devicePixelRatio || 1;
  const mem = globalThis.navigator?.deviceMemory;
  const cap = mem && mem <= 2 ? 1.5 : 2;
  return Math.min(dpr, cap);
}

export class Renderer {
  /**
   * @param {{sprites: ImageBitmap[], small?: ImageBitmap[], scale: number, smallScale?: number}} spriteSet
   */
  constructor(canvas, state, spriteSet, { background = '#E9ECF0', dots = '#D3D8DF', outline = 'rgba(20,22,28,0.18)', onFrame, beforeDraw } = {}) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d', { alpha: false });
    this.state = state;
    this.puzzle = state.puzzle;
    this.spriteSet = spriteSet;
    this.usedSmall = false;
    this.background = background;
    this.outline = outline;
    /** Group id → colour: outline groups held by other players. */
    this.tints = new Map();
    /** Group id → name label drawn above it (who is holding it). */
    this.tags = new Map();
    /** Group id → {color, start}: a short glow after pieces join. */
    this.flashes = new Map();
    this.flashMs = 650;
    this.dots = dots;
    this.onFrame = onFrame;
    /** Called each frame before drawing with (t); return true to keep animating. */
    this.beforeDraw = beforeDraw;
    this.view = { scale: 1, ox: 0, oy: 0 };
    this.dpr = pickPixelRatio();
    this.width = 0;
    this.height = 0;
    this.pending = false;
    this.drawnPieces = 0;

    // Path2D per piece for exact hit-testing, in sprite-local coordinates.
    this.paths = new Array(this.puzzle.count);
    for (let i = 0; i < this.puzzle.count; i++) {
      const { r, c } = pieceRowCol(this.puzzle, i);
      const p = new Path2D();
      tracePiece(p, this.puzzle, r, c);
      this.paths[i] = p;
    }
    this.hitCtx = document.createElement('canvas').getContext('2d');

    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(canvas);
    this.resize();
  }

  destroy() {
    this.resizeObserver.disconnect();
    for (const s of this.spriteSet.sprites) s?.close?.();
    for (const s of this.spriteSet.small || []) s?.close?.();
  }

  resize() {
    const rect = this.canvas.getBoundingClientRect();
    this.width = rect.width;
    this.height = rect.height;
    this.canvas.width = Math.round(rect.width * this.dpr);
    this.canvas.height = Math.round(rect.height * this.dpr);
    this.requestRender();
  }

  /** Scale at which the whole play area (board plus loose pieces) fits on screen. */
  fitScale() {
    const b = this.contentBounds();
    return Math.min(this.width / (b.maxX - b.minX), this.height / (b.maxY - b.minY)) * 0.95;
  }

  contentBounds() {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    const half = (this.puzzle.cell + this.puzzle.pad * 2) / 2;
    for (let i = 0; i < this.puzzle.count; i++) {
      const [x, y] = this.state.pieceWorldCenter(i);
      minX = Math.min(minX, x - half);
      minY = Math.min(minY, y - half);
      maxX = Math.max(maxX, x + half);
      maxY = Math.max(maxY, y + half);
    }
    return { minX, minY, maxX, maxY };
  }

  /** Fit the whole play area on screen. */
  fitAll() {
    const { minX, minY, maxX, maxY } = this.contentBounds();
    const scale = this.fitScale();
    this.view.scale = scale;
    this.view.ox = this.width / 2 - ((minX + maxX) / 2) * scale;
    this.view.oy = this.height / 2 - ((minY + maxY) / 2) * scale;
    this.requestRender();
  }

  /**
   * Opening view: pieces big enough to grab (about `piecePx` CSS px per cell),
   * centred on the board. If everything already fits at that size or bigger,
   * show it all. Also sets the zoom limits.
   */
  startView({ piecePx = 56, maxPiecePx = 180 } = {}) {
    const cell = this.puzzle.cell;
    const fit = this.fitScale();
    const grab = piecePx / cell;
    this.minScale = Math.min(fit, grab) * 0.85;
    this.maxScale = Math.max(maxPiecePx / cell, fit);
    if (fit >= grab) return this.fitAll();
    this.view.scale = grab;
    // The board is wider than the screen at this size, so open on its
    // top-left corner: the corner piece's home plus loose pieces on two sides.
    this.view.ox = this.width * 0.4;
    this.view.oy = this.height * 0.4;
    this.requestRender();
  }

  screenToWorld(sx, sy) {
    return [(sx - this.view.ox) / this.view.scale, (sy - this.view.oy) / this.view.scale];
  }

  zoomAt(sx, sy, factor) {
    const v = this.view;
    const next = Math.min(this.maxScale ?? 8, Math.max(this.minScale ?? 0.05, v.scale * factor));
    const k = next / v.scale;
    v.ox = sx - (sx - v.ox) * k;
    v.oy = sy - (sy - v.oy) * k;
    v.scale = next;
    this.requestRender();
  }

  panBy(dx, dy) {
    this.view.ox += dx;
    this.view.oy += dy;
    this.requestRender();
  }

  requestRender() {
    if (this.pending) return;
    this.pending = true;
    requestAnimationFrame((t) => {
      this.pending = false;
      const more = this.beforeDraw?.(t);
      const start = performance.now();
      this.draw();
      this.onFrame?.(t, performance.now() - start);
      if (more || this.flashes.size) this.requestRender();
    });
  }

  draw() {
    const { ctx, puzzle, state, view, dpr } = this;
    const s = view.scale * dpr;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = this.background;
    ctx.fillRect(0, 0, this.canvas.width, this.canvas.height);
    // The game table: a faint dot grid that moves with the view.
    if (this.dots) {
      const step = 22 * dpr;
      const ox = (((view.ox * dpr) % step) + step) % step;
      const oy = (((view.oy * dpr) % step) + step) % step;
      ctx.fillStyle = this.dots;
      const r = 1.2 * dpr;
      for (let y = oy; y < this.canvas.height; y += step) {
        for (let x = ox; x < this.canvas.width; x += step) ctx.fillRect(x - r, y - r, r * 2, r * 2);
      }
    }

    // Faint outline of where the finished picture goes.
    ctx.setTransform(s, 0, 0, s, view.ox * dpr, view.oy * dpr);
    ctx.strokeStyle = this.outline;
    ctx.lineWidth = 2 / view.scale;
    ctx.strokeRect(0, 0, puzzle.crop.w, puzzle.crop.h);

    const size = puzzle.cell + puzzle.pad * 2;
    const half = size / 2;
    // Viewport in world units, for culling.
    const [vx0, vy0] = this.screenToWorld(0, 0);
    const [vx1, vy1] = this.screenToWorld(this.width, this.height);
    const reach = half * 1.5;

    // Use the small sprites when a piece covers fewer device pixels than they hold.
    const set = this.spriteSet;
    const onScreenPx = size * s;
    const useSmall = !!set.small && onScreenPx <= size * set.smallScale * 1.25;
    const images = useSmall ? set.small : set.sprites;
    this.usedSmall = useSmall;

    let drawn = 0;
    const centers = state.centers;
    for (const gid of state.order) {
      const g = state.groups.get(gid);
      const rot = g.rot;
      // Rotation matrix for quarter turns.
      const cos = rot === 0 ? 1 : rot === 2 ? -1 : 0;
      const sin = rot === 1 ? 1 : rot === 3 ? -1 : 0;
      const tint = this.tints.get(gid);
      const flash = this.flashes.get(gid);
      let flashAlpha = 0;
      if (flash) {
        const t = (performance.now() - flash.start) / this.flashMs;
        if (t >= 1) this.flashes.delete(gid);
        else flashAlpha = 1 - t;
      }
      const pieces = g.pieces;
      for (let k = 0; k < pieces.length; k++) {
        const p = pieces[k];
        const scx = centers[p * 2];
        const scy = centers[p * 2 + 1];
        // Same as rotateVec, inlined so the loop allocates nothing.
        const wx = cos * scx - sin * scy + g.x;
        const wy = sin * scx + cos * scy + g.y;
        if (wx < vx0 - reach || wx > vx1 + reach || wy < vy0 - reach || wy > vy1 + reach) continue;
        ctx.setTransform(s * cos, s * sin, -s * sin, s * cos, (view.ox + wx * view.scale) * dpr, (view.oy + wy * view.scale) * dpr);
        ctx.drawImage(images[p], -half, -half, size, size);
        if (flashAlpha > 0) {
          ctx.save();
          ctx.translate(-half, -half);
          ctx.globalAlpha = flashAlpha * 0.55;
          ctx.lineWidth = 10 / view.scale;
          ctx.strokeStyle = flash.color;
          ctx.stroke(this.paths[p]);
          ctx.restore();
        }
        if (tint) {
          ctx.translate(-half, -half);
          ctx.lineWidth = 3 / view.scale;
          ctx.strokeStyle = tint;
          ctx.stroke(this.paths[p]);
        }
        drawn++;
      }
    }
    this.drawnPieces = drawn;
    this.drawTags();
  }

  /** Name labels above groups other players are holding (screen space, crisp). */
  drawTags() {
    if (!this.tags.size) return;
    const { ctx, dpr, state } = this;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.font = '700 12px system-ui, -apple-system, Segoe UI, Roboto, sans-serif';
    ctx.textBaseline = 'middle';
    for (const [gid, tag] of this.tags) {
      const g = state.groups.get(gid);
      if (!g) continue;
      // Above the group's topmost piece.
      let top = Infinity;
      let x = 0;
      for (const p of g.pieces) {
        const [wx, wy] = state.pieceWorldCenter(p);
        if (wy < top) {
          top = wy;
          x = wx;
        }
      }
      const [sx, sy] = [x * this.view.scale + this.view.ox, top * this.view.scale + this.view.oy - (this.puzzle.cell / 2) * this.view.scale - 18];
      const w = ctx.measureText(tag.text).width + 18;
      ctx.fillStyle = tag.color;
      ctx.beginPath();
      ctx.roundRect(sx - w / 2, sy - 11, w, 22, 11);
      ctx.fill();
      ctx.fillStyle = '#FFFFFF';
      ctx.textAlign = 'center';
      ctx.fillText(tag.text, sx, sy + 0.5);
    }
  }

  /** Brief glow around a group in a player's colour (pieces just joined). */
  flash(gid, color) {
    this.flashes.set(gid, { color, start: performance.now() });
    this.requestRender();
  }

  /** True while a glow is still fading (keeps frames coming). */
  get animating() {
    return this.flashes.size > 0;
  }

  /** Topmost group under a screen point (or nearest within slopPx), or -1. */
  hitTest(sx, sy, slopPx = 18) {
    const [wx, wy] = this.screenToWorld(sx, sy);
    const { state, puzzle, hitCtx } = this;
    const half = (puzzle.cell + puzzle.pad * 2) / 2;
    for (let k = state.order.length - 1; k >= 0; k--) {
      const g = state.groups.get(state.order[k]);
      const [lx, ly] = state.worldToSolved(g, wx, wy);
      for (const p of g.pieces) {
        const [cx, cy] = state.solvedCenter(p);
        if (Math.abs(lx - cx) > half || Math.abs(ly - cy) > half) continue;
        // Into sprite-local coordinates, then the exact outline test.
        if (hitCtx.isPointInPath(this.paths[p], lx - cx + half, ly - cy + half)) return g.id;
      }
    }
    // Nothing under the finger exactly: take the nearest piece within reach,
    // so small pieces are still easy to grab.
    const reach = puzzle.cell * 0.5 + slopPx / this.view.scale;
    let best = -1;
    let bestD = reach * reach;
    for (let k = state.order.length - 1; k >= 0; k--) {
      const g = state.groups.get(state.order[k]);
      for (const p of g.pieces) {
        const [x, y] = state.pieceWorldCenter(p);
        const d = (x - wx) ** 2 + (y - wy) ** 2;
        if (d < bestD) {
          bestD = d;
          best = g.id;
        }
      }
    }
    return best;
  }
}
