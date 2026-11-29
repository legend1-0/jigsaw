import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { io as connect } from 'socket.io-client';
import { Room, MAX_ROOM_MINUTES, UNSTARTED_TTL_MS } from '../src/realtime/room.js';
import { createServer } from '../src/app.js';

const cfg = (target = 50, creatorId = 'creator-0001') => ({ seed: 3, imageW: 2048, imageH: 1536, target, rotation: false, creatorId });

// ---------- Room timer ----------

test('clock starts when the first friend joins, not when the creator does', () => {
  let t = 1000;
  const room = new Room('r', cfg(50), { now: () => t });
  room.join('creator-0001');
  assert.equal(room.maybeStart('creator-0001'), false);
  t += 5 * 60_000; // creator spends 5 minutes sharing the link
  room.join('friend-00001');
  assert.equal(room.maybeStart('friend-00001'), true);
  assert.equal(room.timer().expiresAt, t + 60 * 60_000, '1 hour for under 200 pieces');
  assert.equal(new Room('big', cfg(300), { now: () => t }).totalMinutes, 120, '2 hours for 200+');
});

test('rooms without a known creator start at the second player', () => {
  const room = new Room('r', cfg(50, null));
  room.join('aaaaaaaa1');
  assert.equal(room.maybeStart('aaaaaaaa1'), false);
  room.join('bbbbbbbb2');
  assert.equal(room.maybeStart('bbbbbbbb2'), true);
});

test('extensions add an hour, up to the 6 hour cap', () => {
  const room = new Room('r', cfg(300));
  assert.equal(room.extend().error, 'NOT_STARTED');
  room.join('creator-0001');
  room.join('friend-00001');
  room.maybeStart('friend-00001');
  const end = room.expiresAt;
  assert.ok(room.extend().ok);
  assert.equal(room.expiresAt, end + 60 * 60_000);
  while (room.totalMinutes < MAX_ROOM_MINUTES) assert.ok(room.extend().ok);
  assert.equal(room.extend().error, 'ROOM_AT_LIMIT');
});

test('time up: room expires once, and pieces can no longer move', () => {
  let t = 0;
  const room = new Room('r', cfg(50), { now: () => t });
  room.join('creator-0001');
  room.join('friend-00001');
  room.maybeStart('friend-00001');
  assert.ok(room.grab('friend-00001', 3).granted);
  t += 60 * 60_000 - 1;
  assert.equal(room.tick(), false);
  t += 2;
  assert.equal(room.tick(), true);
  assert.equal(room.tick(), false, 'only once');
  assert.equal(room.locks.size, 0);
  assert.equal(room.grab('friend-00001', 4).reason, 'ROOM_EXPIRED');
  assert.ok(room.drop('friend-00001', 3, 0, 0).denied);
  assert.equal(room.extend().error, 'ROOM_EXPIRED');
  assert.ok(room.snapshot().timer.expired);
});

test('a paid room nobody joins expires after 24 hours', () => {
  let t = 0;
  const room = new Room('r', cfg(50), { now: () => t });
  room.join('creator-0001');
  t += UNSTARTED_TTL_MS + 1;
  assert.equal(room.tick(), true);
});

// ---------- over the network ----------

const quiet = { info() {}, warn() {}, error() {} };
const photo = () => sharp({ create: { width: 1600, height: 1200, channels: 3, background: '#88aacc' } }).jpeg().toBuffer();
const postJson = (url, body) => fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

async function start(opts = {}) {
  const uploadDir = await fs.mkdtemp(path.join(os.tmpdir(), 'jigsaw-lc-'));
  const ctx = createServer({ uploadDir, log: quiet, reconcileAfterMs: 0, ...opts });
  await new Promise((r) => ctx.server.listen(0, r));
  const url = `http://127.0.0.1:${ctx.server.address().port}`;
  return { ...ctx, url, stop: () => new Promise((r) => { ctx.close(); ctx.rooms.close(); ctx.io.close(() => r()); }) };
}
const join = (url, roomId, playerId) => {
  const s = connect(url, { auth: { roomId, playerId, name: playerId.slice(0, 5) }, transports: ['websocket'], reconnection: false, forceNew: true });
  return new Promise((resolve) => s.once('snapshot', (snap) => resolve({ s, snap })));
};

function fakeBachs() {
  let n = 0;
  const f = {
    checkouts: [],
    state: {},
    async createCheckout(p) {
      f.checkouts.push(p);
      n++;
      return { checkout_id: `chk_${n}`, checkout_url: `https://pay.example/${n}` };
    },
    async getCheckout(id) {
      return f.state[id] || { status: 'open', payment_status: null };
    },
    async refund() {
      return { refund_id: 'r' };
    },
  };
  return f;
}

