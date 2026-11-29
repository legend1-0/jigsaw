// Create a puzzle: photo -> shrink on the phone -> free preview of the cut
// pattern -> pay with Bachs (or free when the server has payments off)
// -> confirm payment -> room (PD-4, ADR-006, ADR-007).

import { generatePuzzle, allowedTiers, pieceOutline } from '../../../packages/engine/src/index.js';

const $ = (id) => document.getElementById(id);
const SERVER = import.meta.env.VITE_SERVER_URL || '';
const TIERS = [50, 100, 150, 200, 300, 500];
const lowMemory = (navigator.deviceMemory || 4) <= 2;
const MAX_EDGE = lowMemory ? 1536 : 2048;

const naira = (amount) => `₦${Number(amount).toLocaleString('en-NG', { maximumFractionDigits: 0 })}`;
const randomSeed = () => crypto.getRandomValues(new Uint32Array(1))[0] >>> 1;

/** Shrink on the device before uploading: saves the user's data and our storage. Drops EXIF/GPS. */
async function shrinkPhoto(file) {
  const original = await createImageBitmap(file); // honours EXIF orientation
  const k = Math.min(1, MAX_EDGE / Math.max(original.width, original.height));
  const w = Math.round(original.width * k);
  const h = Math.round(original.height * k);
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  c.getContext('2d').drawImage(original, 0, 0, w, h);
  original.close();
  const toBlob = (type, q) => new Promise((r) => c.toBlob(r, type, q));
  let blob = await toBlob('image/webp', 0.85);
  if (!blob || blob.type !== 'image/webp') blob = await toBlob('image/jpeg', 0.88); // Safari has no WebP encoder
  return { canvas: c, w, h, blob };
}

