# Project Jigsaw — Architecture (condensed stages 2–7)

Status: **APPROVED by the user 2026-11-27** (with the frontend host changed to Vercel or Pxxl, see ADR-010). Written 2026-11-27. Product decisions (PD-x) are in `README.md`.

Legend: **[fact]** verified or established; **[assume]** an assumption to verify in the milestone named.

---

## 0. One-paragraph summary

A React PWA draws the puzzle on a single **Canvas 2D** with a small custom renderer (no game engine). The puzzle shape comes from a **seed**: every phone computes the same pieces itself, so the server never stores or renders pieces. One **Node/Express + Socket.IO** process holds each live room's state **in memory**, decides every grab, drop and snap, and saves a small snapshot to **PostgreSQL** every few seconds. Voice is **peer-to-peer WebRTC** between the up to 4 phones, with **Cloudflare TURN** relaying when phones can't connect directly. Images are shrunk on the phone, uploaded straight to **Cloudflare R2**, checked by the server, served through Cloudflare's CDN, and deleted soon after the room ends. **Bachs** handles payment: we only mark a room as paid when a signed Bachs webhook says so. V1 runs on **one server**, with no Redis, no queue and no microservices.

```mermaid
flowchart LR
  subgraph Phone["Player phone (PWA)"]
    UI[React UI shell] --- ENG[Puzzle engine<br/>Canvas 2D + worker]
    UI --- VOICE[WebRTC voice]
  end
  Phone -- HTTPS REST --> API
  Phone -- Socket.IO --> RT
  subgraph Server["One Node process (VPS)"]
    API[Express API] --- RT[Realtime rooms<br/>in-memory state]
  end
  API --- PG[(PostgreSQL)]
  RT -- snapshots --> PG
  Phone -- presigned PUT --> R2[(Cloudflare R2)]
  CDN[Cloudflare CDN] --> Phone
  R2 --> CDN
  VOICE <-- P2P / relay --> TURN[Cloudflare TURN]
  API -- checkout --> BACHS[Bachs]
  BACHS -- signed webhook --> API
  Pages[Vercel / Pxxl<br/>static PWA] --> Phone
```

---

## 1. Architecture Decision Register

| ADR | Decision | Status |
|---|---|---|
| 001 | Rendering: custom Canvas 2D renderer with pre-rendered piece sprites. PixiJS/WebGL only as a fallback. | Accepted |
| 002 | Puzzle generation: deterministic from a seed, computed on the phone. The server stores only the config. | Accepted |
| 003 | Realtime: Socket.IO, server-authoritative, group locks, throttled moves | Accepted |
| 004 | Room state lives in process memory, with snapshots to Postgres. No Redis in V1. | Accepted |
| 005 | Voice: P2P WebRTC mesh (max 4) with Cloudflare TURN fallback | Accepted |
| 006 | Images: resize on device, R2 direct upload, server validation with sharp, short retention | Accepted |
| 007 | Payments: Bachs hosted/overlay checkout, webhook as source of truth, idempotent | Accepted |
| 008 | Identity: anonymous device token + room join secret + room session token | Accepted |
| 009 | Frontend: React for the UI shell only. The engine runs outside React's render cycle. | Accepted |
| 010 | Hosting: Vercel (or Pxxl) for the static PWA + one European VPS (Node + Postgres) + R2 | Accepted (amended) |
| 011 | Background work: in-process timers and a sweep, no job queue | Accepted |
| 012 | Stack: keep JS/React/Vite/Node/Express/Postgres/Prisma/Socket.IO | Accepted |

---

## 2. ADRs

### ADR-001 Rendering

**Context.** Up to 500 irregular pieces, phone first, low-end Android, plus drag, zoom/pan and 90° rotation.

**Options.**

