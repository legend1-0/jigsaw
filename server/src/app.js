// Jigsaw server: realtime rooms, puzzle creation (photo upload + Bachs
// payment), voice signalling, and the P4 test page.
//
// Environment (see .env.example):
//   BACHS_API_KEY        sandbox or live key. Missing = payments off (free test rooms).
//   BACHS_BASE_URL       defaults to the Bachs sandbox.
//   BACHS_WEBHOOK_SECRET signing secret(s), comma separated. Optional until webhooks are set up.
//   PUBLIC_URL           public https origin (production). In dev, tunnel origins are accepted.
//   UPLOAD_DIR           where photos are stored (default server/uploads).
//   ICE_SERVERS_JSON     extra ICE servers (TURN) for voice.

import express from 'express';
import http from 'node:http';
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Server } from 'socket.io';
import { attachRooms } from './realtime/socket.js';
import { roomsApi } from './rooms-api.js';
import { createLocalStorage } from './storage/local.js';
import { createMemoryStore } from './payments/memory-store.js';
import { createPaymentService } from './payments/service.js';
import { createBachsClient, BACHS_SANDBOX_URL } from './payments/bachs.js';
import { bachsWebhookRouter } from './payments/webhook-route.js';
import { loadEnvFile, explainBachsKey } from './env.js';

const TIERS = [50, 100, 150, 200, 300, 500];
const here = path.dirname(fileURLToPath(import.meta.url));
// Canonical size for generated test pictures (rooms made without a photo).
export const TEST_IMAGE = { w: 2048, h: 1536 };

export function createServer({
  staticDir,
  corsOrigin,
  limits,
  uploadDir = path.resolve(here, '../uploads'),
  bachs = null, // a Bachs client; null = payments off
  webhookSecrets = [],
  publicUrl = null,
  allowTunnelOrigins = true,
  reconcileAfterMs = 30_000,
  log = console,
} = {}) {
  const app = express();
  app.set('trust proxy', 1);
  const server = http.createServer(app);
  const io = new Server(server, {
    cors: corsOrigin ? { origin: corsOrigin } : undefined,
    pingInterval: 10000,
    pingTimeout: 8000,
    maxHttpBufferSize: 16 * 1024,
  });

  const storage = createLocalStorage(uploadDir);
  const store = createMemoryStore();
  let creation; // set below; the socket layer and payments call into it
  const payments = bachs
    ? createPaymentService({ bachs, store, publicUrl: publicUrl || '', log, onExtended: (id, t) => creation.applyExtension(id, t) })
    : null;
  const rooms = attachRooms(io, {
    limits,
    loadRoom: (id) => creation.goLive(id),
    hooks: { onTimerStart: (r) => creation.hooks.onTimerStart(r), onExpired: (r) => creation.hooks.onExpired(r) },
  });
  creation = roomsApi({ storage, store, payments, live: rooms, publicUrl, allowTunnelOrigins, reconcileAfterMs });
  // Delete old photos and finished rooms, retry pending refunds.
  const cleanup = setInterval(() => creation.sweep().catch((e) => log.error?.('sweep', e)), 10 * 60 * 1000);
  cleanup.unref?.();

  // The webhook must see the raw body, so it goes before any JSON parser.
  if (payments && webhookSecrets.length) app.use(bachsWebhookRouter({ secrets: webhookSecrets, service: payments, log }));

  if (corsOrigin) {
    app.use((req, res, next) => {
      res.set('Access-Control-Allow-Origin', corsOrigin);
      res.set('Access-Control-Allow-Headers', 'content-type');
      if (req.method === 'OPTIONS') return res.sendStatus(204);
      next();
    });
  }

  app.use(creation.router);
  app.use('/images', express.static(uploadDir, { maxAge: '7d', immutable: true, index: false, dotfiles: 'deny' }));
  app.use(express.json({ limit: '4kb' }));

  // ICE servers for voice (ADR-005). STUN is free; TURN added via ICE_SERVERS_JSON.
  const defaultIce = [{ urls: ['stun:stun.cloudflare.com:3478', 'stun:stun.l.google.com:19302'] }];
  app.get('/api/ice', (_req, res) => {
    let extra = [];
    try {
      extra = process.env.ICE_SERVERS_JSON ? JSON.parse(process.env.ICE_SERVERS_JSON) : [];
    } catch {}
    res.json({ iceServers: [...defaultIce, ...extra] });
  });

  app.get('/health', (_req, res) => res.json({ ok: true, rooms: rooms.rooms.size, payments: !!payments }));

  // DEV ONLY: a free room with a generated picture (no photo, no payment).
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
      rotation: false, // rotation removed from the product (PD-6 changed 2026-11-29)
      creatorId: typeof req.body?.playerId === 'string' ? req.body.playerId.slice(0, 64) : null,
    });
    res.json({ roomId: id, pieces: room.puzzle.count });
  });

  if (staticDir) {
    app.use(express.static(staticDir));
    // Client-side routes.
    for (const route of ['/r/:id', '/paid']) app.get(route, (_req, res) => res.sendFile(path.join(staticDir, 'index.html')));
  }

  return { app, server, io, rooms, store, payments, creation, close: () => clearInterval(cleanup) };
}

// Run directly: node src/app.js
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const envReport = loadEnvFile(path.resolve(here, '../.env'));
  const staticDir = process.env.STATIC_DIR || path.resolve(here, '../../prototypes/p4-multiplayer/dist');
  const key = (process.env.BACHS_API_KEY || '').trim();
  const keyProblem = explainBachsKey(envReport, key);
  const bachs = key && !keyProblem ? createBachsClient({ apiKey: key, baseUrl: process.env.BACHS_BASE_URL || BACHS_SANDBOX_URL }) : null;
  const { server } = createServer({
    staticDir,
    corsOrigin: process.env.CORS_ORIGIN,
    uploadDir: process.env.UPLOAD_DIR || undefined,
    bachs,
    webhookSecrets: (process.env.BACHS_WEBHOOK_SECRET || '').split(',').filter(Boolean),
    publicUrl: process.env.PUBLIC_URL || null,
    allowTunnelOrigins: process.env.NODE_ENV !== 'production',
    // Without webhooks (local testing), ask Bachs directly after a few seconds.
    reconcileAfterMs: process.env.BACHS_WEBHOOK_SECRET ? 30_000 : 4_000,
  });
  const port = Number(process.env.PORT || 3000);
  server.listen(port, () => {
    console.log(`jigsaw server on :${port} (payments ${bachs ? 'ON, Bachs ' + (process.env.BACHS_BASE_URL || 'sandbox') : 'OFF: free test rooms'})`);
    if (!bachs) console.log(`  why payments are off: ${keyProblem}`);
  });
}
