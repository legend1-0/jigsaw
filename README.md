# Jigsaw

A collaborative multiplayer jigsaw puzzle PWA. Upload a photo, pay per puzzle, and solve it with up to 3 friends in real time, with voice and chat. Mobile first, built for low-end Android phones and slow networks.

- Architecture (approved 2026-11-27): [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md)
- Product decisions and discovery notes: [`docs/DISCOVERY.md`](docs/DISCOVERY.md)

## Layout

| Path | What |
|---|---|
| `packages/engine/` | Puzzle engine in plain JS: seed-based generation, piece shapes, board state and snapping, sprite cutting, Canvas 2D renderer, touch input. The server will reuse the pure parts (`generate.js`, `state.js`). |
| `prototypes/p1-render/` | P1 throwaway test page: can a cheap phone draw, drag and snap 500 pieces smoothly? |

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