- **DOM:** one element per piece, masked with `clip-path`/`mask`, moved with CSS transforms. Hit-testing comes free. But 500 masked, composited layers use a lot of GPU memory on low-end Android, and masks are slow to rasterise when zooming. Not suitable at 500.
- **SVG:** `<clipPath>` plus image per piece. Easy to write. But every move re-rasterises clipped images, and it's known to be slow on mobile with hundreds of clipped images. Not suitable.
- **Canvas 2D:** pre-render each piece once into its own bitmap (shape, bevel and shadow baked in). Each frame is then just `drawImage` calls for the visible pieces. Chrome's Canvas 2D is GPU-accelerated. 500 `drawImage` calls per frame is cheap, and we only redraw when something changes. We write hit-testing ourselves (simple). About 1–2k lines of our own code.
- **WebGL (raw or PixiJS):** the fastest ceiling, using a texture atlas with batched quads. But it adds a few hundred KB of library, has to handle WebGL context loss, and low-end GPUs have texture-size limits (often 4096). Overkill for 500 static sprites.
- **Hybrid:** Canvas for pieces, DOM for UI overlays (chat, buttons, timer). This is what we do regardless.

**Decision.** Custom Canvas 2D renderer with DOM overlays (hybrid). PixiJS is the fallback **only if** prototype P1 misses its targets.

**How it works.**

- **Sprites:** each piece becomes an `ImageBitmap` sprite. Its padding includes the tab overhang (about 25% per side).
- **Pixel density:** render resolution is capped at device pixel ratio 2, or 1.5 when `navigator.deviceMemory <= 2`. The canvas backing store follows the same cap.
- **Memory** [assume, measure in P1]:
  - The source is at most 2048 px on the long edge, which is about 12.6 MB decoded.
  - The sprites total about 2.25× the image area, about 28 MB, or about 16 MB at 1536 px on low-memory phones.
  - The source bitmap is freed after sprites are cut.
- **Frame loop:** `requestAnimationFrame` runs only while something is dirty (a drag, a remote move, a zoom). When idle, it uses zero CPU.
- **Culling:** pieces outside the viewport are skipped when drawing.
- **Hit-testing:** first a uniform spatial grid (cell = piece size) gives candidates. Then a precise test checks the piece's `Path2D` with `isPointInPath`. Topmost z wins.
- **Dragging:** the dragged group is drawn last (on top). Zoom and pan are a single transform applied to the whole canvas.
- **Input:** Pointer Events, with `touch-action: none` on the canvas.
  - One finger: drag a piece, or pan on empty space.
  - Two fingers: pinch zoom.
  - Tap without moving: rotate 90° clockwise around the tapped point.
- **Sprite cutting:** done in a Web Worker with `OffscreenCanvas` where available, falling back to the main thread in chunks, so the UI never freezes [assume: OffscreenCanvas 2D is in Chrome Android and Safari 16.4+, verify in P1].

**Trade-offs.** We own the rendering code, but there's no engine to learn and no extra bundle. Canvas 2D has a lower performance ceiling than WebGL, which is why P1 checks it.

### ADR-002 Puzzle generation

**Decision.** A puzzle is `{seed, rows, cols, imageW, imageH}`.

- **Grid choice:** we pick rows and cols to fit the aspect ratio and the tier's target count, with **near-square cells** (needed for 90° rotation). The UI shows "about 500 pieces".
- **Edge shapes:** come from the seed (tab direction, plus Bézier jitter for each inner edge).
- **Same code everywhere:** one shared JS module generates the shapes. The phone uses it for the preview (free, before paying) and for cutting sprites. The server needs **only grid adjacency and cell size** to check snaps. It never draws curves.

**Consequences.**

- No piece table in the database.
- "Generation interrupted after payment" can't happen: a paid room is playable the moment the webhook arrives.
- The preview is free.

### ADR-003 Realtime synchronisation

**Options.** Raw `ws`, Socket.IO, managed services (Ably/Pusher, which charge per message and connection, so no), WebRTC data channels (P2P has no authority, so no).

**Decision: Socket.IO v4, with the server as the authority.**

Why Socket.IO:

- It reconnects with backoff automatically.
- It has rooms and acknowledgements built in.
- It falls back to long-polling when a carrier or proxy breaks WebSockets, which matters on Nigerian networks [assume].
- "Volatile" emits drop stale move messages instead of queueing them.
- It costs about 15 KB gzipped on the client.

