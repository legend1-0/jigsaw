import { test } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { verifyWebhook, signWebhook, BachsWebhookError, createBachsClient } from '../src/payments/bachs.js';
import { createPaymentService } from '../src/payments/service.js';
import { createMemoryStore } from '../src/payments/memory-store.js';
import { bachsWebhookRouter } from '../src/payments/webhook-route.js';
import { creationPrice } from '../src/payments/pricing.js';

const SECRET = 'whsec_test_secret';
const quiet = { info() {}, warn() {}, error() {} };

// ---------- signature ----------

test('valid V2 signature verifies and returns the event', () => {
  const body = JSON.stringify({ id: 'evt_1', type: 'collection.succeeded' });
  const ev = verifyWebhook(body, signWebhook(body, SECRET), SECRET);
  assert.equal(ev.id, 'evt_1');
});

test('tampered body, wrong secret, stale timestamp and missing headers are rejected', () => {
  const body = JSON.stringify({ id: 'evt_1', type: 'collection.succeeded', data: { amount: '100.00' } });
  const h = signWebhook(body, SECRET);
  assert.throws(() => verifyWebhook(body.replace('100.00', '1.00'), h, SECRET), BachsWebhookError);
  assert.throws(() => verifyWebhook(body, h, 'whsec_other'), BachsWebhookError);
  const old = signWebhook(body, SECRET, Math.floor(Date.now() / 1000) - 600);
  assert.throws(() => verifyWebhook(body, old, SECRET), /tolerance/);
  assert.throws(() => verifyWebhook(body, {}, SECRET), /missing/);
});

test('during secret rotation any v1 value may match', () => {
  const body = '{"id":"evt_2","type":"x"}';
  const t = Math.floor(Date.now() / 1000);
  const oldSig = signWebhook(body, 'whsec_old', t)['X-Bachs-Signature'];
  const newSig = signWebhook(body, 'whsec_new', t)['X-Bachs-Signature'];
  const headers = { 'x-bachs-signature-v2': `t=${t},v1=${oldSig},v1=${newSig}` };
  assert.equal(verifyWebhook(body, headers, 'whsec_new').id, 'evt_2');
  assert.equal(verifyWebhook(body, headers, ['whsec_x', 'whsec_old']).id, 'evt_2');
});

test('legacy headers still verify', () => {
  const body = '{"id":"evt_3","type":"x"}';
  const h = signWebhook(body, SECRET);
  assert.equal(verifyWebhook(body, { 'X-Bachs-Timestamp': h['X-Bachs-Timestamp'], 'X-Bachs-Signature': h['X-Bachs-Signature'] }, SECRET).id, 'evt_3');
});

// ---------- flow ----------

function fakeBachs() {
  const calls = { checkouts: [], refunds: [], gets: [] };
  let n = 0;
  return {
    calls,
    checkoutState: {},
    async createCheckout(p) {
      calls.checkouts.push(p);
      n++;
      return { checkout_id: `chk_${n}`, checkout_url: `https://checkout.example/c/${n}`, status: 'open' };
    },
    async getCheckout(id) {
      calls.gets.push(id);
      return this.checkoutState[id] || { checkout_id: id, status: 'open', payment_status: null };
    },
    async refund(p) {
      calls.refunds.push(p);
      return { refund_id: `ref_${calls.refunds.length}`, status: 'pending' };
    },
  };
}

async function setup({ clock = { t: 1_000_000 } } = {}) {
  const store = createMemoryStore();
  const bachs = fakeBachs();
  const service = createPaymentService({ bachs, store, publicUrl: 'https://app.example', log: quiet, now: () => clock.t });
  const room = await store.createRoom({ id: 'room_1', tier: 500, status: 'pending_payment', totalMinutes: 120, expiresAt: null });
  return { store, bachs, service, room, clock };
}

const succeeded = (id, checkoutId, amount = '150.00', extra = {}) => ({
  id,
  type: 'collection.succeeded',
  data: { charge_id: `ch_${id}`, checkout_id: checkoutId, status: 'SUCCEEDED', amount, currency: 'NGN', ...extra },
});

