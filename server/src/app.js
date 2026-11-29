// Realtime server for the multiplayer prototype (M3 start).
// Serves the P4 test page, a dev-only room creation endpoint, and Socket.IO.
// No payments or uploads here yet: rooms use a generated picture. Those land in M2/M4.

import express from 'express';
import http from 'node:http';
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Server } from 'socket.io';
import { attachRooms } from './realtime/socket.js';

const TIERS = [50, 100, 150, 200, 300, 500];
// Canonical picture size for generated test images. Every client must use the
// same dimensions, because the puzzle geometry is defined in these pixels.
export const TEST_IMAGE = { w: 2048, h: 1536 };

export function createServer({ staticDir, corsOrigin, limits } = {}) {
  const app = express();
  const server = http.createServer(app);
  const io = new Server(server, {
    cors: corsOrigin ? { origin: corsOrigin } : undefined,
    pingInterval: 10000,
    pingTimeout: 8000,
    maxHttpBufferSize: 16 * 1024,
  });
  const rooms = attachRooms(io, { limits });

  app.use(express.json({ limit: '4kb' }));
  if (corsOrigin) {
    app.use((req, res, next) => {
      res.set('Access-Control-Allow-Origin', corsOrigin);
      res.set('Access-Control-Allow-Headers', 'content-type');
      if (req.method === 'OPTIONS') return res.sendStatus(204);
      next();
    });
  }

  // ICE servers for voice. STUN is free; a TURN relay (needed behind strict
  // mobile NATs, ADR-005) is added via ICE_SERVERS_JSON once we have one,
  // e.g. Cloudflare TURN or Metered. Short-lived TURN credentials come in M5.
  const defaultIce = [{ urls: ['stun:stun.cloudflare.com:3478', 'stun:stun.l.google.com:19302'] }];
  app.get('/api/ice', (_req, res) => {
    let extra = [];
    try {
      extra = process.env.ICE_SERVERS_JSON ? JSON.parse(process.env.ICE_SERVERS_JSON) : [];
    } catch {}
    res.json({ iceServers: [...defaultIce, ...extra] });
  });

  app.get('/health', (_req, res) => res.json({ ok: true, rooms: rooms.rooms.size }));

  // DEV ONLY: create a free room. Replaced by paid room creation (ADR-007) in M4.
  app.post('/api/dev/rooms', (req, res) => {
    const target = Number(req.body?.target);
    if (!TIERS.includes(target)) return res.status(400).json({ error: { code: 'BAD_TIER' } });
    if (rooms.rooms.size >= 200) return res.status(503).json({ error: { code: 'TOO_MANY_ROOMS' } });
    const id = crypto.randomBytes(9).toString('base64url');
    const room = rooms.createRoom(id, {
      seed: crypto.randomInt(2 ** 31),
      imageW: TEST_IMAGE.w,
      imageH: TEST_IMAGE.h,
      target,
      rotation: req.body?.rotation !== false,
    });
    res.json({ roomId: id, pieces: room.puzzle.count });
  });

  if (staticDir) {
    app.use(express.static(staticDir));
    app.get('/r/:id', (_req, res) => res.sendFile(path.join(staticDir, 'index.html')));
  }

  return { app, server, io, rooms };
}

// Run directly: node src/app.js
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const staticDir = process.env.STATIC_DIR || path.resolve(here, '../../prototypes/p4-multiplayer/dist');
  const { server } = createServer({ staticDir, corsOrigin: process.env.CORS_ORIGIN });
  const port = Number(process.env.PORT || 3000);
  server.listen(port, () => console.log(`jigsaw realtime on :${port}`));
}
