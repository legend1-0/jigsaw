import { test } from 'node:test';
import assert from 'node:assert/strict';
import { io as connect } from 'socket.io-client';
import { Room, MAX_PLAYERS } from '../src/realtime/room.js';
import { createServer } from '../src/app.js';
import { BoardState } from '../../packages/engine/src/state.js';
import { applyEvent, checkSeq } from '../../packages/engine/src/sync.js';
import { mulberry32 } from '../../packages/engine/src/rng.js';

const config = { seed: 77, imageW: 2048, imageH: 1536, target: 50, rotation: false };

// ---------- Room (no sockets) ----------

test('max 4 players; a returning player keeps their seat', () => {
  const room = new Room('r', config);
  for (let i = 0; i < MAX_PLAYERS; i++) assert.ok(room.join(`player-${i}-xxxx`, `P${i}`).player);
  assert.equal(room.join('player-5-xxxx', 'P5').error, 'ROOM_FULL');
  room.disconnect('player-0-xxxx');
  assert.ok(room.join('player-0-xxxx').player, 'returning player gets back in');
});

test('only one player can hold a group; disconnect and timeout free it', () => {
  let t = 0;
  const room = new Room('r', config, { now: () => t });
  room.join('aaaaaaaa1');
  room.join('bbbbbbbb2');
  assert.ok(room.grab('aaaaaaaa1', 3).granted);
  assert.equal(room.grab('bbbbbbbb2', 3).reason, 'LOCKED');
  assert.ok(room.rotate('bbbbbbbb2', 3, 0, 0).denied, 'rotation is off');
  assert.equal(room.move('bbbbbbbb2', 3, 1, 1), null, 'cannot move it either');
  assert.deepEqual(room.disconnect('aaaaaaaa1'), [3]);
  assert.ok(room.grab('bbbbbbbb2', 3).granted);
  t += 9000;
  assert.deepEqual(room.expireLocks(), [3]);
});

test('drop next to the right neighbour merges; bad input is refused', () => {
  const room = new Room('r', config);
  room.join('aaaaaaaa1');
  const s = room.state;
  const a = s.pieceGroup[0];
  const b = s.pieceGroup[1];
  const ga = s.groups.get(a);
  // Make b's rotation match a, then drop it where it belongs.
  s.groups.get(b).rot = ga.rot;
  room.grab('aaaaaaaa1', b);
  const res = room.drop('aaaaaaaa1', b, ga.x + 2, ga.y - 1);
  assert.equal(res.events[0][0], 'merged');
  assert.equal(res.events[0][1].seq, 1);
  assert.ok(room.drop('aaaaaaaa1', b, NaN, 0).denied);
  assert.ok(room.drop('aaaaaaaa1', 9999, 0, 0).denied);
});

// ---------- over real sockets ----------

async function startServer(opts) {
  const ctx = createServer(opts);
  await new Promise((r) => ctx.server.listen(0, r));
  const url = `http://127.0.0.1:${ctx.server.address().port}`;
  return { ...ctx, url, stop: () => new Promise((r) => { ctx.rooms.close(); ctx.io.close(() => r()); }) };
}

/** A headless player: keeps its own BoardState in sync like the browser does. */
function player(url, roomId, playerId) {
  const socket = connect(url, { auth: { roomId, playerId, name: playerId.slice(0, 6) }, transports: ['websocket'], forceNew: true, reconnection: false });
  const me = { socket, state: null, local: { seq: 0 }, locks: new Map(), log: [], gaps: 0 };
  me.ready = new Promise((resolve, reject) => {
    socket.on('snapshot', (snap) => {
      if (!me.state) me.state = new BoardState(new Room('tmp', snap.config).puzzle);
      me.state.loadSnapshot(snap);
      me.local.seq = snap.seq;
      me.locks = new Map(snap.locks);
      resolve(me);
    });
    socket.on('fatal', (e) => reject(new Error(e.code)));
  });
  for (const type of ['placed', 'rotated', 'merged', 'room:completed']) {
    socket.on(type, (p) => {
      const r = checkSeq(me.local, p.seq);
      if (r === 'gap') {
        me.gaps++;
        socket.emit('resync');
      }
      if (r === 'ok') applyEvent(me.state, type, p);
      me.log.push(type);
    });
  }
  socket.on('moved', (p) => me.state && applyEvent(me.state, 'moved', p));
  socket.on('grabbed', (p) => me.locks.set(p.g, p.by));
  socket.on('released', (p) => me.locks.delete(p.g));
  me.once = (event) => new Promise((r) => socket.once(event, r));
  return me;
}

const settle = (ms = 150) => new Promise((r) => setTimeout(r, ms));

