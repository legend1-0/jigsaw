# Project Jigsaw — architecture discovery notes

Multiplayer collaborative jigsaw puzzle web app. User uploads image, picks piece count (max 500), pays per puzzle (price by piece count), gets a room link + code, friends join without accounts, solve together in real time with text chat + voice (no video). Mobile-first, low-end Android, slow networks. Nigerian users first.

Stack preference: JavaScript only (no TypeScript), React, Vite, Node, Express, PostgreSQL, Prisma, Socket.IO (or better). Preferences, to be evaluated.

## Working rules (from the user)

- NO application code until the user explicitly approves the final architecture.
- Work in stages: 1 Discovery → 2 Options → 3 ADRs → 4 System design → 5 Data/API → 6 Implementation blueprint → 7 Review.
- Ask one question at a time. Challenge weak ideas. Separate facts from assumptions.
- Keep an ADR register (below). Never silently change an agreed decision.

## Current stage

Stage 1 done. Condensed stages 2-7 written in `ARCHITECTURE.md` (2026-11-27), waiting for the user to approve it. After approval: prototypes P1-P3, then milestones M1-M8, in a separate app repo the user is creating. Payments are Bachs (the user stressed this).

## Product decisions from the user (2026-11-27)

These are inputs, not ADRs yet. ADRs come in Stage 3.

- PD-1 Max 4 players per room.
- PD-2 Price: 50-199 pieces = NGN 100, 200-500 = NGN 150 (confirmed 2026-11-27). NGN 100 is also the Bachs minimum.
- PD-3 Room lifetime (confirmed 2026-11-27, options 1+2+3):
  - The clock starts when the first player other than the creator joins, not at payment.
  - Duration: 1 hour for 50-199 pieces, 2 hours for 200-500.
  - Paid extension: NGN 100 for +1 hour, offered when 10 minutes are left. Any player can pay.
  - Proposed defaults (not yet confirmed): hard cap of 6 hours total. An unjoined paid room stays valid for 24 hours. At expiry, show and allow download of the picture, even if unfinished.
  - No coming back after expiry.