Raw `ws` is smaller, but we'd rebuild all of that ourselves.

**Rules.**

1. **The thing you move is a group.** A lone piece is a group of one.
2. **Grab = lock.** The client asks to `grab`. The server grants the first request and rejects later ones. The grabber's phone moves immediately (optimistic). If the request is denied, the group animates back. A lock is freed on drop, on disconnect, or after 8 s without a move.
3. **Moves are throttled and lossy.** While dragging, the client sends `move` at most 12 times per second, as volatile emits. Others smooth between the updates they receive. Nothing is sent when idle. **We never send every pointer event.**
4. **Drop is authoritative.** The server checks that the sender holds the lock, then applies the position. It then checks snaps against **unlocked** neighbour groups:
   - the neighbour must be a grid neighbour,
   - with the same rotation,
   - and within 15% of a cell of the correct offset.

   On a snap it merges the groups (union, keeping the lowest group id) and broadcasts the result with a sequence number.
5. **Rotation** is a server-checked event on an unlocked group, or on a group the sender holds.
6. **Every state change has a room `seq`.** Clients apply events in order. A gap in `seq` makes them ask for a snapshot.
7. **Late join or reconnect always gets a full snapshot.** It's small: about 500 × [groupId, x, y, rot] plus the piece→group array, roughly 5–8 KB. That's simpler and safer than replaying events.
8. **Completed** means the room has one group. The server announces it once.

**Traffic.** A move is about 30 bytes, sent 12 times a second, only while dragging. Even with 4 people dragging at once, that's under 2 KB/s per phone. Voice uses far more.

```mermaid
sequenceDiagram
  participant A as Player A
  participant S as Server (room in memory)
  participant B as Player B
  A->>S: grab {g:17}
  S-->>A: grabbed {g:17, by:A}
  S-->>B: grabbed {g:17, by:A}
  loop while dragging (≤12 Hz, volatile)
    A->>S: move {g:17,x,y}
    S-->>B: moved {g:17,x,y}
  end
  A->>S: drop {g:17,x,y}
  S->>S: validate lock, snap check, merge
  S-->>A: merged {seq:204, into:3, from:[17], x,y,r}
  S-->>B: merged {seq:204, into:3, from:[17], x,y,r}
```

### ADR-004 Where state lives

| Data | Where | Why |
|---|---|---|
| Live room state (groups, locks, players, chat) | Node process memory | Changes many times per second and lives only a few hours |
| Room snapshot | Postgres `rooms.snapshot` (JSONB), every 5 s if changed + on merge bursts + on shutdown | Rooms survive a server restart. About 1 write/room/5 s. |
| Rooms, payments, webhook events, players, reports | Postgres | Money and legal records need durability and constraints |
| Chat messages | Memory only (last 100) | Ephemeral and private. Nothing to store or leak. |
| Images | R2 | Cheap, no egress fees [fact: R2 charges no egress] |
| Piece geometry | Nowhere (derived from seed) | |
| Voice | Nothing stored (only aggregate metrics in logs) | |

**No Redis in V1.** One process, and each room lives entirely in that one process. Redis becomes useful only with more than one server process. Even then, routing each room to a single process works without the Socket.IO Redis adapter (see §5).

### ADR-005 Voice

**Options.**

- **Managed SDKs** (Agora, LiveKit Cloud, Daily): charge per participant-minute. 240 participant-minutes per room-hour already costs about as much as or more than the ₦100 price [assume rates, but the conclusion holds even at half price]. Rejected.
- **Self-hosted SFU** (mediasoup, LiveKit OSS): a media server forwards everyone's audio. It means running and scaling a media server. It only pays off above about 5 people. Rejected for V1.
- **P2P mesh:** each phone connects directly to every other phone. At 4 people that's 6 connections per room, and each phone sends 3 audio streams. No media server. **Chosen.**

**Decision.**