test('two players: grabs, moves, merges and late join all stay in sync', async () => {
  const srv = await startServer();
  try {
    const { roomId } = await (await fetch(`${srv.url}/api/dev/rooms`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ target: 50 }) })).json();
    const room = srv.rooms.rooms.get(roomId);
    const A = await player(srv.url, roomId, 'alice-000001').ready;
    const B = await player(srv.url, roomId, 'bobby-000002').ready;

    // A grabs a group; B is refused.
    const g = room.state.pieceGroup[1];
    A.socket.emit('grab', { g });
    await settle();
    assert.equal(B.locks.get(g), 'alice-000001');
    B.socket.emit('grab', { g });
    const denied = await B.once('grab:denied');
    assert.equal(denied.reason, 'LOCKED');

    // A drags: B sees the moves.
    A.socket.emit('move', { g, x: 123.4, y: 56.7 });
    await settle();
    assert.equal(B.state.groups.get(g).x, 123.4);

    // A drops piece 1 exactly beside piece 0 (same rotation): both see the merge.
    const g0 = room.state.groups.get(room.state.pieceGroup[0]);
    room.state.groups.get(g).rot = g0.rot; // test shortcut: align rotation on the server
    A.socket.emit('drop', { g, x: g0.x, y: g0.y });
    await settle();
    assert.equal(A.log.at(-1), 'merged');
    assert.equal(B.log.at(-1), 'merged');

    // Late joiner gets a snapshot equal to everyone else's state.
    const C = await player(srv.url, roomId, 'carol-000003').ready;
    for (const p of [A, B, C]) assert.deepEqual(Array.from(p.state.pieceGroup), Array.from(room.state.pieceGroup));

    // A disconnects while holding a group: it is released for the others.
    const h = room.state.order[0];
    A.socket.emit('grab', { g: h });
    await settle();
    A.socket.disconnect();
    await settle();
    assert.equal(B.locks.has(h), false);
    for (const p of [B, C]) p.socket.disconnect();
  } finally {
    await srv.stop();
  }
});

test('rate limit drops a flood of actions', async () => {
  const srv = await startServer();
  try {
    const { roomId } = await (await fetch(`${srv.url}/api/dev/rooms`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ target: 50 }) })).json();
    const A = await player(srv.url, roomId, 'flood-0000001').ready;
    let grabbed = 0;
    A.socket.on('grabbed', () => grabbed++);
    for (let i = 0; i < 100; i++) A.socket.emit('grab', { g: i % 50 });
    await settle(300);
    assert.ok(grabbed > 0 && grabbed <= 16, `grabbed ${grabbed}`);
    A.socket.disconnect();
  } finally {
    await srv.stop();
  }
});

test('random play by 3 players converges to the server state', async () => {
  const srv = await startServer({ limits: { movesPerSec: 10000, actionsPerSec: 10000 } });
  const players = [];
  try {
    const { roomId } = await (await fetch(`${srv.url}/api/dev/rooms`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ target: 100 }) })).json();
    const room = srv.rooms.rooms.get(roomId);
    for (const id of ['p1-aaaaaaaa', 'p2-bbbbbbbb', 'p3-cccccccc']) players.push(await player(srv.url, roomId, id).ready);
    const rng = mulberry32(2024);
    // Cheat a little so merges actually happen: drop groups at their solved transform.
    for (let step = 0; step < 300; step++) {
      const me = players[Math.floor(rng() * players.length)];
      const roll = rng();
      // Sometimes pick an upright group and drop it at its home spot, so merges happen.
      const upright = [...room.state.groups.values()].filter((x) => x.rot === 0).map((x) => x.id);
      const ids = roll < 0.6 && upright.length ? upright : [...me.state.groups.keys()];
      const g = ids[Math.floor(rng() * ids.length)];
      {
        me.socket.emit('grab', { g });
        me.socket.emit('move', { g, x: rng() * 3000 - 500, y: rng() * 2000 - 500 });
        const sg = room.state.groups.get(g);
        const home = roll < 0.6 && sg && sg.rot === 0;
        me.socket.emit('drop', { g, x: home ? 0.5 : rng() * 3000 - 500, y: home ? -0.5 : rng() * 2000 - 500 });
      }
      if (step % 10 === 0) await settle(30); // stay under the per-connection rate limit
    }
    await settle(400);
    const truth = room.state.toSnapshot();
    assert.ok(room.state.groups.size < room.puzzle.count, 'some merges happened');
    for (const p of players) {
      assert.deepEqual(Array.from(p.state.pieceGroup), truth.pieceGroup, 'piece membership matches');
      const mine = new Map(p.state.toSnapshot().groups.map(([id, x, y, r]) => [id, [x, y, r]]));
      for (const [id, x, y, r] of truth.groups) {
        const [mx, my, mr] = mine.get(id);
        assert.ok(Math.abs(mx - x) < 0.2 && Math.abs(my - y) < 0.2 && mr === r, `group ${id} transform matches`);
      }
    }
  } finally {
    for (const p of players) p.socket.disconnect();
    await srv.stop();
  }
});

// ---------- chat and voice signalling ----------

async function newRoom(srv, target = 50) {
  const r = await fetch(`${srv.url}/api/dev/rooms`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ target }) });
  return (await r.json()).roomId;
}

