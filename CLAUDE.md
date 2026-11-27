# jigsaw

Collaborative multiplayer jigsaw PWA. Read `docs/ARCHITECTURE.md` (the approved architecture with ADR-001 to ADR-012) and `docs/DISCOVERY.md` (product decisions PD-1 to PD-12) before changing anything significant.

## Rules

- JavaScript only. No TypeScript. Use JSDoc for important shapes.
- Don't add dependencies without a clear reason. Keep the client small (initial JS under 120 KB gzipped).
- Don't change an agreed ADR silently. If new evidence questions one, explain why and ask the user first.
- Payments are Bachs (docs.bachs.io). Never mark anything paid from a client redirect. Only a verified webhook counts.
- The engine's pure modules (`generate.js`, `state.js`, `shapes.js`, `rng.js`) must not touch the DOM, because the server reuses them.
- The puzzle engine stays outside React's render cycle.

## Status / session log

- 2026-11-27: Architecture approved. Frontend host: Vercel (or Pxxl), backend: VPS. Started P1 (render prototype): engine in `packages/engine`, test page in `prototypes/p1-render`. Headless results are in `docs/DISCOVERY.md` (P1 section). Waiting on real low-end Android results from the user. Next: P2 (voice) and P3 (Bachs sandbox).
