# Jigsaw — Design system (CONFIRMED by the user 2026-11-29)

Method: garden-skills `web-design-engineer` (reviewed 2026-11-29: instruction-only, safe). Mode: **Redesign · Overhaul** of the light working theme.

## Brief from the user (2026-11-29)

- It should feel like a **game**, and be **premium**.
- **Not** too playful/bold, **not** too cosy, **not** quiet/minimal.
- It has a **social** layer (friends, presence, voice, chat).
- Main accent **#CC5500**. The user asked me to say so if it's a bad choice.

## Design Read

```yaml
artifact: mobile-first PWA (create flow, live puzzle room, finish screen)
audience: Nigerian 18-35s; couples, friends, family; low-end Android, paid data
visual-language: "tactile premium game": a console system UI crossed with a premium
  game card, crisp layered surfaces, physical press feedback, live social presence
mode: overhaul
visual-variance: 5     # consistent system, a few hero moments (create, finish)
motion-intensity: 7    # snaps, presence, celebration; transform/opacity only
information-density: 4 # the board is the hero; chrome stays thin
asset-dependence: 6    # the user's photo is the hero image everywhere
brand-fidelity: 3      # new brand, accent fixed by the user
```

## Accent verdict: keep #CC5500, with three rules

Contrast was measured (WCAG):

- White on #CC5500 is **4.31:1**, just under the 4.5:1 needed for normal text.
- #CC5500 on white is also 4.31:1.

Rules:

