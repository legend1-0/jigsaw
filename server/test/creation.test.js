import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { io as connect } from 'socket.io-client';
import { createServer } from '../src/app.js';

const quiet = { info() {}, warn() {}, error() {} };

function fakeBachs() {
  let n = 0;
  const f = {
    checkouts: [],
    state: {},
    async createCheckout(p) {
      f.checkouts.push(p);
      n++;
      return { checkout_id: `chk_${n}`, checkout_url: `https://sandbox-checkout.example/c/${n}` };
    },
    async getCheckout(id) {
      return f.state[id] || { checkout_id: id, status: 'open', payment_status: null };
    },
    async refund() {
      return { refund_id: 'ref_1' };
    },
  };
  return f;
}

async function start(opts = {}) {
  const uploadDir = await fs.mkdtemp(path.join(os.tmpdir(), 'jigsaw-up-'));
  const ctx = createServer({ uploadDir, log: quiet, reconcileAfterMs: 0, ...opts });
  await new Promise((r) => ctx.server.listen(0, r));
  const url = `http://127.0.0.1:${ctx.server.address().port}`;
  return { ...ctx, url, uploadDir, stop: () => new Promise((r) => { ctx.rooms.close(); ctx.io.close(() => r()); }) };
}

const photo = (w, h, format = 'jpeg') =>
  sharp({ create: { width: w, height: h, channels: 3, background: { r: 200, g: 120, b: 60 } } })
    .withMetadata({ exif: { IFD0: { Copyright: 'secret-gps-would-be-here' } } })
    [format]()
    .toBuffer();

const upload = (url, buf, type = 'image/jpeg') => fetch(`${url}/api/uploads`, { method: 'POST', headers: { 'content-type': type }, body: buf });
const postJson = (url, body) => fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

test('upload: a real photo is re-encoded, shrunk, stripped, and offered the right tiers', async () => {
  const srv = await start();
  try {
    const res = await upload(srv.url, await photo(3000, 2000));
    const j = await res.json();
    assert.equal(res.status, 200);
    assert.equal(j.w, 2048);
    assert.equal(j.h, 1365);
    assert.deepEqual(j.tiers, [50, 100, 150, 200, 300, 500]);
    const stored = await (await fetch(srv.url + j.url)).arrayBuffer();
    const meta = await sharp(Buffer.from(stored)).metadata();
    assert.equal(meta.format, 'webp');
    assert.equal(meta.exif, undefined, 'metadata removed');

    // A smaller photo gets fewer tiers.
    const small = await (await upload(srv.url, await photo(1004, 576))).json();
    assert.deepEqual(small.tiers, [50, 100, 150, 200]);
  } finally {
    await srv.stop();
  }
});

test('upload: junk, tiny and oversized files are refused', async () => {
  const srv = await start();
  try {
    const junk = await upload(srv.url, Buffer.from('<?php echo "hi"; ?>'));
    assert.equal((await junk.json()).error.code, 'NOT_AN_IMAGE');
    const tiny = await upload(srv.url, await photo(300, 200));
    assert.equal((await tiny.json()).error.code, 'TOO_SMALL');
    const big = await upload(srv.url, Buffer.alloc(3.5 * 1024 * 1024, 1));
    assert.equal(big.status, 413);
  } finally {
    await srv.stop();
  }
});

test('paid flow: checkout, still locked until Bachs says paid, then the room opens with the photo', async () => {
  const bachs = fakeBachs();
  const srv = await start({ bachs });
  try {
    const up = await (await upload(srv.url, await photo(2000, 1500))).json();
    // Price comes from the server; bad tier and bad origin handled.
    assert.equal((await (await postJson(`${srv.url}/api/rooms`, { uploadId: up.uploadId, tier: 7, seed: 5 })).json()).error.code, 'BAD_TIER');
    const created = await (
      await postJson(`${srv.url}/api/rooms`, { uploadId: up.uploadId, tier: 200, seed: 12345, rotation: true, returnOrigin: 'https://abc-def.trycloudflare.com' })
    ).json();
    assert.ok(created.checkoutUrl.startsWith('https://sandbox-checkout.example/'));
    assert.equal(created.price, '150.00');
    assert.equal(bachs.checkouts[0].amount, '150.00');
    assert.equal(bachs.checkouts[0].successUrl, `https://abc-def.trycloudflare.com/paid?room=${created.roomId}`);

    // Not paid yet: status pending and the socket refuses to join.
    assert.equal((await (await fetch(`${srv.url}/api/rooms/${created.roomId}`)).json()).status, 'pending_payment');
    const early = connect(srv.url, { auth: { roomId: created.roomId, playerId: 'early-0000001' }, transports: ['websocket'], reconnection: false, forceNew: true });
    const fatal = await new Promise((r) => early.on('fatal', r));
    assert.equal(fatal.code, 'ROOM_NOT_FOUND');
    early.disconnect();

    // Bachs reports the payment: the status check confirms it with Bachs and opens the room.
    bachs.state.chk_1 = { checkout_id: 'chk_1', status: 'completed', payment_status: 'succeeded', amount: '150.00', currency: 'NGN', charge: { payment_id: 'ch_x' } };
    assert.equal((await (await fetch(`${srv.url}/api/rooms/${created.roomId}`)).json()).status, 'ready');

    const sock = connect(srv.url, { auth: { roomId: created.roomId, playerId: 'payer-0000001', name: 'Ada' }, transports: ['websocket'], reconnection: false, forceNew: true });
    const snap = await new Promise((r) => sock.on('snapshot', r));
    assert.equal(snap.config.imageUrl, up.url);
    assert.equal(snap.config.seed, 12345);
    assert.equal(snap.config.imageW, up.w);
    sock.disconnect();
  } finally {
    await srv.stop();
  }
});

test('payment redirect never goes to an arbitrary site', async () => {
  const bachs = fakeBachs();
  const srv = await start({ bachs, publicUrl: 'https://jigsaw.example', allowTunnelOrigins: false });
  try {
    const up = await (await upload(srv.url, await photo(1600, 1200))).json();
    await postJson(`${srv.url}/api/rooms`, { uploadId: up.uploadId, tier: 50, seed: 1, returnOrigin: 'https://evil.example' });
    assert.ok(bachs.checkouts[0].successUrl.startsWith('https://jigsaw.example/paid'));
  } finally {
    await srv.stop();
  }
});

test('payments off: rooms are free and open straight away', async () => {
  const srv = await start();
  try {
    const cfg = await (await fetch(`${srv.url}/api/config`)).json();
    assert.equal(cfg.payments, false);
    assert.equal(cfg.prices['200'], '150.00');
    const up = await (await upload(srv.url, await photo(1600, 1200))).json();
    const created = await (await postJson(`${srv.url}/api/rooms`, { uploadId: up.uploadId, tier: 100, seed: 9 })).json();
    assert.equal(created.free, true);
    assert.equal((await (await fetch(`${srv.url}/api/rooms/${created.roomId}`)).json()).status, 'ready');
  } finally {
    await srv.stop();
  }
});
