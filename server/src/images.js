// Check and store an uploaded puzzle photo (ADR-006).
// The phone already shrank it, but we never trust that: decode it, check
// format and size, re-encode a clean copy (drops EXIF/GPS and anything
// hidden in the file) and store that. The original bytes are never kept.

import crypto from 'node:crypto';
import sharp from 'sharp';
import { planGrid, MIN_CELL_PX } from '../../packages/engine/src/generate.js';

export const MAX_UPLOAD_BYTES = 3 * 1024 * 1024;
export const MAX_EDGE = 2048;
export const MIN_EDGE = 400;
export const TIERS = [50, 100, 150, 200, 300, 500];

export class ImageError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

export function tiersFor(w, h) {
  return TIERS.filter((t) => planGrid(w, h, t).cell >= MIN_CELL_PX);
}

/**
 * @param {Buffer} buf raw upload
 * @param {{put: Function, url: Function}} storage
 */
export async function acceptImage(buf, storage) {
  if (!buf?.length) throw new ImageError('EMPTY', 'No image received');
  if (buf.length > MAX_UPLOAD_BYTES) throw new ImageError('TOO_LARGE', 'Image is over 3 MB');
  let meta;
  try {
    // limitInputPixels guards against decompression bombs.
    meta = await sharp(buf, { limitInputPixels: 40_000_000 }).metadata();
  } catch {
    throw new ImageError('NOT_AN_IMAGE', 'That file is not a picture we can read');
  }
  if (!['jpeg', 'png', 'webp'].includes(meta.format)) throw new ImageError('BAD_FORMAT', 'Use a JPEG, PNG or WebP photo');
  const out = await sharp(buf, { limitInputPixels: 40_000_000 })
    .rotate() // apply EXIF orientation, then metadata is dropped
    .resize({ width: MAX_EDGE, height: MAX_EDGE, fit: 'inside', withoutEnlargement: true })
    .webp({ quality: 82 })
    .toBuffer({ resolveWithObject: true });
  const { width: w, height: h } = out.info;
  if (Math.min(w, h) < MIN_EDGE) throw new ImageError('TOO_SMALL', `Photo is too small (at least ${MIN_EDGE} px on the short side)`);
  const tiers = tiersFor(w, h);
  if (!tiers.length) throw new ImageError('TOO_SMALL', 'Photo is too small for a puzzle');
  const key = `${crypto.randomBytes(18).toString('base64url')}.webp`;
  await storage.put(key, out.data);
  return { key, url: storage.url(key), w, h, bytes: out.data.length, tiers };
}
