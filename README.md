# Jigsaw

A collaborative multiplayer jigsaw puzzle PWA. Upload a photo, pay per puzzle, and solve it with up to 3 friends in real time, with voice and chat. Mobile first, built for low-end Android phones and slow networks.

- Architecture (approved 2026-11-27): [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md)
- Product decisions and discovery notes: [`docs/DISCOVERY.md`](docs/DISCOVERY.md)

## Layout

| Path | What |
|---|---|
| `packages/engine/` | Puzzle engine in plain JS: seed-based generation, piece shapes, board state and snapping, sprite cutting, Canvas 2D renderer, touch input. The server will reuse the pure parts (`generate.js`, `state.js`). |
| `prototypes/p1-render/` | P1 throwaway test page: can a cheap phone draw, drag and snap 500 pieces smoothly? |
| `server/` | Node server: Bachs payments (`src/payments/`) and the realtime room server (`src/realtime/`, Socket.IO). `npm test` runs all server tests. |
| `prototypes/p4-multiplayer/` | Multiplayer test page: create a room, share the link, solve together (up to 4 phones). |
| **`apps/web/`** | **The real app (React + Vite, JavaScript):** 4-step create experience, character maker, live room, voice, chat, finish screen. Design in `docs/DESIGN.md`. The server serves its build. |

## Run

```bash
cd packages/engine && npm test
```

```bash
cd prototypes/p1-render && npm install && npm run dev
```

## P1 on a real phone

Deploy `prototypes/p1-render` to Vercel: import the repo, set **Root Directory** to `prototypes/p1-render`, and leave the framework preset as Vite. Keep "Include files outside the root directory" on, because the engine is imported from `packages/`.

On the phone:

1. Open the page and wait for the pieces to appear.
2. Tap **Benchmark** and keep your hands off for about 7 seconds.
3. Screenshot the stats box, and note the phone model.
4. Drag, pinch, and tap pieces to rotate them. Note anything that feels laggy or wrong.
5. Repeat with **Photo** and a real camera photo.

P1 passes when drag stays at 50+ fps with tab memory under 200 MB, and sprites are ready in under 3 s on a phone with 2 GB of RAM.

## Multiplayer test (P4)

Locally:

```bash
cd prototypes/p4-multiplayer && npm install && npm run build
```

```bash
cd server && npm install && npm start
```

Then open http://localhost:3000 in two browser windows.

On real phones, deploy to Render's free plan. The repo has a `render.yaml`: in Render choose **New → Blueprint**, pick this repo and branch, and deploy. The free plan sleeps after about 15 minutes idle, so the first visit takes up to a minute to wake it. Rooms live in memory, so they disappear on every restart or redeploy. That's fine for testing.

## Creating a real puzzle (photo + Bachs payment)

The P4 page now opens on the creation flow: choose a photo, preview the cut pattern, pay, and play.

- **Payments on:** create `server/.env` (copy `server/.env.example`) and set `BACHS_API_KEY` to your **sandbox** key. Restart the server. It prints `payments ON`.
- **Payments off:** leave the key empty, and rooms are free (`Create room (free test)`).
- Use the `https://…trycloudflare.com` tunnel link, so Bachs can send you back to the app after paying. Bachs refuses localhost.
- Photos are stored in `server/uploads/` for now (ADR-006 storage interface; R2 later).

## Run the real app (apps/web)

Build the app once (and after every `git pull`):

```bash
cd apps/web && npm ci && npm run build
```

Start the server. It serves the app from `apps/web/dist`:

```bash
cd server && npm ci && npm start
```

Open http://localhost:3000, or your tunnel link on phones. For live-reload development, run `npm run dev` in `apps/web` (port 5173, proxied to the server on 3000).