test('chat: broadcast, cleaned, kept for late joiners, rate limited', async () => {
  const srv = await startServer();
  const people = [];
  try {
    const roomId = await newRoom(srv);
    const A = await player(srv.url, roomId, 'chat-a-000001').ready;
    const B = await player(srv.url, roomId, 'chat-b-000002').ready;
    people.push(A, B);
    const got = B.once('chat');
    A.socket.emit('chat', { text: '  hello\u0000 there  ' });
    const msg = await got;
    assert.equal(msg.text, 'hello there');
    assert.equal(msg.from, 'chat-a-000001');
    A.socket.emit('chat', { text: '   ' }); // empty: ignored
    A.socket.emit('chat', { text: 'x'.repeat(1000) });
    await settle();
    const C = await player(srv.url, roomId, 'chat-c-000003').ready;
    people.push(C);
    const snap = srv.rooms.rooms.get(roomId).snapshot();
    assert.equal(snap.chat[0].text, 'hello there');
    assert.equal(snap.chat[1].text.length, 300);
    // Flood: only the burst gets through.
    let seen = 0;
    B.socket.on('chat', () => seen++);
    for (let i = 0; i < 20; i++) A.socket.emit('chat', { text: `spam ${i}` });
    await settle(300);
    assert.ok(seen <= 6, `saw ${seen}`);
  } finally {
    for (const p of people) p.socket.disconnect();
    await srv.stop();
  }
});

test('voice: peers list, signals only reach their target, leaving updates everyone', async () => {
  const srv = await startServer();
  const people = [];
  try {
    const roomId = await newRoom(srv);
    const A = await player(srv.url, roomId, 'voice-a-00001').ready;
    const B = await player(srv.url, roomId, 'voice-b-00002').ready;
    const C = await player(srv.url, roomId, 'voice-c-00003').ready;
    people.push(A, B, C);
    let peers = A.once('voice:peers');
    A.socket.emit('voice:join');
    assert.deepEqual((await peers).map((p) => p.id), ['voice-a-00001']);
    peers = A.once('voice:peers');
    B.socket.emit('voice:join');
    assert.deepEqual((await peers).map((p) => p.id).sort(), ['voice-a-00001', 'voice-b-00002']);

    // A → B offer reaches B only.
    let cGot = 0;
    C.socket.on('voice:signal', () => cGot++);
    const bGot = B.once('voice:signal');
    A.socket.emit('voice:signal', { to: 'voice-b-00002', description: { type: 'offer', sdp: 'v=0 fake' } });
    const sig = await bGot;
    assert.equal(sig.from, 'voice-a-00001');
    assert.equal(sig.description.type, 'offer');
    // C is not in the call: signals to or from C are dropped.
    A.socket.emit('voice:signal', { to: 'voice-c-00003', candidate: { candidate: 'x' } });
    C.socket.emit('voice:signal', { to: 'voice-a-00001', candidate: { candidate: 'x' } });
    // Bad payload dropped.
    A.socket.emit('voice:signal', { to: 'voice-b-00002', description: { type: 'evil', sdp: 1 } });
    await settle();
    assert.equal(cGot, 0);

    // Mute shows in the list; disconnect removes from the call.
    peers = B.once('voice:peers');
    A.socket.emit('voice:mute', { muted: true });
    assert.equal((await peers).find((p) => p.id === 'voice-a-00001').muted, true);
    peers = B.once('voice:peers');
    A.socket.disconnect();
    assert.deepEqual((await peers).map((p) => p.id), ['voice-b-00002']);
  } finally {
    for (const p of people) p.socket.disconnect();
    await srv.stop();
  }
});

test('ICE endpoint gives STUN by default', async () => {
  const srv = await startServer();
  try {
    const { iceServers } = await (await fetch(`${srv.url}/api/ice`)).json();
    assert.ok(iceServers[0].urls.some((u) => u.startsWith('stun:')));
  } finally {
    await srv.stop();
  }
});

test('characters are cleaned; merges record who did it and count their pieces', () => {
  const room = new Room('r', config);
  const { player } = room.join('aaaaaaaa1', 'Ada', { skin: '#3D2314', hair: 'locs', evil: '<script>' });
  assert.deepEqual(player.avatar, { skin: '#3D2314', hair: 'locs' });
  assert.deepEqual(room.join('bbbbbbbb2', 'B', { skin: 'red', hair: 'mohawk' }).player.avatar, { skin: '#8D5524', hair: 'afro' });
  const s = room.state;
  const a = s.pieceGroup[0];
  const b = s.pieceGroup[1];
  const ga = s.groups.get(a);
  room.grab('aaaaaaaa1', b);
  const ev = room.drop('aaaaaaaa1', b, ga.x, ga.y).events[0];
  assert.equal(ev[0], 'merged');
  assert.equal(ev[1].by, 'aaaaaaaa1');
  assert.equal(room.snapshot().contrib.aaaaaaaa1, 1);
});
