// POST /webhooks/bachs. Must read the RAW body: parsing JSON first and
// re-serialising changes the bytes and breaks the signature.

import express from 'express';
import { verifyWebhook, BachsWebhookError } from './bachs.js';

export function bachsWebhookRouter({ secrets, service, log = console }) {
  const router = express.Router();
  router.post('/webhooks/bachs', express.raw({ type: () => true, limit: '256kb' }), async (req, res) => {
    let event;
    try {
      event = verifyWebhook(req.body, req.headers, secrets);
    } catch (err) {
      if (err instanceof BachsWebhookError) {
        log.warn?.('rejected webhook', err.message);
        return res.status(400).json({ error: { code: 'BAD_SIGNATURE' } });
      }
      throw err;
    }
    try {
      const outcome = await service.handleEvent(event);
      log.info?.('webhook', event.type, event.id, outcome);
      // 200 for everything we handled, including duplicates and unknown ids,
      // so Bachs stops retrying them.
      res.status(200).json({ ok: true, outcome });
    } catch (err) {
      log.error?.('webhook processing failed', event.id, err);
      // 5xx makes Bachs retry later.
      res.status(500).json({ error: { code: 'PROCESSING_FAILED' } });
    }
  });
  return router;
}
