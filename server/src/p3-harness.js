// P3 (throwaway): Bachs sandbox end to end with the real payments module.
//   BACHS_API_KEY=sk_sandbox_... BACHS_WEBHOOK_SECRET=whsec_... PUBLIC_URL=http://localhost:3000 npm run p3
// Webhooks reach it through `bachs listen --forward-to localhost:3000/webhooks/bachs`
// or a public URL. Without them, the status endpoint reconciles with the API.

import express from 'express';
import crypto from 'node:crypto';
import { createBachsClient, BACHS_SANDBOX_URL } from './payments/bachs.js';
import { createPaymentService } from './payments/service.js';
import { createMemoryStore } from './payments/memory-store.js';
import { bachsWebhookRouter } from './payments/webhook-route.js';
import { TIERS, includedMinutes } from './payments/pricing.js';

const PORT = Number(process.env.PORT || 3000);
const PUBLIC_URL = process.env.PUBLIC_URL || `http://localhost:${PORT}`;
const RECONCILE_AFTER_MS = Number(process.env.P3_RECONCILE_AFTER_MS || 60_000);

const bachs = createBachsClient({ apiKey: process.env.BACHS_API_KEY, baseUrl: process.env.BACHS_BASE_URL || BACHS_SANDBOX_URL });
const store = createMemoryStore();
const service = createPaymentService({ bachs, store, publicUrl: PUBLIC_URL });

const app = express();
app.use(bachsWebhookRouter({ secrets: (process.env.BACHS_WEBHOOK_SECRET || '').split(',').filter(Boolean), service }));
app.use(express.json({ limit: '16kb' }));

app.post('/api/rooms', async (req, res) => {
  const tier = Number(req.body?.tier);
  if (!TIERS.includes(tier)) return res.status(400).json({ error: { code: 'BAD_TIER' } });
  const room = await store.createRoom({ id: crypto.randomUUID(), tier, status: 'pending_payment', totalMinutes: includedMinutes(tier), expiresAt: null });
  try {
    const { checkoutUrl, paymentId } = await service.startCreation(room);
    res.json({ roomId: room.id, paymentId, checkoutUrl });
  } catch (err) {
    console.error(err);
    res.status(502).json({ error: { code: err.code || 'BACHS_ERROR', message: err.message } });
  }
});

app.get('/api/rooms/:id', async (req, res) => {
  const room = await store.getRoom(req.params.id);
  if (!room) return res.status(404).json({ error: { code: 'NOT_FOUND' } });
  const payments = await store.listPaymentsForRoom(room.id);
  // Late webhook? Ask Bachs directly.
  for (const p of payments) {
    if (p.status === 'pending' || p.status === 'expired') {
      try {
        p.reconcile = await service.reconcile(p.id, { afterMs: RECONCILE_AFTER_MS });
      } catch (err) {
        p.reconcile = `error: ${err.message}`;
      }
    }
  }
  const fresh = await store.getRoom(room.id);
  res.json({ room: fresh, payments: await store.listPaymentsForRoom(room.id), reconcile: payments.map((p) => p.reconcile).filter(Boolean) });
});

const page = (body) => `<!doctype html><meta name=viewport content="width=device-width,initial-scale=1"><title>P3 Bachs</title>
<style>body{font:16px system-ui;margin:24px;max-width:520px}button,select{font:inherit;padding:10px 14px}pre{background:#f3f3f3;padding:10px;white-space:pre-wrap}</style>${body}`;

app.get('/', (_req, res) =>
  res.send(
    page(`<h1>P3: Bachs sandbox</h1>
<p><select id=t>${TIERS.map((t) => `<option ${t === 500 ? 'selected' : ''}>${t}</option>`).join('')}</select> <button id=b>Pay</button></p><pre id=o></pre>
<script>b.onclick=async()=>{o.textContent='creating checkout…';const r=await fetch('/api/rooms',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({tier:+t.value})});const j=await r.json();o.textContent=JSON.stringify(j,null,1);if(j.checkoutUrl)location=j.checkoutUrl}</script>`),
  ),
);

// The redirect proves nothing; this page only polls our server.
app.get('/paid', (req, res) =>
  res.send(
    page(`<h1>Checking payment…</h1><pre id=o></pre>
<script>const id=${JSON.stringify(String(req.query.room || ''))};async function poll(){const r=await fetch('/api/rooms/'+encodeURIComponent(id));const j=await r.json();o.textContent=JSON.stringify(j,null,1);if(j.room&&j.room.status==='paid'){document.querySelector('h1').textContent='Paid: room unlocked'}else setTimeout(poll,2000)}poll()</script>`),
  ),
);

app.listen(PORT, () => console.log(`P3 harness on ${PUBLIC_URL} (Bachs ${process.env.BACHS_BASE_URL || BACHS_SANDBOX_URL})`));