- **Signalling:** WebRTC offers, answers and ICE candidates go over the existing Socket.IO connection.
- **STUN and TURN:** Cloudflare STUN, plus Cloudflare TURN with **short-lived credentials** that the server mints on each voice join [fact: $0.05/GB, 1,000 GB/month free].
- **Audio settings:**
  - Opus, mono, about 20 kbps maximum average bitrate.
  - DTX on, so almost nothing is sent during silence.
  - `echoCancellation`, `noiseSuppression` and `autoGainControl` on.
- **Join voice button:** browsers require a tap to allow microphone use and audio playback. After that tap, the mic is open (PD-7), with a mute toggle.
- **Recovery:** ICE restart on network change, and a full renegotiation after a socket reconnect.
- **Data saver:** a toggle that stays out of voice.
- **Expected numbers** [assume, measure in P2]:
  - 30–50% of calls on Nigerian mobile networks need TURN.
  - About 20–45 MB per user per hour.
  - A fully relayed room-hour costs about $0.01.

**Consequences.** Raising the room limit above 4 later means revisiting this ADR (an SFU).

### ADR-006 Images and storage

1. **On the phone:**
   - Decode with `createImageBitmap` (honours EXIF orientation).
   - Shrink to at most 2048 px on the long edge and re-encode as WebP (JPEG if WebP isn't supported), quality about 0.82. That gives about 300–600 KB.
   - Re-encoding **strips EXIF, including GPS location**, which protects privacy.
   - Reject images below the minimum resolution for the chosen tier (e.g. about 40 px per cell edge).
2. `POST /uploads` → the server returns a **presigned R2 PUT** URL. It's random-keyed and has Content-Type and Content-Length (max 3 MB) signed into it [assume: R2 honours signed content-length, verify in M2]. The bytes never go through our server.
3. **Server validation:** after upload, and before checkout, the server fetches the object and checks it with **sharp**:
   - It must be a real image, in an allowed format, within dimension limits.
   - The server re-encodes a canonical copy and deletes the original. This also defeats polyglot and malicious files.
   - sharp runs off the event loop (libuv thread pool).
4. **Delivery:** a custom domain on the R2 bucket, behind the Cloudflare CDN, with unguessable 128-bit keys. That's also what lets the **Cloudflare CSAM Scanning Tool** work, since it scans content served through a Cloudflare zone [assume: free and available to our plan, verify in M7].
5. **Retention:**
   - Unpaid uploads are deleted after 24 hours.
   - Paid images are deleted 24 hours after the room expires (by the server sweep).
   - An **R2 lifecycle rule** deletes everything older than 8 days, as a safety net.

### ADR-007 Payments (Bachs, PD-10)

[fact, from docs.bachs.io]:

- The NGN minimum is ₦100. Bank transfer costs 1.5%, Nigerian cards 2%.
- Webhooks (`collection.succeeded`) are the source of truth.
- Webhooks are signed with the `X-Bachs-Signature-V2` header.
- Every write takes an `Idempotency-Key` header.
- There's a refunds API (not in the SDK, so we call REST).
- Checkout sessions expire after 60 minutes by default.

**Flow.**

```mermaid
sequenceDiagram
  participant C as Creator phone
  participant S as Our server
  participant B as Bachs
  C->>S: POST /rooms {tier, seed, uploadId}
  S->>S: validate image, price from server table
  S->>B: create checkout (Idempotency-Key = payment.id, metadata room_id)
  B-->>S: checkout {id, url}
  S-->>C: {roomId, checkoutUrl}
  C->>B: pays (overlay checkout / redirect)
  B->>S: webhook collection.succeeded (signed)
  S->>S: verify signature on raw body, dedupe event id,<br/>tx: payment→paid, room→paid
  C->>S: GET /rooms/:id (poll every 2s)
  S-->>C: status=paid → share link + code
```

**Rules.**

- **Price:** always comes from the server table (₦100 for 50–199 pieces, ₦150 for 200–500, extension ₦100). Never from the client.
- **One payment row per checkout,** with unique `bachs_checkout_id`.
- **Webhook events are stored** in `webhook_events` (unique event id) before processing, so retries are harmless.
- **State changes are conditional updates:** `UPDATE ... WHERE status='pending'`. That makes duplicate events and race conditions no-ops.
- **The redirect/return page proves nothing.** It just polls our status endpoint. If a webhook is late (more than 60 s), the status endpoint asks the Bachs API for the checkout status directly, as reconciliation.
- **Duplicate payment** (paid twice for one room) → automatic refund through the refunds API, and the event is logged.
- **Extension payment that lands after the room expired, or past the 6-hour cap** → automatic refund.
- **Checkout `expires_in_minutes` = 30.**
- **Payment code lives in one module** (`payments/bachs.js`) behind a small interface (`createCheckout`, `verifyWebhook`, `getCheckout`, `refund`). If we ever need to switch providers, it's a one-file change.

### ADR-008 Identity and room access

- **Device token:** issued on first visit (random 128-bit) and kept in localStorage. The database stores only a hash. It identifies "this phone" for creator rights, rejoining and rate limiting. It can later be linked to an account (PD-5).
- **Invite link:** `https://<domain>/r/<roomId>#<joinSecret>` (128-bit secret).
  - The secret sits after the `#`, so it never reaches server logs or referrers.
  - The phone sends it in the Socket.IO handshake.
- **Room code:** 6 characters from a 30-character set without lookalikes (no 0/O/1/I/L). That's 30⁶ ≈ 729 million codes.
  - At around 1,000 active rooms, one guess succeeds with probability about 1 in 700,000.
  - Code lookups are rate-limited to 10/min and 50/day per IP+device, so guessing is impractical.
  - Codes stop working when a room expires.
- **Room session token:** after a successful join, the server issues an HMAC-signed token for (room, device, expiry). Reconnecting uses this token, not the secret.
- **Room size:** the 4-player limit is enforced on the server. The creator can remove a player, which revokes their device's room session token.

### ADR-009 Frontend

- **React and the engine:** React is for screens, chat, buttons, timer and player list only. The puzzle engine is a plain JS module that owns the canvas and the Socket.IO room channel. React reads coarse state (players, timer, completed) through `useSyncExternalStore`. **A piece moving never triggers a React render.**
- **Libraries** (small budget):
  - `wouter` (about 2 KB) for routing
  - `socket.io-client`
  - `vite-plugin-pwa` (Workbox, app-shell cache and install prompt)
  - `bachs.js` overlay
  - No UI kit, no state library.
- **Size budget:** initial JS under 120 KB gzipped. The puzzle route is loaded separately (code-split).
- **PWA:** installable, and the app shell is cached. No offline play, since multiplayer needs a connection.
- **Mobile details:** the emil `mobile-native` skill applies (100dvh, safe areas, no tap highlight, no pull-to-refresh on the board).

### ADR-010 Hosting

| Part | Choice | Cost (start) |
|---|---|---|
| Static PWA | **Vercel** (the user's choice, 2026-11-27), or **Pxxl** (Nigerian host, naira billing) | Vercel Hobby is free but non-commercial only [fact: Vercel docs], so move to Pro (about $20/month per member [assume]) before charging users. Pxxl pricing and commercial terms are unverified. |
| API + Socket.IO + Postgres | 1 VPS in London/Amsterdam (Hetzner/DigitalOcean), Docker Compose, Caddy for TLS | About $6–12/mo |
| DB backups | Nightly `pg_dump` → R2 | Pennies |
| Images | R2 + CDN | Free tier covers early use |
| TURN | Cloudflare Realtime | Free under 1,000 GB/mo |
| Errors | Sentry free tier (optional) | Free |

**The frontend host only serves static files.** The build is a plain Vite `dist/`, so we can move between Vercel, Pxxl and Cloudflare Pages at any time. **The backend can't go on Vercel**, because serverless functions can't hold Socket.IO connections open. The VPS stays. Images stay on R2 behind Cloudflare, so the CSAM scanning plan (ADR-006) doesn't depend on the frontend host.

**Why Europe:** Nigerian traffic usually routes through Europe, giving about 80–120 ms from Lagos [assume, measure in P2]. It's also cheap. African regions cost more and often aren't faster.

**Alternative:** if you'd rather not manage a server, use Render or Railway at about $15–30/mo. The design is the same either way.

### ADR-011 Background work

There's no job queue. Inside the one process:

- A per-room expiry timer.
- A 60 s sweep that does four things:
  - expires rooms
  - deletes images that are past retention
  - deletes unpaid drafts
  - reconciles payments stuck in pending (older than 5 minutes) with the Bachs API
- sharp validation runs inline but asynchronously.

**Restarts:** on start-up, the server reloads active room snapshots from Postgres, and clients reconnect automatically.

### ADR-012 Stack verdict

| Tech | Verdict |
|---|---|
| JavaScript (no TS) | Fine. We use JSDoc on the shared protocol and engine types, plus runtime validation of every socket payload with a tiny hand-written validator (no zod). |
| React + Vite | Fine for the UI shell. Wrong for drawing pieces, which is why the engine sits outside React (ADR-009). |
| Node + Express | Fine. The workload is I/O plus small JSON messages. |
| Socket.IO | Right choice (ADR-003). |
| PostgreSQL | Fine. The load is tiny. |
| Prisma | Acceptable. The schema is 6 tables. Snapshot writes go through `prisma.room.update` with JSONB. If its runtime size or cold start causes trouble on the VPS, switch to plain `pg` with a few hand-written queries. |

---

## 3. Data design

```mermaid
erDiagram
  devices ||--o{ rooms : creates
  rooms ||--o{ payments : has
  rooms ||--o{ room_players : has
  devices ||--o{ room_players : is
  rooms ||--o{ reports : has
  payments }o--o{ webhook_events : "matched by"
```

- **devices**
  - `id` uuid PK
  - `token_hash` unique
  - `created_at`, `last_seen_at`
- **rooms**
  - `id` uuid PK
  - `code` char(6) unique (partial index where status in paid/active)
  - `join_secret_hash`
  - `creator_device_id` FK
  - `status` enum: `draft`, `pending_payment`, `paid`, `active`, `completed`, `expired`, `cancelled`
  - `tier` (50, 100, 150, 200, 300, 500), `rows`, `cols`, `seed` int, `image_key`, `image_w`, `image_h`
  - `duration_minutes` (60 or 120), `extensions` int default 0
  - `created_at`, `paid_at`, `first_join_at`, `expires_at`, `completed_at`
  - `snapshot` jsonb, `snapshot_seq` int
  - Index: (`status`, `expires_at`) for the sweep
- **payments**
  - `id` uuid PK (also used as the Bachs Idempotency-Key)
  - `room_id` FK
  - `kind` enum: `creation`, `extension`
  - `amount` numeric(12,2), `currency` 'NGN'
  - `bachs_checkout_id` unique, `bachs_charge_id` unique null
  - `status` enum: `pending`, `paid`, `failed`, `expired`, `refunded`
  - `created_at`, `paid_at`, `refunded_at`
  - Index: (`room_id`, `kind`)
  - Index: (`status`, `created_at`) for reconciliation
- **webhook_events**
  - `id` text PK (Bachs event id)
  - `type`
  - `payload` jsonb
  - `received_at`, `processed_at`
- **room_players**
  - (`room_id`, `device_id`) PK
  - `display_name` varchar(24)
  - `joined_at`, `left_at`, `removed` bool
- **reports**
  - `id` PK
  - `room_id`, `reporter_device_id`
  - `reason` enum
  - `note` varchar(500)
  - `status`
  - `created_at`

Postgres keeps payment and report rows (with personal fields removed) after images are deleted, as financial and legal records.

### Snapshot format (JSONB)

```
{ v:1, seq, groups:[[gid,x,y,rot],...], pieceGroup:[gid per piece index], players:[...], completed:false }
```

Coordinates are integers in source-image pixels. The table extends one image-width around the board.

---

## 4. API and events

### REST (JSON, all with `Authorization: Device <token>` except the webhook)

| Method | Path | Purpose |
|---|---|---|
| POST | `/devices` | Issue a device token |
| POST | `/uploads` | Get a presigned PUT `{uploadId, url, headers}` |
| POST | `/rooms` | `{tier, seed, uploadId}` → validate the image, create the room and payment → `{roomId, checkoutUrl}` |
| GET | `/rooms/:id` | Status (creator view adds link and code once paid). Triggers reconciliation if pending too long. |
| POST | `/rooms/join-by-code` | `{code}` → `{roomId, roomSession}` (rate-limited) |
| POST | `/rooms/:id/join` | `{joinSecret, name}` → `{roomSession}` |
| POST | `/rooms/:id/extensions` | → `{checkoutUrl}`. Only allowed in the last 10 minutes and under the 6-hour cap. |
| POST | `/rooms/:id/players/:deviceId/remove` | Creator only |
| POST | `/rooms/:id/reports` | `{reason, note}` |
| POST | `/turn-credentials` | Room session → short-lived Cloudflare TURN credentials |
| POST | `/webhooks/bachs` | Raw body, signature verified |

Errors use the shape `{error:{code,message}}`, with stable codes such as `ROOM_FULL`, `ROOM_EXPIRED`, `BAD_CODE`, `RATE_LIMITED`, `PAYMENT_PENDING` and `IMAGE_TOO_SMALL`.

### Socket.IO (handshake `auth: {roomSession}`)

**Client → server.** Every payload is validated, and each connection has a token-bucket rate limit.

| Event | Payload |
|---|---|
| `grab` | `{g}` |
| `move` (volatile) | `{g,x,y}` |
| `drop` | `{g,x,y}` |
| `rotate` | `{g, px, py}` (90° clockwise around a pivot) |
| `chat` | `{text}` (max 300 characters) |
| `resync` | `{}` |
| `voice:join` / `voice:leave` / `voice:mute` | `{muted}` |
| `voice:signal` | `{to, sdp?/candidate?}` |

**Server → client:**

| Event | Payload |
|---|---|
| `snapshot` | Full state + `expiresAt` + last 100 chat messages |
| `grabbed` / `released` / `grab:denied` | `{g, by}` |
| `moved` (volatile) | `{g,x,y,by}` |
| `placed` | `{seq,g,x,y,rot}` |
| `merged` | `{seq,into,from[],x,y,rot}` |
| `rotated` | `{seq,g,x,y,rot}` |
| `player:joined` / `player:left` / `player:removed` | |
| `chat` | `{from,text,ts}` |
| `timer` | `{expiresAt}` (sent on extension) |
| `room:completed` | `{seq, durationMs, lastMoves}` (for the replay of the last 2 pieces) |
| `room:expired` | |
| `voice:peers` / `voice:signal` / `voice:state` | |

**Ordering rule:** a client applies `seq` events in order. A gap means it emits `resync`.

---

## 5. Scale: what happens at 10, 100 and 1,000 players

A room never has more than 4 players, so **the only scaling question is how many rooms one process can hold.** There's never a "big room" problem.

| Concurrent users | Rooms | What happens | Bottleneck |
|---|---|---|---|
| 10 | about 3 | Nothing notable | None |
| 100 | about 25 | About 300 messages/s at peak. Snapshot writes about 5/s. | None. TURN well inside the free tier. |
| 1,000 | about 250 | About 3k messages/s in, about 9k/s out. About 50 small DB writes/s. | Node CPU on JSON fan-out and GC [assume one $12 VPS copes, load-test in M8]. TURN about 25–50 GB/day if a third relays, still under 1 TB/month early on. |
| Beyond | | Run N Node processes and pin each room to one process. Store a `rooms.node` column and have a tiny router, or hash the room id at the proxy. **No shared state between processes** because rooms are independent. | Postgres stays fine for a long time. |

Voice costs the server nothing at any of these scales, which is one of the main benefits of mesh.

---

## 6. Security checklist

- **Rate limits:**
  - HTTP: in memory with `express-rate-limit`. Tightest on code joins, `/uploads`, `/rooms` and `/devices`.
  - Sockets: token bucket per connection, with a 20 moves/s ceiling. Oversized or malformed payloads disconnect the client.
- **Webhook:** signature checked on the raw body. Event id deduplicated. Any amount or currency mismatch with our payment row is refused.
- **Uploads:** content type and size signed into the URL, sharp re-encode, random keys, no user-chosen filenames, short retention, CSAM scanning (PD-12), report button.
- **XSS:** chat and names are rendered as text by React. Names are trimmed to 24 characters with control characters stripped.
- **Secrets:** Bachs `sk_live_`, Cloudflare API token and HMAC key live in server environment only, never in the client bundle.
- **CORS:** our origin only.
- **Privacy (NDPA 2023):** a privacy notice, EXIF stripped, images auto-deleted, no tracking SDKs.

---

## 7. Implementation blueprint

| # | Milestone | Outcome | Acceptance criteria | Key risks |
|---|---|---|---|---|
| **P1** | Prototype: render, drag, snap (throwaway) | 500 pieces from a seed, single player, on a real low-end Android phone | Drag at 50 fps or more, tab memory under 200 MB, sprites ready in under 3 s on a 2 GB-RAM phone | Canvas 2D too slow → switch to PixiJS (ADR-001 fallback) |
| **P2** | Prototype: 4-phone voice (throwaway) | Mesh + TURN across MTN, Airtel and Glo | Connects 95%+ of the time. Measured TURN %, MB/hour and latency. | High relay % or bad audio → revisit bitrate or SFU |
| **P3** | Prototype: Bachs sandbox | Checkout → webhook → status | Signature verified, duplicate webhook is a no-op | Bachs API surprises |
| M1 | Puzzle engine | Generator, renderer, input, groups, snapping, rotation, zoom/pan (local) | Completes a 500-piece puzzle on the target phone | Gesture conflicts |
| M2 | Backend foundation | Express, Prisma schema, device tokens, upload pipeline | Bad or oversized files rejected, EXIF gone | R2 signed length |
| M3 | Multiplayer | Socket.IO rooms, locks, drop/snap authority, snapshots, reconnect | 4 phones, no divergence after 30 min of forced disconnects | Edge cases in locks |
| M4 | Payments | Room creation + extension via Bachs, reconciliation, refunds | Webhook replay and double-pay tests pass | Late webhooks |
| M5 | Chat + voice | Production voice from P2, chat | Voice recovers after an app switch within 5 s | iOS Safari quirks |
| M6 | Room lifecycle | Timers, extension UI, expiry, completion screen, share card, last-2 replay | Expiry and extension correct under clock and restart tests | |
| M7 | Safety + PWA | Report, rate limits, CSAM tool, retention sweeps, install | Abuse tests pass | CSAM tool availability |
| M8 | Launch readiness | Load test (250 rooms), Bachs go-live checklist, backups, terms and privacy | p95 drop→merged under 250 ms at 250 rooms | |

**Order:** P1, P2 and P3 can run in parallel. Then M1 → M2 → M3 → M4/M5 (parallel) → M6 → M7 → M8.

---

## 8. Architecture review (stage 7, self-check)

- **Requirements coverage:** every PD-1…PD-12 maps to an ADR or milestone. Mobile-first and low-end support are covered by ADR-001/009 and P1. Slow networks are covered by ADR-003, 005 and 006.
- **Complexity removed:**
  - No piece table, because geometry is derived from the seed.
  - No server rendering.
  - No Redis, no queue, no SFU, no managed voice.
  - One server process.
- **Known weak spots:**
  1. **Single VPS is a single point of failure.** Acceptable for V1. Snapshots plus client auto-reconnect limit the damage to a short pause.
  2. **Bachs is a young provider** [assume]. The payment code is isolated in one module, so we could switch to Paystack if needed.
  3. **The mesh caps rooms at about 4.** That's intentional (PD-1).
  4. **Clients can be modified.** That's harmless in a co-op game, since the server still validates locks and snaps.
  5. **iPhone PWAs** have the weakest WebRTC and backgrounding behaviour. Android is the priority. Test iPhone in P2.
  6. **The 1–2 hour durations are guesses.** Tune them from solve times measured in P1/M3.
- **Expensive decisions avoided:** per-minute voice SDKs, per-message realtime services, image proxying through our server, and paying for CDN egress.
