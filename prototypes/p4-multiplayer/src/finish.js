// End of a room: download the finished picture and make the "We finished!"
// share card (PD-11). Everything is drawn on the phone: nothing to store, and
// nothing personal leaves the device unless the user shares it.

const SERVER = import.meta.env.VITE_SERVER_URL || '';

async function sourceImage(config, fallback) {
  if (config.imageUrl) {
    const blob = await fetch(`${SERVER}${config.imageUrl}`).then((r) => r.blob());
    return createImageBitmap(blob);
  }
  return fallback(config.imageW, config.imageH, config.seed);
}

/** The puzzle picture exactly as cut (the cropped part of the photo). */
export async function pictureBlob(config, crop, fallback) {
  const img = await sourceImage(config, fallback);
  const c = document.createElement('canvas');
  c.width = crop.w;
  c.height = crop.h;
  c.getContext('2d').drawImage(img, crop.x, crop.y, crop.w, crop.h, 0, 0, crop.w, crop.h);
  img.close?.();
  return new Promise((r) => c.toBlob(r, 'image/jpeg', 0.92));
}

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

/** 1080×1920 card for WhatsApp Status / Stories. */
export async function shareCardBlob({ config, crop, pieces, minutes, names, fallback }) {
  const W = 1080;
  const H = 1920;
  const c = document.createElement('canvas');
  c.width = W;
  c.height = H;
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#f4f2ee';
  ctx.fillRect(0, 0, W, H);

  const img = await sourceImage(config, fallback);
  const maxW = W - 160;
  const maxH = 1000;
  const k = Math.min(maxW / crop.w, maxH / crop.h);
  const pw = crop.w * k;
  const ph = crop.h * k;
  const px = (W - pw) / 2;
  const py = 260;
  ctx.save();
  ctx.shadowColor = 'rgba(0,0,0,0.18)';
  ctx.shadowBlur = 40;
  ctx.shadowOffsetY = 16;
  roundRect(ctx, px, py, pw, ph, 28);
  ctx.fillStyle = '#fff';
  ctx.fill();
  ctx.restore();
  ctx.save();
  roundRect(ctx, px, py, pw, ph, 28);
  ctx.clip();
  ctx.drawImage(img, crop.x, crop.y, crop.w, crop.h, px, py, pw, ph);
  ctx.restore();
  img.close?.();

  ctx.fillStyle = '#1f2328';
  ctx.textAlign = 'center';
  ctx.font = '700 96px system-ui, -apple-system, Segoe UI, Roboto, sans-serif';
  ctx.fillText('We finished it!', W / 2, py + ph + 170);
  ctx.font = '500 52px system-ui, -apple-system, Segoe UI, Roboto, sans-serif';
  ctx.fillStyle = '#4b5563';
  ctx.fillText(`${pieces} pieces · ${minutes} min`, W / 2, py + ph + 250);
  const who = names.length > 1 ? `${names.slice(0, -1).join(', ')} & ${names.at(-1)}` : names[0] || '';
  ctx.font = '500 44px system-ui, -apple-system, Segoe UI, Roboto, sans-serif';
  ctx.fillText(who, W / 2, py + ph + 320, W - 120);
  ctx.font = '700 40px system-ui, -apple-system, Segoe UI, Roboto, sans-serif';
  ctx.fillStyle = '#2e86ab';
  ctx.fillText('Jigsaw together', W / 2, H - 110);
  return new Promise((r) => c.toBlob(r, 'image/png'));
}

export function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/** Share sheet with the image if the phone supports it (Android Chrome does), else download. */
export async function shareOrDownload(blob, filename, text) {
  const file = new File([blob], filename, { type: blob.type });
  if (navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file], text });
      return 'shared';
    } catch (err) {
      if (err?.name === 'AbortError') return 'cancelled';
    }
  }
  downloadBlob(blob, filename);
  return 'downloaded';
}