test('price comes from the server table and checkout is idempotent per payment', async () => {
  const { service, bachs, room } = await setup();
  const r = await service.startCreation(room);
  assert.equal(bachs.calls.checkouts[0].amount, creationPrice(500));
  assert.equal(bachs.calls.checkouts[0].amount, '150.00');
  assert.equal(bachs.calls.checkouts[0].idempotencyKey, r.paymentId);
  assert.equal(bachs.calls.checkouts[0].reference, r.paymentId);
});

test('webhook marks the room paid exactly once, redelivery is a no-op', async () => {
  const { service, store, room } = await setup();
  const { checkoutId } = await service.startCreation(room);
  assert.equal(await service.handleEvent(succeeded('evt_a', checkoutId)), 'paid');
  assert.equal(await service.handleEvent(succeeded('evt_a', checkoutId)), 'duplicate-event');
  // checkout.completed for the same payment arriving second
  const completed = { id: 'evt_b', type: 'checkout.completed', data: { checkout_id: checkoutId, payment_status: 'paid', amount: '150.00', currency: 'NGN' } };
  assert.equal(await service.handleEvent(completed), 'already-paid');
  assert.equal((await store.getRoom(room.id)).status, 'paid');
});

test('checkout.completed first, then collection.succeeded: paid once and charge id kept', async () => {
  const { service, store, room } = await setup();
  const { checkoutId, paymentId } = await service.startCreation(room);
  const completed = { id: 'evt_c', type: 'checkout.completed', data: { checkout_id: checkoutId, payment_status: 'paid', amount: '150.00', currency: 'NGN' } };
  assert.equal(await service.handleEvent(completed), 'paid');
  assert.equal(await service.handleEvent(succeeded('evt_d', checkoutId)), 'already-paid');
  assert.equal((await store.getPayment(paymentId)).chargeId, 'ch_evt_d');
});

test('wrong amount or currency never unlocks the room', async () => {
  const { service, store, room } = await setup();
  const { checkoutId } = await service.startCreation(room);
  assert.equal(await service.handleEvent(succeeded('evt_e', checkoutId, '1.00')), 'mismatch');
  assert.equal((await store.getRoom(room.id)).status, 'pending_payment');
  const { checkoutId: c2 } = await service.startCreation(room); // mismatch row is not pending, so a new checkout
  assert.equal(await service.handleEvent(succeeded('evt_f', c2, '150.00', { currency: 'USD' })), 'mismatch');
  assert.equal((await store.getRoom(room.id)).status, 'pending_payment');
});

test('paying twice for one room refunds the second payment', async () => {
  const { service, store, bachs, room } = await setup();
  const a = await service.startCreation(room);
  await store.updatePayment(a.paymentId, { checkoutUrl: null }); // force a second, separate checkout
  const b = await service.startCreation(room);
  assert.notEqual(a.checkoutId, b.checkoutId);
  assert.equal(await service.handleEvent(succeeded('evt_g', a.checkoutId)), 'paid');
  assert.equal(await service.handleEvent(succeeded('evt_h', b.checkoutId)), 'refunded-duplicate');
  assert.equal(bachs.calls.refunds.length, 1);
  assert.equal(bachs.calls.refunds[0].chargeId, 'ch_evt_h');
  assert.equal((await store.getPayment(b.paymentId)).status, 'refunded');
});

test('a failed attempt is not final; a later success still pays', async () => {
  const { service, store, room } = await setup();
  const { checkoutId } = await service.startCreation(room);
  const failed = { id: 'evt_i', type: 'collection.failed', data: { checkout_id: checkoutId, reason: 'declined' } };
  assert.equal(await service.handleEvent(failed), 'attempt-failed');
  assert.equal(await service.handleEvent(succeeded('evt_j', checkoutId)), 'paid');
  assert.equal((await store.getRoom(room.id)).status, 'paid');
});

test('late bank transfer after checkout.expired still pays the room', async () => {
  const { service, store, room } = await setup();
  const { checkoutId } = await service.startCreation(room);
  assert.equal(await service.handleEvent({ id: 'evt_k', type: 'checkout.expired', data: { checkout_id: checkoutId } }), 'expired');
  assert.equal(await service.handleEvent(succeeded('evt_l', checkoutId)), 'paid');
  assert.equal((await store.getRoom(room.id)).status, 'paid');
});

