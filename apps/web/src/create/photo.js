import { pieceOutline } from '../../../../packages/engine/src/index.js';

const lowMemory = (navigator.deviceMemory || 4) <= 2;
const MAX_EDGE = lowMemory ? 1536 : 2048;

/**
 * Shrink on the phone before uploading (ADR-006): saves the user's data and
 * our storage, and drops EXIF/GPS because we re-encode from a canvas.
 */
export async function shrinkPhoto(file) {
  const original = await createImageBitmap(file); // applies EXIF orientation
  const k = Math.min(1, MAX_EDGE / Math.max(original.width, original.height));
  const w = Math.round(original.width * k);
  const h = Math.round(original.height * k);
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  canvas.getContext('2d').drawImage(original, 0, 0, w, h);
  original.close();
  const toBlob = (type, q) => new Promise((r) => canvas.toBlob(r, type, q));
  let blob = await toBlob('image/webp', 0.85);
  if (!blob || blob.type !== 'image/webp') blob = await toBlob('image/jpeg', 0.88); // Safari can't encode WebP
  return { canvas, w, h, blob, url: URL.createObjectURL(blob) };
}

/** The photo with the puzzle's cut lines on top (free preview, PD-4). */
export function drawPreview(target, photo, puzzle) {
  const cssW = target.parentElement.clientWidth;
  const scale = cssW / photo.w;
  const cssH = Math.round(photo.h * scale);
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  target.style.height = `${cssH}px`;
  target.width = Math.round(cssW * dpr);
  target.height = Math.round(cssH * dpr);
  const ctx = target.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.drawImage(photo.canvas, 0, 0, cssW, cssH);
  const { crop } = puzzle;
  ctx.fillStyle = 'rgba(244,245,247,0.72)'; // what gets cropped off
  ctx.beginPath();
  ctx.rect(0, 0, cssW, cssH);
  ctx.rect(crop.x * scale, crop.y * scale, crop.w * scale, crop.h * scale);
  ctx.fill('evenodd');
  ctx.setTransform(dpr * scale, 0, 0, dpr * scale, crop.x * scale * dpr, crop.y * scale * dpr);
  ctx.lineWidth = 1.4 / scale;
  ctx.strokeStyle = 'rgba(255,255,255,0.9)';
  ctx.shadowColor = 'rgba(0,0,0,0.45)';
  ctx.shadowBlur = 2;
  ctx.beginPath();
  for (let r = 0; r < puzzle.rows; r++) {
    for (let c = 0; c < puzzle.cols; c++) {
      const [top, , , left] = pieceOutline(puzzle, r, c);
      for (const e of [top, left]) {
        ctx.moveTo(e.start[0], e.start[1]);
        for (const s of e.segs) s.c1 ? ctx.bezierCurveTo(s.c1[0], s.c1[1], s.c2[0], s.c2[1], s.p[0], s.p[1]) : ctx.lineTo(s.p[0], s.p[1]);
      }
    }
  }
  ctx.rect(0, 0, crop.w, crop.h);
  ctx.stroke();
}

export const randomSeed = () => crypto.getRandomValues(new Uint32Array(1))[0] >>> 1;

/** Game-style difficulty names for the piece counts (design: Warm-up → Epic). */
export const TIER_INFO = {
  50: { label: 'Warm-up', level: 1 },
  100: { label: 'Easy', level: 2 },
  150: { label: 'Steady', level: 2 },
  200: { label: 'Challenge', level: 3 },
  300: { label: 'Hard', level: 4 },
  500: { label: 'Epic', level: 5 },
};
export const playTime = (tier) => (tier < 200 ? '1 hour' : '2 hours');
