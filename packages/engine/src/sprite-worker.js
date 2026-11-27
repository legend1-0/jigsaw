// Cuts sprites off the main thread with OffscreenCanvas.
import { paintPiece, spriteSize } from './sprites.js';

self.onmessage = ({ data }) => {
  try {
    const { puzzle, source, scale, smallScale } = data;
    const px = spriteSize(puzzle, scale);
    const canvas = new OffscreenCanvas(px, px);
    const ctx = canvas.getContext('2d');
    const spx = spriteSize(puzzle, scale * smallScale);
    const smallCanvas = new OffscreenCanvas(spx, spx);
    const sctx = smallCanvas.getContext('2d');
    sctx.imageSmoothingQuality = 'high';
    const BATCH = 20;
    for (let from = 0; from < puzzle.count; from += BATCH) {
      const bitmaps = [];
      const small = [];
      for (let i = from; i < Math.min(puzzle.count, from + BATCH); i++) {
        paintPiece(ctx, source, puzzle, i, scale);
        const full = canvas.transferToImageBitmap();
        sctx.clearRect(0, 0, spx, spx);
        sctx.drawImage(full, 0, 0, spx, spx);
        bitmaps.push(full);
        small.push(smallCanvas.transferToImageBitmap());
      }
      self.postMessage({ type: 'batch', from, bitmaps, small }, [...bitmaps, ...small]);
    }
    source.close?.();
    self.postMessage({ type: 'done' });
  } catch (err) {
    self.postMessage({ type: 'error', message: String(err && err.message ? err.message : err) });
  }
};
