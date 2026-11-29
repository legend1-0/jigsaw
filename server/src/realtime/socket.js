// Socket.IO wiring for rooms (ADR-003). Every payload is validated and every
// connection is rate limited. Authoritative events carry a room `seq`;
// `moved` is volatile (dropped if the connection is backed up).

import { Room } from './room.js';

const MOVE_LIMIT_PER_SEC = 20;
const ACTION_LIMIT_PER_SEC = 10;

/** Simple token bucket per connection. */
function bucket(ratePerSec, burst = ratePerSec) {
  let tokens = burst;
  let last = Date.now();
  return () => {
    const t = Date.now();
    tokens = Math.min(burst, tokens + ((t - last) / 1000) * ratePerSec);
    last = t;
    if (tokens < 1) return false;
    tokens -= 1;
    return true;
  };
}

const isInt = (n) => Number.isInteger(n) && n >= 0 && n < 10000;

/**
 * hooks.onTimerStart(room) / hooks.onExpired(room): keep the payments record in step.
 */
export function attachRooms(io, { rooms = new Map(), log = console, limits = {}, loadRoom, hooks = {} } = {}) {
  const moveRate = limits.movesPerSec ?? MOVE_LIMIT_PER_SEC;
  const actionRate = limits.actionsPerSec ?? ACTION_LIMIT_PER_SEC;
  // Free stuck locks.
  const sweep = setInterval(() => {
    for (const room of rooms.values()) {
      for (const g of room.expireLocks()) io.to(room.id).emit('released', { g });
      if (room.tick()) {
        io.to(room.id).emit('room:expired', room.timer());
        Promise.resolve(hooks.onExpired?.(room)).catch((e) => log.error?.('onExpired', e));
      }
    }
  }, 2000);
  sweep.unref?.();

  io.on('connection', async (socket) => {
    const { roomId, playerId, name, avatar } = socket.handshake.auth || {};
    // A paid room may not be in memory yet (first join after payment): load it.
    let room = typeof roomId === 'string' && roomId.length < 64 ? rooms.get(roomId) : null;
    if (!room && loadRoom && typeof roomId === 'string' && roomId.length < 64) room = await loadRoom(roomId).catch(() => null);
    if (!room || typeof playerId !== 'string' || playerId.length < 8 || playerId.length > 64) {
      socket.emit('fatal', { code: room ? 'BAD_PLAYER' : 'ROOM_NOT_FOUND' });
      return socket.disconnect(true);
    }
    const joined = room.join(playerId, name, avatar);
    if (joined.error) {
      socket.emit('fatal', { code: joined.error });
      return socket.disconnect(true);
    }
    socket.join(room.id);
    const started = room.maybeStart(playerId);
    socket.emit('snapshot', room.snapshot());
    socket.to(room.id).emit('player:joined', joined.player);
    if (started) {
      io.to(room.id).emit('timer', room.timer());
      Promise.resolve(hooks.onTimerStart?.(room)).catch((e) => log.error?.('onTimerStart', e));
    }

    room.sockets ||= new Map(); // playerId → socket id (latest connection)
    room.sockets.set(playerId, socket.id);
    const chatOk = bucket(limits.chatPerSec ?? 1, 5);
    const signalOk = bucket(limits.signalsPerSec ?? 40, 80);
    const moveOk = bucket(moveRate, moveRate * 1.5);
    const actionOk = bucket(actionRate, actionRate * 1.5);
    const broadcast = (events) => {
      for (const [type, payload] of events) io.to(room.id).emit(type, payload);
    };

    socket.on('grab', (msg) => {
      if (!actionOk() || !isInt(msg?.g)) return;
      const res = room.grab(playerId, msg.g);
      if (res.denied) return socket.emit('grab:denied', { g: msg.g, reason: res.reason });
      for (const g of res.released) io.to(room.id).emit('released', { g });
      io.to(room.id).emit('grabbed', { g: msg.g, by: playerId });
    });

    socket.on('move', (msg) => {
      if (!moveOk() || !isInt(msg?.g)) return;
      const out = room.move(playerId, msg.g, msg.x, msg.y);
      if (out) socket.volatile.to(room.id).emit('moved', out);
    });

    socket.on('drop', (msg) => {
      // Never rate limited: a lost drop would leave the group locked.
      if (!isInt(msg?.g)) return;
      const res = room.drop(playerId, msg.g, msg.x, msg.y);
      if (res.denied) return socket.emit('resync-needed');
      broadcast(res.events);
    });

    socket.on('chat', (msg) => {
      if (!chatOk()) return socket.emit('chat:slow');
      const out = room.addChat(playerId, msg?.text);
      if (out) io.to(room.id).emit('chat', out);
    });

    // Voice: audio goes phone to phone (ADR-005). The server keeps the list of
    // who is in the call and forwards WebRTC offers/answers/ICE candidates.
    const sendPeers = () => io.to(room.id).emit('voice:peers', room.voicePeers());
    socket.on('voice:join', () => {
      if (actionOk() && room.voiceJoin(playerId)) sendPeers();
    });
    socket.on('voice:leave', () => {
      if (room.voiceLeave(playerId)) sendPeers();
    });
    socket.on('voice:mute', (msg) => {
      if (actionOk() && room.voiceMute(playerId, msg?.muted)) sendPeers();
    });
    socket.on('voice:signal', (msg) => {
      if (!signalOk() || typeof msg?.to !== 'string' || !room.voice.has(playerId) || !room.voice.has(msg.to)) return;
      const kind = msg.description?.type;
      const ok = (kind === 'offer' || kind === 'answer') ? typeof msg.description.sdp === 'string' && msg.description.sdp.length < 12000 : msg.candidate !== undefined;
      if (!ok) return;
      const target = room.sockets.get(msg.to);
      if (target) io.to(target).emit('voice:signal', { from: playerId, description: msg.description, candidate: msg.candidate });
    });

    socket.on('resync', () => {
      if (actionOk()) socket.emit('snapshot', room.snapshot());
    });

    socket.on('disconnect', () => {
      // A newer connection from the same player may already have replaced this one.
      if (room.sockets.get(playerId) !== socket.id) return;
      room.sockets.delete(playerId);
      const wasInVoice = room.voice.has(playerId);
      for (const g of room.disconnect(playerId)) io.to(room.id).emit('released', { g });
      if (wasInVoice) sendPeers();
      io.to(room.id).emit('player:left', { id: playerId });
    });
  });

  const api = {
    rooms,
    close: () => clearInterval(sweep),
    createRoom: (id, config, opts) => rooms.set(id, new Room(id, config, opts)).get(id),
    emit: (roomId, type, payload) => io.to(roomId).emit(type, payload),
  };
  return api;
}
