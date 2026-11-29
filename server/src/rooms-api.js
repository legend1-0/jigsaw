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
    return {
      config: { seed, imageW: up.w, imageH: up.h, target, rotation: body.rotation !== false, imageUrl: up.url },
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
    if (rec.status === 'pending_payment' && payments) {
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
    res.json({ roomId: fresh.id, status: isLive ? 'ready' : fresh.status, tier: fresh.tier });
  });

  return { router, goLive, uploads };
}