1. Use **#CC5500 as the brand colour** for logo, highlights, progress, icons, large text (at least 24px, or at least 19px bold) and selection rings.
2. **Buttons with text use a deeper press tone, #B34A00** (white text 5.39:1, passes AA). It reads as the same orange, looks more premium, and gives a natural pressed state.
3. **Pair it with cool, crisp neutrals, not cream.** Orange on warm beige drifts into "cosy", which the user ruled out. Cool ink and clean white keep it premium and game-like.
4. Errors use a true red (#D92D20). Orange never means "danger", so the accent doesn't read as a warning.

## Tokens

| Role | Value |
|---|---|
| Accent (brand) | `#CC5500` |
| Accent (press/button) | `#B34A00` |
| Accent tint (selected bg) | `#FBEEE6` |
| Ink | `#14161C` |
| Ink muted | `#5B6270` |
| Line | `#E3E6EB` |
| Ground (app bg) | `#F4F5F7` (cool off-white) |
| Surface (cards) | `#FFFFFF` |
| Table (puzzle board) | `#E9ECF0` with a faint dot grid, so it reads as a game table |
| Error | `#D92D20` |
| Success | `#12A150` |
| Player colours (never orange) | teal `#0F9D94`, indigo `#5B5BD6`, rose `#D6336C`, gold `#D39B00` |

- **Type:** **Bricolage Grotesque** (variable, Google Fonts, about 35 KB subset) for display, titles and numbers (timer, piece counts). System UI for body text: zero download, fast on 2G/3G. That's one webfont in total.
- **Scale (mobile):** 34 / 24 / 18 / 15 / 13, line-height 1.15 for display and 1.45 for body. The timer uses tabular figures.
- **Spacing:** 4-pt base, ladder 4 / 8 / 12 / 16 / 24 / 32 / 48.
- **Radius:** cards 18, buttons 14, sheets 24 at the top, chips and avatars pill/circle. Puzzle pieces keep their own shape.
- **Elevation:**
  - E1: 1px line plus a 0 1 2 shadow.
  - E2 (cards): 0 4 14 rgba(20,22,28,.08).
  - E3 (sheets, dock): 0 12 32 rgba(20,22,28,.14).
  - **Tactile buttons:** a 2px darker bottom edge that compresses on press (scale .97, edge 0px), like a physical key.
- **Motion:**
  - UI: 180–240 ms, ease `cubic-bezier(.2,.8,.2,1)`.
  - Piece snap: a tiny overshoot plus a glow ring in the snapper's player colour, plus a 10 ms haptic on Android.
  - Presence pulses for whoever is talking.
  - Finish: a light sweep across the completed image, then avatars pop in.
  - Everything respects reduced-motion. Transform and opacity only, for low-end phones.

## Social layer (what makes it feel like a game with friends)

- **Presence row:** avatar circles with a player-colour ring. The ring animates while that person talks. Muted gets a small mic-off badge.
- **Live board:** another player's held piece gets their colour ring plus a tiny name tag.
- **Moment toasts**, light and rate-limited: "Bayo joined", "Ada found a corner".
- **Finish:** a "who placed the most" line, kept friendly ("Ada placed 41 pieces"), not a leaderboard. The product is cooperative.

## Screens for v0

1. **Create:** photo hero with the cut overlay, piece-count cards with prices, a tactile pay button.
2. **Room:** the table, a top presence bar plus timer, a bottom dock (Fit, Chat, Voice), a chat sheet.
3. **Finish:** the completed photo hero, stats, share card and download.

## Open (later)

- **Product name and logo:** "Jigsaw together" is a placeholder.
- **The replay of the last 2 pieces:** motion design by the user.

## Decisions after confirmation (2026-11-29)

- **Creation is an experience, not a form:** four full-screen steps that flow into each other:
  1. Pick a photo (hero).
  2. Choose your challenge: game-style difficulty cards, Warm-up to Epic, each with level pips and its price.
  3. Make your character.
  4. Ready: summary, then pay.
- **Characters:** the user wants Bitmoji-style faces. Bitmoji is Snapchat's and can't be used, so we build **our own character maker**:
  - skin tone: 5, a full range
  - hair: afro, low cut, locs, braids, headwrap
  - a player-colour ring
  - more parts later

  The character appears in the presence bar, on held pieces, in moment toasts, on the finish screen and on the share card.
- **The real app is built in React** (ADR-009). The canvas mockup is a design picture only.
- **v0 mockup (design canvas):** https://claude.ai/artifact/WSg8Ghwk467CKmikmcy9mv (private to the user). Screens: Pick a photo, Choose your challenge, Make your character, Ready, Puzzle room, You did it, and the Character component.

## Accent and font CHANGED (2026-11-29, the user's choice)

The user rejected #CC5500 (the darker #B34A00 button tone came out muddy) and Bricolage Grotesque. From four compared directions they picked **D's colour with A's font**:

- **Accent: Coral red `#D63A26`.** It works for brand and buttons alike (white text 4.67:1, passes AA).
  - Pressed edge: `#A32A1A`.
  - Tint (selected background): `#FCE9E6`.
  - Done-step bars: `#F2B8AE`.
  - Glow: `rgba(214,58,38,0.28)`.
  - Unread badges use the accent.
- **Display font: Sora** (Google Fonts, `wght 400..800`), letter-spacing about -0.02em. Body stays system UI.
- **Player colours:** teal `#0F9D94`, indigo `#5B5BD6`, **plum `#9C36B5`** (replaces rose, which was too close to coral), gold `#D39B00`.
- **Errors:** coral is now the accent, so error states must not rely on colour alone. Use an icon plus wording, and ink/red outline styling. To be refined in the React build.

These supersede the accent and type rows in the tokens table above.

## Sample photo (2026-11-29)

- The mockup's sample puzzle is a royalty-free Unsplash photo: friends with their arms around each other at a golden sunset.
- Source: `https://images.unsplash.com/photo-1511632765486-a01980e01a18`. Photos served from images.unsplash.com/photo-… fall under the free Unsplash License (commercial use, no attribution required). Paid Unsplash+ photos come from plus.unsplash.com instead.
- The photographer's page couldn't be opened from the session, because unsplash.com blocks automated browsers. Credit the photographer if we use the photo in marketing.
- It's used on every mockup screen (hero, cut preview, ready card, room pieces, finish).
- Other candidates I looked at:
  - `photo-1517486808906-6ca8b3f04846`: a diverse group smiling on a bench.
  - `photo-1529156069898-49953e39b3ac`: friends on a bench by the sea.