test('reconcile asks Bachs when the webhook is late, and only after the wait', async () => {
  const { service, store, bachs, room, clock } = await setup();
  const { checkoutId, paymentId } = await service.startCreation(room);
  assert.equal(await service.reconcile(paymentId), 'too-soon');
  clock.t += 61_000;
  assert.equal(await service.reconcile(paymentId), 'still-open');
  bachs.checkoutState[checkoutId] = { checkout_id: checkoutId, status: 'completed', payment_status: 'succeeded', amount: '150.00', currency: 'NGN', charge: { payment_id: 'ch_r' } }; // real sandbox shape
  assert.equal(await service.reconcile(paymentId), 'paid');
  assert.equal((await store.getRoom(room.id)).status, 'paid');
  assert.equal((await store.getPayment(paymentId)).chargeId, 'ch_r');
  // The webhook arriving afterwards changes nothing.
  assert.equal(await service.handleEvent(succeeded('evt_m', checkoutId)), 'already-paid');
});

test('extension adds an hour; one paid after the room ended is refunded', async () => {
  const { service, store, bachs, room, clock } = await setup();
  await store.updateRoom(room.id, { status: 'active', expiresAt: clock.t + 5 * 60_000 });
  const ext = await service.startExtension(await store.getRoom(room.id));
  assert.equal(bachs.calls.checkouts[0].amount, '100.00');
  assert.equal(await service.handleEvent(succeeded('evt_n', ext.checkoutId, '100.00')), 'extended');
  const r = await store.getRoom(room.id);
  assert.equal(r.expiresAt, clock.t + 65 * 60_000);
  assert.equal(r.totalMinutes, 180);

  // Second extension started in time, but paid after the room ended.
  clock.t = r.expiresAt - 60_000;
  const ext2 = await service.startExtension(await store.getRoom(room.id));
  clock.t += 2 * 60_000;
  await store.updateRoom(room.id, { status: 'expired' });
  assert.equal(await service.handleEvent(succeeded('evt_o', ext2.checkoutId, '100.00')), 'refunded-late-extension');
  assert.equal(bachs.calls.refunds.length, 1);
});

test('extension rules: not too early, not past 6 hours', async () => {
  const { service, store, room, clock } = await setup();
  await store.updateRoom(room.id, { status: 'active', expiresAt: clock.t + 30 * 60_000 });
  await assert.rejects(service.startExtension(await store.getRoom(room.id)), { code: 'EXTENSION_TOO_EARLY' });
  await store.updateRoom(room.id, { expiresAt: clock.t + 5 * 60_000, totalMinutes: 360 });
  await assert.rejects(service.startExtension(await store.getRoom(room.id)), { code: 'ROOM_AT_LIMIT' });
});

test('if processing throws, the event can be retried', async () => {
  const { service, store, room } = await setup();
  const { checkoutId } = await service.startCreation(room);
  const orig = store.transitionRoom;
  store.transitionRoom = async () => {
    throw new Error('db down');
  };
  await assert.rejects(service.handleEvent(succeeded('evt_p', checkoutId)));
  store.transitionRoom = orig;
  // Payment row was marked paid before the failure; the retry must still finish the room.
  // (In Postgres both happen in one transaction; here we reset to simulate that rollback.)
  await store.transitionPayment((await store.getPaymentByCheckout(checkoutId)).id, ['paid'], 'pending');
  assert.equal(await service.handleEvent(succeeded('evt_p', checkoutId)), 'paid');
});

// ---------- HTTP route (raw body) ----------

