// Puzzle creation flow (PD-4, ADR-006, ADR-007):
//   upload photo -> (free preview on the phone) -> create room + Bachs checkout
//   -> Bachs confirms (webhook, or we ask Bachs) -> room goes live.
// Payment state lives in the payments store; live rooms in the realtime layer.

import crypto from 'node:crypto';
import express from 'express';
import { acceptImage, ImageError, TIERS } from './images.js';
import { creationPrice, includedMinutes } from './payments/pricing.js';

const UPLOAD_TTL_MS = 24 * 60 * 60 * 1000;

/**
 * @param {object} deps
 * @param {*} deps.storage image storage (local disk now, R2 later)
 * @param {*} deps.store payments/rooms store
 * @param {*} [deps.payments] payment service; absent = payments off (free test rooms)
 * @param {*} deps.live realtime rooms ({rooms: Map, createRoom})
 * @param {string} [deps.publicUrl] fixed public origin (production)
 * @param {boolean} [deps.allowTunnelOrigins] accept https://*.trycloudflare.com as return origin (dev)
 * @param {number} [deps.reconcileAfterMs] ask Bachs directly after this long without a webhook
 */
export function roomsApi({ storage, store, payments, live, publicUrl, allowTunnelOrigins = false, reconcileAfterMs = 30_000, now = () => Date.now() }) {
  const router = express.Router();
  const uploads = new Map(); // uploadId → {key, url, w, h, tiers, at}

  const prune = () => {
    for (const [id, u] of uploads) if (now() - u.at > UPLOAD_TTL_MS) uploads.delete(id);
  };

  /** Where Bachs should send the buyer back. Never an arbitrary site. */
  function returnBase(origin) {
    if (publicUrl && origin === publicUrl) return publicUrl;
    if (allowTunnelOrigins && typeof origin === 'string' && /^https:\/\/[a-z0-9-]+\.trycloudflare\.com$/.test(origin)) return origin;
    return publicUrl || null;
  }

  async function goLive(id) {
    if (live.rooms.has(id)) return live.rooms.get(id);
    const rec = await store.getRoom(id);
    if (!rec || !['paid', 'active'].includes(rec.status)) return null;
    return live.createRoom(id, rec.config);
  }

  router.get('/api/config', (_req, res) => {
    res.json({
      payments: !!payments,
      tiers: TIERS,
      prices: Object.fromEntries(TIERS.map((t) => [t, creationPrice(t)])),
      currency: 'NGN',
    });
  });

  router.post('/api/uploads', express.raw({ type: ['image/*', 'application/octet-stream'], limit: '3mb' }), async (req, res) => {
    prune();
    if (uploads.size > 2000) return res.status(503).json({ error: { code: 'BUSY' } });
    try {
      const img = await acceptImage(req.body, storage);
      const uploadId = crypto.randomBytes(12).toString('base64url');
      uploads.set(uploadId, { ...img, at: now() });
      res.json({ uploadId, url: img.url, w: img.w, h: img.h, tiers: img.tiers });
    } catch (err) {
      if (err instanceof ImageError) return res.status(400).json({ error: { code: err.code, message: err.message } });
      throw err;
    }
  });

  /** Validate a creation request; returns the room config or an error code. */
  function buildConfig(body) {
    const up = uploads.get(body?.uploadId);
    if (!up) return { error: 'UPLOAD_NOT_FOUND' };
    const target = Number(body.tier);
    if (!up.tiers.includes(target)) return { error: 'BAD_TIER' };
    const seed = Number(body.seed);
    if (!Number.isInteger(seed) || seed < 0 || seed >= 2 ** 31) return { error: 'BAD_SEED' };
    const creatorId = typeof body.playerId === 'string' && body.playerId.length >= 8 && body.playerId.length <= 64 ? body.playerId : null;
    return {
      config: { seed, imageW: up.w, imageH: up.h, target, rotation: false, imageUrl: up.url, creatorId },
    };
  }

  router.post('/api/rooms', express.json({ limit: '2kb' }), async (req, res) => {
    const { config, error } = buildConfig(req.body);
    if (error) return res.status(400).json({ error: { code: error } });
    const id = crypto.randomBytes(9).toString('base64url');
    const rec = await store.createRoom({
      id,
      tier: config.target,
      status: payments ? 'pending_payment' : 'paid',
      totalMinutes: includedMinutes(config.target),
      expiresAt: null,
      config,
      createdAt: now(),
    });
    if (!payments) {
      // Payments switched off (local testing): the room is free.
      await goLive(id);
      return res.json({ roomId: id, free: true });
    }
    const base = returnBase(req.body.returnOrigin);
    if (!base) return res.status(500).json({ error: { code: 'NO_PUBLIC_URL', message: 'Server has no public URL for the payment redirect' } });
    try {
      const { checkoutUrl } = await payments.startCreation(rec, { returnBase: base });
      res.json({ roomId: id, checkoutUrl, price: creationPrice(config.target) });
    } catch (err) {
      res.status(502).json({ error: { code: err.code || 'PAYMENT_ERROR', message: 'Could not start the payment. Try again.' } });
    }
  });

  // Status for the "checking payment" screen. The redirect from Bachs proves
  // nothing; only this server's record (webhook or direct check) does.
  router.get('/api/rooms/:id', async (req, res) => {
    const rec = await store.getRoom(req.params.id);
    if (!rec) return res.status(404).json({ error: { code: 'NOT_FOUND' } });
    if (['pending_payment', 'active'].includes(rec.status) && payments) {
      for (const p of await store.listPaymentsForRoom(rec.id)) {
        if (p.status === 'pending' || p.status === 'expired') {
          try {
            await payments.reconcile(p.id, { afterMs: reconcileAfterMs });
          } catch {}
        }
      }
    }
    const fresh = await store.getRoom(rec.id);
    const isLive = ['paid', 'active'].includes(fresh.status);
    if (isLive) await goLive(fresh.id);
    const room = live.rooms.get(fresh.id);
    res.json({ roomId: fresh.id, status: isLive ? 'ready' : fresh.status, tier: fresh.tier, timer: room?.timer() ?? null });
  });

  // ---------- timer and extensions (PD-3) ----------

  /** Keep the payments record in step with the live room (extension checks use it). */
  const hooks = {
    async onTimerStart(room) {
      const rec = await store.getRoom(room.id);
      if (rec) await store.updateRoom(room.id, { status: 'active', startedAt: room.startedAt, expiresAt: room.expiresAt, totalMinutes: room.totalMinutes });
    },
    async onExpired(room) {
      const rec = await store.getRoom(room.id);
      if (rec) await store.updateRoom(room.id, { status: 'expired', expiredAt: room.expiredAt });
    },
  };

  /** An extension was paid (webhook or reconcile): update the live room and tell everyone. */
  function applyExtension(id, timer) {
    const room = live.rooms.get(id);
    if (room && room.syncTimer(timer)) live.emit(id, 'timer', room.timer());
  }

  router.post('/api/rooms/:id/extensions', express.json({ limit: '1kb' }), async (req, res) => {
    const room = live.rooms.get(req.params.id);
    if (!room) return res.status(404).json({ error: { code: 'NOT_FOUND' } });
    if (room.expired) return res.status(409).json({ error: { code: 'ROOM_EXPIRED', message: 'This room has ended.' } });
    if (!room.startedAt) return res.status(409).json({ error: { code: 'NOT_STARTED', message: 'The timer has not started yet.' } });
    const rec = await store.getRoom(room.id);
    if (payments && rec) {
      // Make sure the record matches the live timer before the service checks it.
      await store.updateRoom(room.id, { status: 'active', expiresAt: room.expiresAt, totalMinutes: room.totalMinutes });
      const base = returnBase(req.body?.returnOrigin);
      if (!base) return res.status(500).json({ error: { code: 'NO_PUBLIC_URL' } });
      try {
        const { checkoutUrl } = await payments.startExtension(await store.getRoom(room.id), { returnBase: base });
        return res.json({ checkoutUrl, price: '100.00' });
      } catch (err) {
        const known = { EXTENSION_TOO_EARLY: 'You can add time in the last 10 minutes.', ROOM_AT_LIMIT: 'This room is at the 6 hour limit.', ROOM_EXPIRED: 'This room has ended.' };
        if (known[err.code]) return res.status(409).json({ error: { code: err.code, message: known[err.code] } });
        return res.status(502).json({ error: { code: 'PAYMENT_ERROR', message: 'Could not start the payment. Try again.' } });
      }
    }
    // Payments off (testing) or a free test room: add the hour straight away.
    const r = room.extend(60);
    if (r.error) return res.status(409).json({ error: { code: r.error } });
    if (rec) await store.updateRoom(room.id, { expiresAt: room.expiresAt, totalMinutes: room.totalMinutes });
    live.emit(room.id, 'timer', room.timer());
    res.json({ extended: true, timer: room.timer() });
  });

  // ---------- clean-up (ADR-006 retention) ----------

  const keyOf = (url) => (url ? url.split('/').pop() : null);
  async function sweep() {
    const t = now();
    const keep = new Set();
    for (const room of live.rooms.values()) {
      const done = room.expiredAt && t - room.expiredAt > UPLOAD_TTL_MS;
      if (done) {
        live.rooms.delete(room.id);
        await store.updateRoom?.(room.id, { status: 'deleted' }).catch?.(() => {});
        if (room.config.imageUrl) await storage.remove(keyOf(room.config.imageUrl)).catch(() => {});
      } else if (room.config.imageUrl) keep.add(keyOf(room.config.imageUrl));
    }
    for (const [id, u] of uploads) {
      if (t - u.at > UPLOAD_TTL_MS) {
        uploads.delete(id);
        if (!keep.has(u.key)) await storage.remove(u.key).catch(() => {});
      }
    }
    if (payments?.retryRefunds) await payments.retryRefunds().catch(() => {});
  }

  return { router, goLive, uploads, hooks, applyExtension, sweep };
}
