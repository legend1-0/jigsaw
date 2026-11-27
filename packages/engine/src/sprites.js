// Cut each piece once into its own bitmap (ADR-001). After this, drawing a
// frame is just drawImage calls, which stays cheap on low-end phones.

import { tracePiece } from './shapes.js';
import { pieceRowCol } from './generate.js';

/** Draw one piece (clip + bevel) onto a 2D context sized for the sprite. */
export function paintPiece(ctx, source, puzzle, index, scale) {
  const { cell, pad, crop } = puzzle;
  const { r, c } = pieceRowCol(puzzle, index);
  const size = cell + pad * 2;
  ctx.setTransform(scale, 0, 0, scale, 0, 0);
  ctx.clearRect(0, 0, size, size);

  const path = new Path2D();
  tracePiece(path, puzzle, r, c);

  ctx.save();
  ctx.clip(path);
  // The source may not cover the padding on outer pieces; that area is clipped anyway.
  ctx.drawImage(source, crop.x + c * cell - pad, crop.y + r * cell - pad, size, size, 0, 0, size, size);

  // Bevel: light on the top-left inner edge, shade on the bottom-right.
  const bw = Math.max(1, cell * 0.025);
  ctx.lineWidth = bw * 2;
  ctx.translate(bw, bw);
  ctx.strokeStyle = 'rgba(255,255,255,0.35)';
  ctx.stroke(path);
  ctx.translate(-2 * bw, -2 * bw);
  ctx.strokeStyle = 'rgba(0,0,0,0.35)';
  ctx.stroke(path);
  ctx.restore();

  ctx.lineWidth = Math.max(0.75, 1 / scale);
  ctx.strokeStyle = 'rgba(0,0,0,0.5)';
  ctx.stroke(path);
}

/**
 * Sprite resolution: sharp at close zoom (about targetPx device pixels per
 * cell), but the full set stays within a memory budget.
 */
export function chooseSpriteScale(puzzle, { targetPx = 200, budgetMB = 48, maxScale = 4 } = {}) {
  const size = puzzle.cell + puzzle.pad * 2;
  const want = Math.min(maxScale, Math.max(1, targetPx / puzzle.cell));
  const budgetPx = Math.sqrt((budgetMB * 1048576) / (puzzle.count * 4 * 1.13)); // 1.13: small copies
  return Math.max(Math.min(1, budgetPx / size), Math.min(want, budgetPx / size));
}

export function spriteSize(puzzle, scale) {
  return Math.ceil((puzzle.cell + puzzle.pad * 2) * scale);
}

// Small copies for zoomed-out views. Shrinking big sprites on every frame is
// the most expensive part of a frame when the browser rasterises on the CPU.
export const SMALL_SCALE = 0.35;

function shrinkInto(ctx, bitmap, px) {
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, px, px);
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(bitmap, 0, 0, px, px);
}

const yieldToBrowser = () => new Promise((resolve) => setTimeout(resolve, 0));

/** Main-thread fallback: works everywhere, yields so the UI keeps responding. */
async function buildOnMainThread(puzzle, source, scale, onProgress) {
  const px = spriteSize(puzzle, scale);
  const canvas = document.createElement('canvas');
  canvas.width = px;
  canvas.height = px;
  const ctx = canvas.getContext('2d');
  const spx = spriteSize(puzzle, scale * SMALL_SCALE);
  const smallCanvas = document.createElement('canvas');
  smallCanvas.width = spx;
  smallCanvas.height = spx;
  const sctx = smallCanvas.getContext('2d');
  const sprites = new Array(puzzle.count);
  const small = new Array(puzzle.count);
  let last = performance.now();
  for (let i = 0; i < puzzle.count; i++) {
    paintPiece(ctx, source, puzzle, i, scale);
    sprites[i] = await createImageBitmap(canvas);
    shrinkInto(sctx, sprites[i], spx);
    small[i] = await createImageBitmap(smallCanvas);
    if (performance.now() - last > 12) {
      onProgress?.(i + 1, puzzle.count);
      await yieldToBrowser();
      last = performance.now();
    }
  }
  onProgress?.(puzzle.count, puzzle.count);
  return { sprites, small };
}

function buildInWorker(puzzle, source, scale, onProgress) {
  return new Promise((resolve, reject) => {
    let worker;
    try {
      worker = new Worker(new URL('./sprite-worker.js', import.meta.url), { type: 'module' });
    } catch (err) {
      reject(err);
      return;
    }
    const sprites = new Array(puzzle.count);
    const small = new Array(puzzle.count);
    worker.onmessage = ({ data }) => {
      if (data.type === 'batch') {
        data.bitmaps.forEach((bmp, k) => (sprites[data.from + k] = bmp));
        data.small.forEach((bmp, k) => (small[data.from + k] = bmp));
        onProgress?.(data.from + data.bitmaps.length, puzzle.count);
      } else if (data.type === 'done') {
        worker.terminate();
        resolve({ sprites, small });
      } else if (data.type === 'error') {
        worker.terminate();
        reject(new Error(data.message));
      }
    };
    worker.onerror = (e) => {
      worker.terminate();
      reject(e.error || new Error(e.message || 'worker failed'));
    };
    // The source bitmap is copied, not transferred, so the main thread keeps it for a fallback.
    worker.postMessage({ puzzle, source, scale, smallScale: SMALL_SCALE });
  });
}

/**
 * Build all sprites (full size plus small copies). Uses a worker with
 * OffscreenCanvas when available, otherwise the main thread.
 * Returns { sprites, small, scale, smallScale, mode, ms }.
 */
export async function buildSprites(puzzle, source, { scale = 1, onProgress, forceMainThread = false } = {}) {
  const t0 = performance.now();
  const canWorker =
    !forceMainThread && typeof Worker !== 'undefined' && typeof OffscreenCanvas !== 'undefined' && 'transferToImageBitmap' in OffscreenCanvas.prototype;
  if (canWorker) {
    try {
      const set = await buildInWorker(puzzle, source, scale, onProgress);
      return { ...set, scale, smallScale: scale * SMALL_SCALE, mode: 'worker', ms: performance.now() - t0 };
    } catch (err) {
      console.warn('Sprite worker failed, using main thread', err);
    }
  }
  const set = await buildOnMainThread(puzzle, source, scale, onProgress);
  return { ...set, scale, smallScale: scale * SMALL_SCALE, mode: 'main-thread', ms: performance.now() - t0 };
}
