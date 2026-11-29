// Payment flow for room creation and +1 hour extensions (ADR-007).
//
// Rules:
// - Price always comes from the server table.
// - A room becomes paid only from a verified webhook, or from asking the
//   Bachs API directly (reconciliation). Never from a client redirect.
// - Every event is recorded by id first, so redelivery is a no-op.
// - State changes are conditional (only from 'pending'), so races and
//   duplicates cannot double-apply.
// - collection.failed and checkout.expired are NOT final at Bachs (a retry or a
//   late bank transfer can still succeed), so a later success is still honoured.
// - Money that arrives when the room no longer needs it is refunded.
//
// `store` is an interface (in-memory now, Prisma in M2/M4). See memory-store.js.

import crypto from 'node:crypto';
import { creationPrice, EXTENSION_PRICE, MAX_ROOM_MINUTES } from './pricing.js';

const SUCCESS_TYPES = new Set(['collection.succeeded', 'checkout.completed']);

export function createPaymentService({ bachs, store, publicUrl, log = console, now = () => Date.now(), onExtended }) {
  async function startCheckout(room, kind, amount, base = publicUrl) {
    const payment = await store.createPayment({
      id: crypto.randomUUID(),
      roomId: room.id,
      kind,
      amount,
      currency: 'NGN',
      status: 'pending',
      createdAt: now(),
    });
    try {
      const checkout = await bachs.createCheckout({
        amount,
        currency: 'NGN',
        reference: payment.id,
        metadata: { room_id: room.id, payment_id: payment.id, kind },
        successUrl: kind === 'extension' ? `${base}/r/${room.id}?ext=1` : `${base}/paid?room=${room.id}`,
        cancelUrl: `${base}/?cancelled=${room.id}`,
        expiresInMinutes: 30,
        idempotencyKey: payment.id,
      });
      await store.updatePayment(payment.id, { checkoutId: checkout.checkout_id, checkoutUrl: checkout.checkout_url });
      return { paymentId: payment.id, checkoutUrl: checkout.checkout_url, checkoutId: checkout.checkout_id };
    } catch (err) {
      await store.updatePayment(payment.id, { status: 'error', error: String(err.message) });
      throw err;
    }
  }

  /** Effects of a successful payment, applied at most once per payment. */
  async function applySuccess(payment, { chargeId, amount, currency, source }) {
    if (amount != null && (Number(amount) !== Number(payment.amount) || (currency && currency !== payment.currency))) {
      log.error?.('payment amount mismatch', { paymentId: payment.id, amount, currency, expected: payment.amount });
      await store.updatePayment(payment.id, { status: 'mismatch', chargeId, mismatch: { amount, currency } });
      return 'mismatch';
    }
    // Conditional transition: only one caller wins, even with concurrent events.
    const won = await store.transitionPayment(payment.id, ['pending', 'failed', 'expired'], 'paid', { chargeId, paidAt: now(), paidVia: source });
    if (!won) {
      // Already paid: maybe record a charge id we did not have before.
      if (chargeId && !payment.chargeId) await store.updatePayment(payment.id, { chargeId });
      return 'already-paid';
    }
    const room = await store.getRoom(payment.roomId);

    if (payment.kind === 'creation') {
      const ok = await store.transitionRoom(room.id, ['pending_payment'], 'paid', { paidAt: now() });
      if (!ok) {
        // The room was already paid by another checkout: the buyer paid twice.
        await refund(payment.id, chargeId, 'Duplicate payment for the same puzzle');
        return 'refunded-duplicate';
      }
      return 'paid';
    }

    // Extension: +60 min, if the room is still running and under the cap.
    const fresh = await store.getRoom(room.id);
    const running = fresh.status === 'active' && fresh.expiresAt > now();
    const underCap = fresh.totalMinutes + 60 <= MAX_ROOM_MINUTES;
    if (!running || !underCap) {
      await refund(payment.id, chargeId, running ? 'Room is at the 6 hour limit' : 'Room ended before the extension was paid');
      return 'refunded-late-extension';
    }
    const timer = { expiresAt: fresh.expiresAt + 60 * 60 * 1000, totalMinutes: fresh.totalMinutes + 60 };
    await store.updateRoom(room.id, timer);
    await onExtended?.(room.id, timer);
    return 'extended';
  }

  async function refund(paymentId, chargeId, reason) {
    if (!chargeId) {
      // Without a charge id we cannot refund automatically. Flag for a human.
      await store.updatePayment(paymentId, { status: 'refund_needed', refundReason: reason });
      log.error?.('refund needed but no charge id', { paymentId, reason });
      return;
    }
    try {
      const r = await bachs.refund({ chargeId, reference: `refund-${paymentId}`, reason });
      await store.updatePayment(paymentId, { status: 'refunded', refundId: r?.refund_id, refundReason: reason });
    } catch (err) {
      if (err.status === 409) {
        // "A refund already exists for this charge": an earlier attempt went through.
        await store.updatePayment(paymentId, { status: 'refunded', refundReason: reason });
        return;
      }
      // Commonly INSUFFICIENT_BALANCE: a fresh payment has not settled yet, so
      // the refund cannot be funded. The sweep retries (retryRefunds).
      await store.updatePayment(paymentId, { status: 'refund_needed', refundReason: reason, refundChargeId: chargeId, error: String(err.message), refundAttemptAt: now() });
      log.warn?.('refund deferred', { paymentId, err: err.message });
    }
  }

  async function findPayment(data) {
    if (data?.checkout_id) {
      const p = await store.getPaymentByCheckout(data.checkout_id);
      if (p) return p;
    }
    const id = data?.metadata?.payment_id || data?.reference;
    return id ? store.getPayment(id) : null;
  }

  async function processEvent(event) {
    const data = event.data || {};
    const payment = await findPayment(data);
    if (!payment) {
      log.warn?.('webhook for unknown payment', { id: event.id, type: event.type });
      return 'unknown-payment';
    }

    if (SUCCESS_TYPES.has(event.type)) {
      if (event.type === 'checkout.completed' && data.payment_status !== 'paid') return 'not-paid';
      return applySuccess(payment, {
        chargeId: data.charge_id || null,
        amount: data.amount,
        currency: data.currency,
        source: event.type,
      });
    }
    if (event.type === 'checkout.expired') {
      await store.transitionPayment(payment.id, ['pending'], 'expired', {});
      return 'expired';
    }
    if (event.type === 'collection.failed') {
      // Not final: the checkout stays open for another attempt.
      await store.updatePayment(payment.id, { lastFailure: data.reason || 'failed' });
      return 'attempt-failed';
    }
    return 'ignored-type';
  }

  return {
    /** @param {{returnBase?: string}} [opts] where Bachs sends the buyer back to */
    async startCreation(room, { returnBase } = {}) {
      // Reuse an open checkout for this room instead of making a second one,
      // so tapping Pay twice (or two tabs) does not lead to paying twice.
      const existing = (await store.listPaymentsForRoom(room.id)).find(
        (p) => p.kind === 'creation' && p.status === 'pending' && p.checkoutUrl && now() - p.createdAt < 25 * 60_000,
      );
      if (existing) return { paymentId: existing.id, checkoutUrl: existing.checkoutUrl, checkoutId: existing.checkoutId, reused: true };
      return startCheckout(room, 'creation', creationPrice(room.tier), returnBase);
    },

    /** Sweep job: retry refunds that could not be funded yet. */
    async retryRefunds({ minGapMs = 10 * 60_000 } = {}) {
      const due = (await store.listPaymentsByStatus('refund_needed')).filter((p) => p.refundChargeId && now() - (p.refundAttemptAt || 0) >= minGapMs);
      for (const p of due) await refund(p.id, p.refundChargeId, p.refundReason);
      return due.length;
    },

    async startExtension(room, { returnBase } = {}) {
      if (room.status !== 'active' || room.expiresAt <= now()) throw Object.assign(new Error('room not running'), { code: 'ROOM_EXPIRED' });
      if (room.totalMinutes + 60 > MAX_ROOM_MINUTES) throw Object.assign(new Error('6 hour limit'), { code: 'ROOM_AT_LIMIT' });
      if (room.expiresAt - now() > 10 * 60 * 1000) throw Object.assign(new Error('too early'), { code: 'EXTENSION_TOO_EARLY' });
      return startCheckout(room, 'extension', EXTENSION_PRICE, returnBase);
    },

    /** Handle a verified webhook event. Returns a short outcome string for logs/tests. */
    async handleEvent(event) {
      if (!event?.id || !event?.type) return 'ignored-malformed';
      const fresh = await store.recordEvent(event.id, event.type, event);
      if (!fresh) return 'duplicate-event';
      try {
        return await processEvent(event);
      } catch (err) {
        // Un-record so Bachs's retry processes it again (in Postgres: one transaction).
        await store.forgetEvent(event.id);
        throw err;
      }
    },

    /**
     * Ask Bachs directly when a webhook is late. Called by the status
     * endpoint and the sweep for payments pending longer than `afterMs`.
     */
    async reconcile(paymentId, { afterMs = 60_000 } = {}) {
      const payment = await store.getPayment(paymentId);
      if (!payment || !payment.checkoutId) return 'no-checkout';
      if (!['pending', 'expired'].includes(payment.status)) return 'not-pending';
      if (now() - payment.createdAt < afterMs) return 'too-soon';
      const checkout = await bachs.getCheckout(payment.checkoutId);
      const paid = checkout?.payment_status === 'succeeded' || checkout?.payment_status === 'paid';
      if (!paid) return `still-${checkout?.status || 'unknown'}`;
      return applySuccess(payment, {
        // Confirmed in sandbox 2026-11-27: the charge id (ch_...) is charge.payment_id.
        chargeId: checkout.charge?.payment_id || checkout.charge?.charge_id || null,
        amount: checkout.amount,
        currency: checkout.currency,
        source: 'reconcile',
      });
    },
  };
}