test('paid room: creator alone has no clock; friend joins and everyone gets the timer; paid extension adds an hour', async () => {
  const bachs = fakeBachs();
  const srv = await start({ bachs });
  const socks = [];
  try {
    const up = await (await fetch(`${srv.url}/api/uploads`, { method: 'POST', headers: { 'content-type': 'image/jpeg' }, body: await photo() })).json();
    const { roomId } = await (await postJson(`${srv.url}/api/rooms`, { uploadId: up.uploadId, tier: 50, seed: 1, playerId: 'creator-0001', returnOrigin: 'https://a-b.trycloudflare.com' })).json();
    bachs.state.chk_1 = { status: 'completed', payment_status: 'succeeded', amount: '100.00', currency: 'NGN', charge: { payment_id: 'ch_1' } };
    assert.equal((await (await fetch(`${srv.url}/api/rooms/${roomId}`)).json()).status, 'ready');

    const A = await join(srv.url, roomId, 'creator-0001');
    socks.push(A.s);
    assert.equal(A.snap.timer.startedAt, null, 'no clock while the creator is alone');
    const timerEvt = new Promise((r) => A.s.once('timer', r));
    const B = await join(srv.url, roomId, 'friend-00001');
    socks.push(B.s);
    const t1 = await timerEvt;
    assert.ok(t1.expiresAt > Date.now() + 59 * 60_000);
    assert.equal((await srv.store.getRoom(roomId)).status, 'active', 'payments record in step');

    // Too early to extend.
    const early = await postJson(`${srv.url}/api/rooms/${roomId}/extensions`, { returnOrigin: 'https://a-b.trycloudflare.com' });
    assert.equal((await early.json()).error.code, 'EXTENSION_TOO_EARLY');

    // Last 10 minutes: extension checkout, back to the room page afterwards.
    const room = srv.rooms.rooms.get(roomId);
    room.expiresAt = Date.now() + 5 * 60_000;
    const ext = await (await postJson(`${srv.url}/api/rooms/${roomId}/extensions`, { returnOrigin: 'https://a-b.trycloudflare.com' })).json();
    assert.equal(ext.price, '100.00');
    assert.equal(bachs.checkouts[1].amount, '100.00');
    assert.equal(bachs.checkouts[1].successUrl, `https://a-b.trycloudflare.com/r/${roomId}?ext=1`);

    // Paid: the status check confirms with Bachs and every player gets the new timer.
    bachs.state.chk_2 = { status: 'completed', payment_status: 'succeeded', amount: '100.00', currency: 'NGN', charge: { payment_id: 'ch_2' } };
    const before = room.expiresAt;
    const pushed = new Promise((r) => B.s.once('timer', r));
    await fetch(`${srv.url}/api/rooms/${roomId}`);
    const t2 = await pushed;
    assert.equal(t2.expiresAt, before + 60 * 60_000);
    assert.equal(t2.totalMinutes, 120);
  } finally {
    for (const s of socks) s.disconnect();
    await srv.stop();
  }
});

test('free test room: extension is instant; expiry is broadcast', async () => {
  const srv = await start();
  const socks = [];
  try {
    const { roomId } = await (await postJson(`${srv.url}/api/dev/rooms`, { target: 50, playerId: 'creator-0001' })).json();
    const A = await join(srv.url, roomId, 'creator-0001');
    const B = await join(srv.url, roomId, 'friend-00001');
    socks.push(A.s, B.s);
    const ext = await (await postJson(`${srv.url}/api/rooms/${roomId}/extensions`, {})).json();
    assert.equal(ext.extended, true);
    assert.equal(ext.timer.totalMinutes, 120);
    // Force time up and wait for the sweep (every 2 s).
    const room = srv.rooms.rooms.get(roomId);
    room.expiresAt = Date.now() - 1;
    const expired = await new Promise((r) => A.s.once('room:expired', r));
    assert.equal(expired.expired, true);
    const late = await postJson(`${srv.url}/api/rooms/${roomId}/extensions`, {});
    assert.equal((await late.json()).error.code, 'ROOM_EXPIRED');
  } finally {
    for (const s of socks) s.disconnect();
    await srv.stop();
  }
});

test('clean-up deletes photos of rooms that ended over a day ago', async () => {
  const srv = await start();
  try {
    const up = await (await fetch(`${srv.url}/api/uploads`, { method: 'POST', headers: { 'content-type': 'image/jpeg' }, body: await photo() })).json();
    const { roomId } = await (await postJson(`${srv.url}/api/rooms`, { uploadId: up.uploadId, tier: 50, seed: 1, playerId: 'creator-0001' })).json();
    assert.equal((await fetch(srv.url + up.url)).status, 200);
    const room = srv.rooms.rooms.get(roomId);
    room.expiredAt = Date.now() - 25 * 60 * 60 * 1000;
    srv.creation.uploads.get(up.uploadId).at = Date.now() - 25 * 60 * 60 * 1000;
    await srv.creation.sweep();
    assert.equal(srv.rooms.rooms.has(roomId), false);
    assert.equal((await fetch(srv.url + up.url)).status, 404);
  } finally {
    await srv.stop();
  }
});
