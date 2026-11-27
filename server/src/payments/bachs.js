// Bachs payments (ADR-007, PD-10). All Bachs-specific code lives in this file
// behind four functions, so a provider swap would be a one-file change.
// Docs: https://docs.bachs.io (checkout sessions, webhooks, idempotency, refunds)

import crypto from 'node:crypto';

export const BACHS_SANDBOX_URL = 'https://sandbox-api.bachs.io';
export const BACHS_LIVE_URL = 'https://api.bachs.io';

export class BachsApiError extends Error {
  constructor(status, body) {
    super(`Bachs API ${status}: ${body?.error_code || ''} ${body?.detail || ''}`.trim());
    this.status = status;
    this.code = body?.error_code || null;
    this.body = body;
  }
}

export class BachsWebhookError extends Error {}

/**
 * @param {{apiKey: string, baseUrl?: string, fetch?: typeof fetch, timeoutMs?: number}} opts
 */
export function createBachsClient({ apiKey, baseUrl = BACHS_SANDBOX_URL, fetch: fetchImpl = globalThis.fetch, timeoutMs = 15000 }) {
  if (!apiKey) throw new Error('Bachs API key missing');

  async function call(method, path, { body, idempotencyKey } = {}) {
    const headers = { Authorization: `Bearer ${apiKey}`, Accept: 'application/json' };
    if (body) headers['Content-Type'] = 'application/json';
    if (idempotencyKey) headers['Idempotency-Key'] = idempotencyKey;
    const res = await fetchImpl(baseUrl + path, {
      method,
      headers,
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(timeoutMs),
    });
    const text = await res.text();
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = { detail: text.slice(0, 200) };
    }
    if (!res.ok) throw new BachsApiError(res.status, json);
    return json;
  }

  return {
    /**
     * Hosted checkout for a raw amount. Bachs collects the buyer's email and
     * name on its own page, so we need no accounts.
     * @param {{amount: string, currency?: string, reference: string, metadata?: object,
     *   successUrl?: string, cancelUrl?: string, expiresInMinutes?: number, idempotencyKey: string,
     *   paymentMethodTypes?: string[]}} p
     */
    createCheckout(p) {
      return call('POST', '/v1/checkout-sessions', {
        idempotencyKey: p.idempotencyKey,
        body: {
          pricing: { currency: p.currency || 'NGN', amount: p.amount },
          reference: p.reference,
          metadata: p.metadata,
          success_url: p.successUrl,
          cancel_url: p.cancelUrl,
          expires_in_minutes: p.expiresInMinutes ?? 30,
          // Naira card and bank transfer only. No crypto, so no underpayments.
          payment_method_types: p.paymentMethodTypes ?? ['NGN_CARD', 'NGN_BANK_TRANSFER'],
        },
      });
    },

    /** Used to reconcile when a webhook is late. */
    getCheckout(checkoutId) {
      return call('GET', `/v1/checkout-sessions/${encodeURIComponent(checkoutId)}`);
    },

    /** Full refund (e.g. a room paid twice). reference must be unique per account. */
    refund({ chargeId, reference, reason, simulatedOutcome }) {
      return call('POST', '/v1/refunds', {
        idempotencyKey: reference,
        body: { charge_id: chargeId, reference, reason, idempotency_key: reference, simulated_outcome: simulatedOutcome },
      });
    },
  };
}

function header(headers, name) {
  if (typeof headers.get === 'function') return headers.get(name);
  const lower = name.toLowerCase();
  for (const k of Object.keys(headers)) if (k.toLowerCase() === lower) return headers[k];
  return undefined;
}

function safeEqualHex(a, b) {
  const ba = Buffer.from(a, 'utf8');
  const bb = Buffer.from(b, 'utf8');
  return ba.length === bb.length && crypto.timingSafeEqual(ba, bb);
}

/**
 * Verify a webhook delivery and return the parsed event.
 * Signature: HMAC-SHA256 hex of "{timestamp}.{raw_body}". The V2 header is
 * "t={ts},v1={sig}[,v1={sig}...]" and carries one v1 per valid secret during a
 * rotation, so any match is accepted.
 *
 * @param {Buffer|string} rawBody exactly the bytes received, before JSON parsing
 * @param {object} headers
 * @param {string|string[]} secrets one or more signing secrets
 */
export function verifyWebhook(rawBody, headers, secrets, { toleranceSec = 300, now = Date.now() } = {}) {
  const list = (Array.isArray(secrets) ? secrets : [secrets]).filter(Boolean);
  if (!list.length) throw new BachsWebhookError('no signing secret configured');
  const raw = Buffer.isBuffer(rawBody) ? rawBody : Buffer.from(rawBody, 'utf8');

  let timestamp;
  let candidates = [];
  const v2 = header(headers, 'X-Bachs-Signature-V2');
  if (v2) {
    for (const part of String(v2).split(',')) {
      const i = part.indexOf('=');
      if (i < 0) continue;
      const k = part.slice(0, i).trim();
      const v = part.slice(i + 1).trim();
      if (k === 't') timestamp = Number(v);
      else if (k === 'v1') candidates.push(v);
    }
  } else {
    timestamp = Number(header(headers, 'X-Bachs-Timestamp'));
    const v1 = header(headers, 'X-Bachs-Signature');
    if (v1) candidates = [String(v1)];
  }
  if (!Number.isFinite(timestamp) || !candidates.length) throw new BachsWebhookError('missing signature headers');
  if (Math.abs(now / 1000 - timestamp) > toleranceSec) throw new BachsWebhookError('timestamp outside tolerance');

  const signed = Buffer.concat([Buffer.from(`${timestamp}.`, 'utf8'), raw]);
  const ok = list.some((secret) => {
    const expected = crypto.createHmac('sha256', secret).update(signed).digest('hex');
    return candidates.some((c) => safeEqualHex(expected, c));
  });
  if (!ok) throw new BachsWebhookError('signature mismatch');

  try {
    return JSON.parse(raw.toString('utf8'));
  } catch {
    throw new BachsWebhookError('body is not JSON');
  }
}

/** For tests and local tools: produce headers exactly like Bachs does. */
export function signWebhook(rawBody, secret, timestamp = Math.floor(Date.now() / 1000)) {
  const raw = Buffer.isBuffer(rawBody) ? rawBody : Buffer.from(rawBody, 'utf8');
  const sig = crypto.createHmac('sha256', secret).update(Buffer.concat([Buffer.from(`${timestamp}.`), raw])).digest('hex');
  return {
    'X-Bachs-Timestamp': String(timestamp),
    'X-Bachs-Signature': sig,
    'X-Bachs-Signature-V2': `t=${timestamp},v1=${sig}`,
  };
}
