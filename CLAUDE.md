# jigsaw

Collaborative multiplayer jigsaw PWA. Read `docs/ARCHITECTURE.md` (the approved architecture with ADR-001 to ADR-012) and `docs/DISCOVERY.md` (product decisions PD-1 to PD-12) before changing anything significant.

## Rules

- JavaScript only. No TypeScript. Use JSDoc for important shapes.
- Don't add dependencies without a clear reason. Keep the client small (initial JS under 120 KB gzipped).
- Don't change an agreed ADR silently. If new evidence questions one, explain why and ask the user first.
- Payments are Bachs (docs.bachs.io). Never mark anything paid from a client redirect. Only a verified webhook counts.
- The engine's pure modules (`generate.js`, `state.js`, `shapes.js`, `rng.js`) must not touch the DOM, because the server reuses them.
- The puzzle engine stays outside React's render cycle.
- Working UI theme is LIGHT (the user's preference, 2026-11-27). It is not the final design philosophy, just what we build with for now.

## Status / session log

- 2026-11-27: Architecture approved. Frontend host: Vercel (or Pxxl), backend: VPS. Started P1 (render prototype): engine in `packages/engine`, test page in `prototypes/p1-render`. Headless results are in `docs/DISCOVERY.md` (P1 section). Waiting on real low-end Android results from the user. Next: P2 (voice) and P3 (Bachs sandbox).
- 2026-11-27: P3 (Bachs): payments module in `server/src/payments/` (client, webhook verify, service, memory store, Express route) with 17 tests. Sandbox key saved as a proxy-injected network secret for sandbox-api.bachs.io. Run Node with `NODE_USE_ENV_PROXY=1` and `BACHS_API_KEY=sk_sandbox_proxy-injected`. Live sandbox: auth OK, NGN 100/150 checkouts created, status lookup OK. Bachs rejects localhost success_url, so use a public URL. Key scopes: payments read/write, refunds read/write only. Waiting for the user to pay a sandbox checkout (any card number except Bachs's decline test cards succeeds), then confirm the charge id field from the lookup and test a refund with simulated_outcome.
- 2026-11-27: P3 DONE (mostly): the user paid a sandbox checkout and the room was marked paid via reconcile. Charge id = `charge.payment_id`. A refund of fresh money fails with INSUFFICIENT_BALANCE, so the code now retries refunds in the sweep and reuses open checkouts. 19 tests. Open items: a successful refund once the balance settles (charge ch_c341e6ad557e433a987a47e9d0e78741), and real webhook delivery (M4). Details in docs/DISCOVERY.md (P3 section). Next: P2 voice, or M1 engine, plus the user's real-phone P1 results.
- 2026-11-27: Real-phone P1 (4 GB Android): 51 fps, so performance is fine. The user said the pieces were too small. Fixed with a compact ring layout, a 56 px opening view on the board corner, a Fit toggle, forgiving taps, sharper sprites within a memory budget, and tier limits by photo resolution (min 48 px per cell). Proposed next: a piece tray (M1). Waiting on the user's feedback on the new build.
- 2026-11-27: The user approved the 56 px size. They didn't want tidy rings, so the scatter is now random with a minimum gap, in an uneven band around the board (`scatterPoints` in state.js, tested). Next: the user picks between a piece tray and starting real multiplayer (M2/M3).
- 2026-11-27: Multiplayer started (M3). Server: `server/src/realtime/room.js` (authoritative room: locks, drop/rotate, snap, seq, max 4, lock timeout) and `socket.js` (Socket.IO, validation, rate limits; drop is never limited), entry `server/src/app.js` with a dev-only free room endpoint. Engine: snapshot/merge helpers plus `sync.js`. Client: `prototypes/p4-multiplayer` (lobby, invite link, player chips, held-piece outlines in the holder's colour, reconnect). 25 server tests, including a 3-player random-play convergence test, plus a 2-browser e2e. Light theme applied. `render.yaml` added for free phone testing on Render. Waiting on the user to deploy and test on 2 phones.
- 2026-11-28: Render asked for a card and the user refused. P4 client now uses the default Socket.IO transports (polling, then upgrade), so it works on hosts or carriers without WebSockets. Hosting options offered: Railway trial (no card), Pxxl (unverified for Node and WebSockets), or the user's laptop plus a Cloudflare quick tunnel (no account).
- 2026-11-29: The user tested on laptop + phone over a Cloudflare quick tunnel (`--protocol http2`; QUIC dropped on Airtel). Multiplayer works. Feedback: remote moves were a bit choppy. Fixed with `Smoother` (engine/smoothing.js, exponential glide, tau 60 ms) via the renderer's beforeDraw hook, and moves raised to 15 Hz. In the e2e test the watched piece now moves every frame (about 20% of frames before).