- PD-4 Preview before payment: yes.
- PD-5 No accounts for create or join in V1. In-app "Snapchat-like" sharing is a nice-to-have, postponed to after V1 (confirmed 2026-11-27). V1 shares links via the native share sheet (WhatsApp). Anonymous device identity is designed so it can be upgraded to an account later.
- PD-6 Piece rotation: ~~yes~~ **REMOVED** (the user's decision, 2026-11-29). No rotation in the product: pieces are always upright, and tap does nothing. The engine keeps an unused internal rotation value, which is harmless.
- PD-7 Voice: open mic (with a mute button).
- PD-8 Max upload file size: yes. Recommended: resize on device before upload.
- PD-9 PWA.
- PD-11 Completed puzzle (confirmed 2026-11-27): V1 has (1) download the picture and (2) a "We finished!" share card image made on the phone (photo, time, player names, brand), sized for WhatsApp Status and Stories. A public link and a full time-lapse come after V1.
  - The user asked about a short replay of just the last 2 pieces. Proposed (not yet confirmed): V1 shows it as an in-app animation on the completion screen (cheap, built from moves the client already receives). Exporting it as a shareable video (MediaRecorder on low-end Android, MP4 vs WebM for WhatsApp) is prototype-gated. If the prototype fails, the share card stays image-only.
- PD-12 Content policy B (confirmed 2026-11-27): no nudity or sexual content, even in private rooms. Enforced by terms, a report button, automated CSAM hash matching (Cloudflare CSAM Scanning Tool, to verify), and short image retention. No AI nudity classifier in V1.
- PD-10 Payments: Bachs (bachs.io). The user also wants the Bachs Claude Code plugin (bachsdev/bachs-skills).

## V1 scope (end of Stage 1)

In V1:
- Upload with on-device resize.
- Pick a piece count from fixed tiers.
- Preview the cut pattern.
- Pay with Bachs (NGN 100 / 150), confirmed by webhook.
- Room with a link and code, max 4 players, no accounts.
- Real-time drag, snap, groups and 90-degree rotation, with reconnection.
- Text chat.
- Open-mic P2P voice with a TURN fallback.
- Timer (PD-3) with the NGN 100 extension.
- Completion screen with download, share card, and the in-app replay of the last 2 pieces.
- Report button, CSAM scan, auto-delete.
- PWA.

After V1:
- Accounts and in-app sharing.
- Public completed-puzzle links.
- Full time-lapse.
- Exporting the replay as a video (unless the prototype succeeds).
- International pricing (at least $1).

## Research findings

- Bachs (docs.bachs.io, read 2026-11-27): NGN minimum fixed price is NGN 100 (create-checkout-session `amount`), so NGN 100 is the floor. NGN fees: checkout bank transfer 1.5% (cap NGN 2,000), Nigerian cards 2%, virtual account 1% (cap 300). So about NGN 1.5-3 per puzzle. USD cards 5% + $0.40 (+1.5% non-US card, +$0.03 3DS), USD minimum $1. International pricing would have to be at least $1, and fees take about 45% at $1. Webhooks (`collection.succeeded`) are the source of truth. `X-Bachs-Signature-V2` signature. `Idempotency-Key` on writes. Refunds API exists. Checkout session expires after 60 minutes by default. NGN withdrawal costs NGN 50 flat.
- bachsdev/bachs-skills plugin reviewed: one Markdown skill, no hooks, no MCP servers, nothing auto-runs. Safe to install. Useful in implementation (Stage 6), not discovery.
- Cloudflare Realtime TURN: $0.05/GB egress, first 1,000 GB/month free (shared with SFU).
- Economics: revenue per room is NGN 100-150. A 4-person, 1-hour room uses 240 participant-minutes, so per-minute voice SDKs (Agora/LiveKit-style, about $0.0004-0.001/min, from memory, not verified) would cost more than the price. P2P mesh with a TURN fallback is effectively forced. A fully relayed room-hour costs about 0.2 GB, about $0.01.
- User data: 4-person mesh voice is about 40-90 MB per user per hour (Opus about 24-32 kbps on the wire x 3 peers each way). Low bitrate plus DTX (silence suppression) can roughly halve that.

## Challenges raised

- 1-hour expiry vs 500 pieces: resolved by PD-3. Still measure real solve times in a prototype to tune the durations.
- 500 pieces on a 6" phone is a UX problem (zoom/pan, piece tray, edge sorting).
- Voice + drag + render compete for CPU/bandwidth on low-end phones.
- Carrier-grade NAT on Nigerian mobile networks means many peers need TURN. (Assumption.)
- Room codes are guessable. The link token is the real credential. Rate-limit code joins.
- Enforce a minimum image resolution per piece count.
- Mobile backgrounding kills audio/sockets, so reconnection is a core flow.
- Users pay per MB of data.
- Uploads of personal images bring NDPA 2023 and abuse-content duties.

## Open questions (one at a time)

- Q-A In-app sharing: ANSWERED, postponed (see PD-5).
- Q-B Room lifetime: ANSWERED (see PD-3).
- Q-C Save/share: ANSWERED (see PD-11).
- Q-D Content policy: ANSWERED (see PD-12).

## ADR register

See `ARCHITECTURE.md` section 1 (ADR-001 to ADR-012, all Proposed until the user approves).

## P1 render prototype: headless results (2026-11-27)

Emulated Pixel 5 in headless Chromium. CPU throttling stands in for a cheap phone. Headless Chromium rasterises the canvas on the CPU, so these numbers are pessimistic. **Real-phone results are still needed.**

| CPU throttle | Sprites ready | Drag benchmark | Zoom benchmark | Our draw JS |
|---|---|---|---|---|
| 1× | 0.39 s (worker) | 60 fps | 60 fps | 1.1 ms |
| 4× | 0.87 s | 54 fps | 55 fps | 3.8 ms |
| 6× | 1.36 s | 26 fps | 36 fps | 7.2 ms |

- 494 pieces (26×19) from a 2048×1536 image. Sprites take about 31.5 MB (full size plus small copies). JS heap is about 10 MB.
- The worst case, all 494 pieces on screen, is dominated by the browser rasterising the canvas, not by our code. Adding small sprites for zoomed-out views (`SMALL_SCALE` 0.35) improved 4× throttle from 31 to 54 fps and 6× from 19 to 26 fps.
- A blank canvas loop runs at 58 fps under 6× throttle, so the remaining cost is real drawing work. On phones with GPU raster it should be much lower. Test this on a real phone.
- **UX finding (expected):** with all 500 pieces fitted on a portrait phone, each piece is tiny (about 20 px). M1 needs a better layout: scatter matched to the screen shape, plus a piece tray or edge filter, and to start zoomed in.
- Bugs found and fixed: concurrent builds racing each other, snap on a group that was already merged, per-piece allocations in the draw loop.
- Total client JS for P1 is 7 KB gzipped.

## P3 Bachs sandbox: results (2026-11-27)

- Auth with a 4-scope key (payments read/write, refunds read/write) works.
- NGN 100 and NGN 150 checkouts are created with `pricing`, limited to `NGN_CARD` and `NGN_BANK_TRANSFER`. The hosted page collects the buyer's name and email, so we need no accounts.
- **Bachs rejects `localhost` as `success_url`**, so dev and staging need a public URL.
- The user paid NGN 100 on the phone. Our server marked the room paid **from the Bachs API lookup (reconciliation), not the redirect**. Fee was NGN 2.00 (2% card), as documented.
- **The charge id is `charge.payment_id`** (value `ch_...`) on `GET /v1/checkout-sessions/{id}`. The code now uses it.
- **Refunds can't be funded from unsettled money:** an immediate refund of a fresh payment returned `400 INSUFFICIENT_BALANCE`, so the request format was accepted. Design changes made:
  - Failed refunds are marked `refund_needed` and retried by the sweep every 10 minutes. A 409 ("refund already exists") counts as done.
  - The duplicate-payment risk is cut at the source: a room with an open checkout reuses that link instead of creating a new one.
- **Still to verify:**
  - A refund that succeeds, once the sandbox balance settles. The settlement time is unknown, so check the dashboard or `GET /v1/balances` later.
  - Webhooks delivered to a real endpoint. That needs a public URL or `bachs listen`, and will be done with the deployed backend in M4.

## P1 on a real phone (user, 2026-11-27)

The user's own Android phone: 4 GB RAM, 8 cores, DPR 2. A photo of 1004×576.

- 54 pieces: sprites in 315 ms (worker), live 51 fps, draw 1.0 ms.
- 493 pieces: sprites in 1250 ms (worker), live 51 fps, p95 33.6 ms, draw 1.1 ms, about 6 MB of sprites.
- **Performance is fine. Canvas 2D holds (ADR-001), and PixiJS isn't needed.** The benchmark button wasn't run. Still worth testing a 2 GB phone.
- **The real problem was UX: the pieces were far too small** (about 14 px even at 54 pieces, about 6 px at 493). Fixes:
  - **Compact layout:** loose pieces sit close around the board instead of a random spread over 2.2× the board. The first version used tidy rings. The user wanted a natural scatter instead, so now it is random placement with a minimum gap (no piece hides another) inside an uneven, organic band around the board.
  - **Opening view:** pieces are about 56 CSS px (fingertip size), opening on the board's top-left corner. "Fit" toggles between seeing everything and grab size. Zoom limits are 0.85× fit to 180 px per piece.
  - **Forgiving taps:** a touch within 18 px of a piece grabs the nearest one.
  - **Sharper sprites:** they're rendered up to 4× (about 200 device px per cell), within a 48 MB budget (32 MB on 2 GB phones).
  - **Resolution limit:** a piece must cover at least 48 source px. A 1004×576 photo offers at most 200 pieces. This will also be enforced on the create screen.
- **Next UX step (proposed, M1):** a piece tray. Loose pieces sit in a scrollable strip at the bottom, always at grab size, while the board zooms on its own.

## P2 voice: first real test (user, 2026-11-29)

- Two phones on **different networks** connected phone to phone using **STUN only (no TURN)**. Audio worked both ways. P2P works for at least this pair of networks, so TURN is a fallback rather than a must-have for launch. Still measure across MTN, Airtel and Glo with more people.
- **Echo** was heard with both phones in the same place. Expected: each phone's echo canceller removes its own speaker, not a second phone's speaker nearby. Fix: earphones, or separate rooms (normal use: friends in different places). The UI now shows an earphones tip on joining voice. Re-test with the phones apart to rule out a real echo bug.