test('Express route verifies the raw body and answers like Bachs expects', async () => {
  const { service, room } = await setup();
  const { checkoutId } = await service.startCreation(room);
  const app = express();
  app.use(bachsWebhookRouter({ secrets: SECRET, service, log: quiet }));
  app.use(express.json()); // a JSON parser elsewhere in the app must not break the webhook
  const server = app.listen(0);
  const url = `http://127.0.0.1:${server.address().port}/webhooks/bachs`;
  try {
    const body = JSON.stringify(succeeded('evt_q', checkoutId));
    const ok = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', ...signWebhook(body, SECRET) }, body });
    assert.equal(ok.status, 200);
    assert.equal((await ok.json()).outcome, 'paid');
    const forged = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', ...signWebhook(body, 'whsec_attacker') }, body });
    assert.equal(forged.status, 400);
    const again = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', ...signWebhook(body, SECRET) }, body });
    assert.equal((await again.json()).outcome, 'duplicate-event');
  } finally {
    server.close();
  }
});

test('client sends the documented request to Bachs', async () => {
  const seen = [];
  const client = createBachsClient({
    apiKey: 'sk_sandbox_x',
    fetch: async (url, init) => {
      seen.push({ url, init });
      return new Response(JSON.stringify({ checkout_id: 'chk_1', checkout_url: 'u' }), { status: 201 });
    },
  });
  await client.createCheckout({ amount: '100.00', reference: 'p1', idempotencyKey: 'p1' });
  const { url, init } = seen[0];
  assert.equal(url, 'https://sandbox-api.bachs.io/v1/checkout-sessions');
  assert.equal(init.headers.Authorization, 'Bearer sk_sandbox_x');
  assert.equal(init.headers['Idempotency-Key'], 'p1');
  const body = JSON.parse(init.body);
  assert.deepEqual(body.pricing, { currency: 'NGN', amount: '100.00' });
  assert.deepEqual(body.payment_method_types, ['NGN_CARD', 'NGN_BANK_TRANSFER']);
  assert.equal(body.expires_in_minutes, 30);

  const failing = createBachsClient({ apiKey: 'k', fetch: async () => new Response('{"error_code":"DEPOSIT_LIMIT_EXCEEDED","detail":"x"}', { status: 400 }) });
  await assert.rejects(failing.createCheckout({ amount: '1', reference: 'r', idempotencyKey: 'r' }), { code: 'DEPOSIT_LIMIT_EXCEEDED', status: 400 });
});

test('tapping Pay twice reuses the open checkout', async () => {
  const { service, bachs, room } = await setup();
  const a = await service.startCreation(room);
  const b = await service.startCreation(room);
  assert.equal(b.checkoutUrl, a.checkoutUrl);
  assert.ok(b.reused);
  assert.equal(bachs.calls.checkouts.length, 1);
});

test('refund blocked by unsettled balance is retried by the sweep; 409 counts as done', async () => {
  const { service, store, bachs, room, clock } = await setup();
  const a = await service.startCreation(room);
  await store.updatePayment(a.paymentId, { checkoutUrl: null });
  const b = await service.startCreation(room);
  const realRefund = bachs.refund.bind(bachs);
  let mode = 'balance';
  bachs.refund = async (p) => {
    if (mode === 'balance') throw Object.assign(new Error('Bachs API 400: INSUFFICIENT_BALANCE'), { status: 400, code: 'INSUFFICIENT_BALANCE' });
    if (mode === 'conflict') throw Object.assign(new Error('Bachs API 409'), { status: 409 });
    return realRefund(p);
  };
  await service.handleEvent(succeeded('evt_s1', a.checkoutId));
  assert.equal(await service.handleEvent(succeeded('evt_s2', b.checkoutId)), 'refunded-duplicate');
  assert.equal((await store.getPayment(b.paymentId)).status, 'refund_needed');
  assert.equal(await service.retryRefunds(), 0); // too soon
  clock.t += 11 * 60_000;
  assert.equal(await service.retryRefunds(), 1); // still no balance
  assert.equal((await store.getPayment(b.paymentId)).status, 'refund_needed');
  clock.t += 11 * 60_000;
  mode = 'ok';
  await service.retryRefunds();
  assert.equal((await store.getPayment(b.paymentId)).status, 'refunded');

  // A refund that already exists at Bachs (409) is treated as done.
  await store.updatePayment(b.paymentId, { status: 'refund_needed', refundAttemptAt: 0 });
  mode = 'conflict';
  await service.retryRefunds();
  assert.equal((await store.getPayment(b.paymentId)).status, 'refunded');
});