/** Draw the photo with the cut pattern on top. */
function drawPreview(canvas, photo, puzzle) {
  const cssW = canvas.parentElement.clientWidth;
  const scale = cssW / photo.w;
  const cssH = Math.round(photo.h * scale);
  const dpr = Math.min(2, devicePixelRatio || 1);
  canvas.style.height = `${cssH}px`;
  canvas.width = Math.round(cssW * dpr);
  canvas.height = Math.round(cssH * dpr);
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.drawImage(photo.canvas, 0, 0, cssW, cssH);
  const { crop } = puzzle;
  // Dim what gets cropped off.
  ctx.fillStyle = 'rgba(255,255,255,0.6)';
  ctx.beginPath();
  ctx.rect(0, 0, cssW, cssH);
  ctx.rect(crop.x * scale, crop.y * scale, crop.w * scale, crop.h * scale);
  ctx.fill('evenodd');
  // Cut lines (each inner edge is drawn by the piece on its top/left side).
  ctx.setTransform(dpr * scale, 0, 0, dpr * scale, crop.x * scale * dpr, crop.y * scale * dpr);
  ctx.lineWidth = 1.4 / scale;
  ctx.strokeStyle = 'rgba(255,255,255,0.9)';
  ctx.shadowColor = 'rgba(0,0,0,0.5)';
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

export async function showLobby({ toast, savedName, saveName }) {
  $('lobby').hidden = false;
  $('name').value = savedName();
  const config = await fetch(`${SERVER}/api/config`).then((r) => r.json()).catch(() => null);
  if (!config) {
    $('lobby-error').textContent = 'Cannot reach the server. Check your connection and reload.';
    return;
  }
  const params = new URLSearchParams(location.search);
  if (params.get('cancelled')) toast('Payment cancelled. Nothing was charged. You can try again.', 4000);

  let photo = null; // { canvas, w, h, blob, uploaded? }
  let seed = randomSeed();
  let puzzle = null;

  const refresh = () => {
    if (!photo) return;
    const target = Number($('count').value);
    puzzle = generatePuzzle({ seed, imageW: photo.w, imageH: photo.h, target });
    drawPreview($('preview'), photo, puzzle);
    const price = config.prices[target];
    $('summary').textContent = `${puzzle.count} pieces · ${target < 200 ? '1 hour' : '2 hours'} of play`;
    $('create').textContent = config.payments ? `Pay ${naira(price)} and create room` : 'Create room (free test)';
  };

  $('photo').onchange = async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    $('lobby-error').textContent = '';
    try {
      photo = await shrinkPhoto(file);
    } catch {
      $('lobby-error').textContent = 'Could not open that photo. Try another one.';
      return;
    }
    const allowed = allowedTiers(photo.w, photo.h, TIERS);
    if (!allowed.length) {
      photo = null;
      $('lobby-error').textContent = 'That photo is too small for a puzzle. Pick a bigger one.';
      return;
    }
    const sel = $('count');
    const wanted = Number(sel.value);
    sel.innerHTML = '';
    for (const t of allowed) sel.add(new Option(`${t} pieces · ${naira(config.prices[t])}`, String(t)));
    sel.value = String(allowed.includes(wanted) ? wanted : allowed.includes(100) ? 100 : allowed[allowed.length - 1]);
    if (allowed.length < TIERS.length) toast(`This photo can make up to ${allowed[allowed.length - 1]} pieces`, 3000);
    $('setup').hidden = false;
    $('photo-label').textContent = 'Change photo';
    refresh();
  };
  $('count').onchange = refresh;
  $('reshape').onclick = () => {
    seed = randomSeed();
    refresh();
  };
  addEventListener('resize', refresh);

  $('create').onclick = async () => {
    if (!photo) return;
    saveName($('name').value.trim());
    $('create').disabled = true;
    $('lobby-error').textContent = '';
    try {
      if (!photo.uploaded) {
        $('create').textContent = 'Uploading photo…';
        const res = await fetch(`${SERVER}/api/uploads`, { method: 'POST', headers: { 'content-type': photo.blob.type }, body: photo.blob });
        const j = await res.json();
        if (!res.ok) throw new Error(j.error?.message || 'Upload failed');
        photo.uploaded = j;
      }
      $('create').textContent = config.payments ? 'Opening payment…' : 'Creating room…';
      const res = await fetch(`${SERVER}/api/rooms`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          uploadId: photo.uploaded.uploadId,
          tier: Number($('count').value),
          seed,
          returnOrigin: location.origin,
          playerId: localStorage.getItem('jigsaw.player') || undefined,
        }),
      });
      const j = await res.json();
      if (!res.ok) throw new Error(j.error?.message || j.error?.code || 'Could not create the room');
      if (j.free) return (location.href = `/r/${j.roomId}`);
      try {
        localStorage.setItem('jigsaw.pending', j.roomId);
      } catch {}
      location.href = j.checkoutUrl; // Bachs hosted checkout
    } catch (err) {
      $('lobby-error').textContent = err.message;
      $('create').disabled = false;
      refresh();
    }
  };

  // Testing without a photo: generated picture, always free.
  $('dev-room').onclick = async () => {
    saveName($('name').value.trim());
    const res = await fetch(`${SERVER}/api/dev/rooms`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ target: 100, playerId: localStorage.getItem('jigsaw.player') || undefined }) });
    const j = await res.json();
    if (res.ok) location.href = `/r/${j.roomId}`;
  };
}

/** After Bachs: wait for OUR server to confirm the payment (never trust the redirect). */
export async function showPaid() {
  $('paid').hidden = false;
  const id = new URLSearchParams(location.search).get('room') || (() => {
    try {
      return localStorage.getItem('jigsaw.pending');
    } catch {
      return null;
    }
  })();
  if (!id) return void ($('paid-status').textContent = 'No puzzle to check.');
  const started = Date.now();
  for (;;) {
    let j = null;
    try {
      j = await fetch(`${SERVER}/api/rooms/${encodeURIComponent(id)}`).then((r) => r.json());
    } catch {}
    if (j?.status === 'ready') {
      try {
        localStorage.removeItem('jigsaw.pending');
      } catch {}
      location.replace(`/r/${id}`);
      return;
    }
    if (j?.error?.code === 'NOT_FOUND') return void ($('paid-status').textContent = 'We could not find that puzzle.');
    const secs = Math.round((Date.now() - started) / 1000);
    $('paid-status').textContent =
      secs < 60 ? 'Confirming your payment with Bachs…' : 'Still waiting for the payment to confirm. Bank transfers can take a few minutes. Keep this page open.';
    if (secs > 20 * 60) return void ($('paid-status').textContent = 'The payment has not confirmed. If you were charged, contact support with this code: ' + id);
    await new Promise((r) => setTimeout(r, secs < 60 ? 2000 : 5000));
  }
}
