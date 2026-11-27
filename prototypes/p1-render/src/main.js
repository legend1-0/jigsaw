// P1: can a cheap Android phone draw, drag and snap 500 pieces smoothly?
// Throwaway page around the real engine in packages/engine.

import { generatePuzzle, BoardState, buildSprites, spriteSize, chooseSpriteScale, allowedTiers, Renderer, InputController, mulberry32 } from '../../../packages/engine/src/index.js';

const TIERS = [50, 100, 150, 200, 300, 500];

const $ = (id) => document.getElementById(id);
const canvas = $('board');
const statsEl = $('stats');

const lowMemory = (navigator.deviceMemory || 4) <= 2;
const MAX_EDGE = lowMemory ? 1536 : 2048;

let current = null; // { renderer, input, state, puzzle }
let buildId = 0; // newest build wins; older ones throw their work away
let photoFile = null;
const info = { build: '', sprites: '', bench: '' };
const frames = { last: 0, intervals: [], drawMs: [] };

// ---------- source image ----------

function proceduralImage(w, h, seed) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d');
  const g = ctx.createLinearGradient(0, 0, w, h);
  for (let i = 0; i <= 6; i++) g.addColorStop(i / 6, `hsl(${i * 60}, 70%, ${45 + (i % 2) * 15}%)`);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, w, h);
  const rng = mulberry32(seed);
  for (let i = 0; i < 160; i++) {
    ctx.beginPath();
    ctx.fillStyle = `hsla(${rng() * 360}, 80%, ${30 + rng() * 50}%, 0.75)`;
    ctx.arc(rng() * w, rng() * h, 20 + rng() * 140, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.fillStyle = 'rgba(255,255,255,0.85)';
  ctx.font = `bold ${Math.round(h / 10)}px system-ui, sans-serif`;
  ctx.textAlign = 'center';
  ctx.fillText('JIGSAW TEST', w / 2, h / 2);
  return createImageBitmap(c);
}

async function photoImage(file) {
  // Shrink on the device before anything else (ADR-006). Drawing through a
  // canvas also drops EXIF, including GPS location.
  const original = await createImageBitmap(file);
  const k = Math.min(1, MAX_EDGE / Math.max(original.width, original.height));
  const w = Math.round(original.width * k);
  const h = Math.round(original.height * k);
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  c.getContext('2d').drawImage(original, 0, 0, w, h);
  original.close();
  return createImageBitmap(c);
}

// ---------- build ----------

async function build() {
  const myId = ++buildId;
  const target = Number($('count').value);
  const rotation = $('rotation').checked;
  if (current) {
    current.input.destroy();
    current.renderer.destroy();
    current = null;
  }
  info.bench = '';
  const t0 = performance.now();
  const source = photoFile ? await photoImage(photoFile) : await proceduralImage(MAX_EDGE, Math.round(MAX_EDGE * 0.75), 3);
  const tImage = performance.now() - t0;
  if (myId !== buildId) return source.close();

  // Small photos can't make sharp small pieces: only offer the counts they support.
  const allowed = allowedTiers(source.width, source.height, TIERS);
  for (const opt of $('count').options) opt.disabled = !allowed.includes(Number(opt.value));
  if (!allowed.includes(target)) {
    const best = allowed[allowed.length - 1] ?? TIERS[0];
    $('count').value = String(best);
    toast(`This photo is ${source.width}×${source.height}: up to ${best} pieces`);
    source.close();
    return build();
  }

  const seed = (Math.random() * 2 ** 31) | 0;
  const puzzle = generatePuzzle({ seed, imageW: source.width, imageH: source.height, target });
  const tGen = performance.now() - t0 - tImage;

  info.build = `building ${puzzle.count} pieces…`;
  renderStats();
  const spriteScale = chooseSpriteScale(puzzle, { budgetMB: lowMemory ? 32 : 48 });
  const spriteSet = await buildSprites(puzzle, source, {
    scale: spriteScale,
    onProgress: (n, total) => {
      info.build = `cutting pieces ${n}/${total}`;
      renderStats();
    },
  });
  const srcW = source.width;
  const srcH = source.height;
  source.close();
  if (myId !== buildId) {
    for (const b of [...spriteSet.sprites, ...spriteSet.small]) b.close();
    return;
  }

  const { mode, ms } = spriteSet;
  const px = spriteSize(puzzle, spriteSet.scale);
  const spx = spriteSize(puzzle, spriteSet.smallScale);
  const spriteMB = (puzzle.count * (px * px + spx * spx) * 4) / 1048576;
  info.build = `${puzzle.count} pieces (${puzzle.cols}×${puzzle.rows}), cell ${puzzle.cell}px, image ${srcW}×${srcH}`;
  info.sprites = `image ${tImage.toFixed(0)}ms · layout ${tGen.toFixed(1)}ms · sprites ${ms.toFixed(0)}ms ×${spriteScale.toFixed(2)} (${mode}) · ~${spriteMB.toFixed(1)} MB`;

  const state = new BoardState(puzzle);
  state.scatter(mulberry32(seed), { rotation });
  const renderer = new Renderer(canvas, state, spriteSet, { onFrame });
  const input = new InputController(canvas, renderer, state, {
    rotation,
    onDrop: (_id, res) => {
      if (res.merged.length && state.isComplete()) toast('Puzzle complete!');
    },
    onRotate: (_id, res) => {
      if (res.merged.length && state.isComplete()) toast('Puzzle complete!');
    },
  });
  current = { renderer, input, state, puzzle };
  renderer.startView();
  renderStats();
}

// ---------- stats ----------

function onFrame(t, drawMs) {
  if (frames.last && t - frames.last < 250) {
    frames.intervals.push(t - frames.last);
    if (frames.intervals.length > 120) frames.intervals.shift();
  }
  frames.drawMs.push(drawMs);
  if (frames.drawMs.length > 120) frames.drawMs.shift();
  frames.last = t;
  throttledStats();
}

let statsQueued = false;
function throttledStats() {
  if (statsQueued) return;
  statsQueued = true;
  setTimeout(() => {
    statsQueued = false;
    renderStats();
  }, 250);
}

function summarise(intervals, draws) {
  if (!intervals.length) return null;
  const sorted = [...intervals].sort((a, b) => a - b);
  const avg = intervals.reduce((a, b) => a + b, 0) / intervals.length;
  const p95 = sorted[Math.floor(sorted.length * 0.95)];
  const worst = sorted[sorted.length - 1];
  const drawAvg = draws.reduce((a, b) => a + b, 0) / Math.max(1, draws.length);
  return { fps: 1000 / avg, p95, worst, drawAvg };
}

function renderStats() {
  const r = current?.renderer;
  const s = summarise(frames.intervals, frames.drawMs);
  const mem = performance.memory ? `${(performance.memory.usedJSHeapSize / 1048576).toFixed(0)} MB JS heap` : 'heap n/a';
  const lines = [
    info.build,
    info.sprites,
    `device: ${navigator.deviceMemory ?? '?'} GB RAM · ${navigator.hardwareConcurrency ?? '?'} cores · dpr ${devicePixelRatio} → ${r ? r.dpr : '?'} · ${mem}`,
    r ? `groups ${current.state.groups.size} · drawn ${r.drawnPieces} · zoom ${r.view.scale.toFixed(2)} · ${r.usedSmall ? 'small' : 'full'} sprites` : '',
    s ? `live: ${s.fps.toFixed(0)} fps · p95 ${s.p95.toFixed(1)}ms · worst ${s.worst.toFixed(1)}ms · draw ${s.drawAvg.toFixed(1)}ms` : 'live: drag something',
    info.bench,
  ];
  statsEl.textContent = lines.filter(Boolean).join('\n');
}

function toast(text) {
  const el = $('toast');
  el.textContent = text;
  el.hidden = false;
  setTimeout(() => (el.hidden = true), 2500);
}

// ---------- benchmark ----------
// Drags one piece in a circle with every piece on screen (worst case for
// drawing), then zooms in and out. Same numbers on every phone, so results
// can be compared.

function runPhase(ms, step) {
  return new Promise((resolve) => {
    const intervals = [];
    const draws = [];
    const r = current.renderer;
    const prevOnFrame = r.onFrame;
    let last = 0;
    const start = performance.now();
    r.onFrame = (t, drawMs) => {
      if (last) intervals.push(t - last);
      draws.push(drawMs);
      last = t;
      const elapsed = performance.now() - start;
      if (elapsed >= ms) {
        r.onFrame = prevOnFrame;
        resolve(summarise(intervals, draws));
        return;
      }
      step(elapsed);
      r.requestRender();
    };
    step(0);
    r.requestRender();
  });
}

async function benchmark() {
  if (!current) return;
  const { state, renderer } = current;
  info.bench = 'benchmark running… hands off';
  renderStats();
  renderer.fitAll();
  const id = state.order[state.order.length - 1];
  state.bringToFront(id);
  const g = state.groups.get(id);
  const home = { x: g.x, y: g.y };
  const radius = current.puzzle.crop.w * 0.3;
  const drag = await runPhase(4000, (t) => {
    const a = (t / 1000) * Math.PI;
    g.x = home.x + Math.cos(a) * radius - radius;
    g.y = home.y + Math.sin(a) * radius;
  });
  g.x = home.x;
  g.y = home.y;
  const base = { ...renderer.view };
  const cx = renderer.width / 2;
  const cy = renderer.height / 2;
  const zoom = await runPhase(3000, (t) => {
    const k = 1 + 1.5 * Math.abs(Math.sin((t / 1500) * Math.PI));
    renderer.view.scale = base.scale * k;
    renderer.view.ox = cx - (cx - base.ox) * k;
    renderer.view.oy = cy - (cy - base.oy) * k;
  });
  renderer.view = base;
  renderer.requestRender();
  const fmt = (n, s) => `${n}: ${s.fps.toFixed(0)} fps · p95 ${s.p95.toFixed(1)}ms · worst ${s.worst.toFixed(1)}ms · draw ${s.drawAvg.toFixed(1)}ms`;
  info.bench = `BENCH ${fmt('drag', drag)}\nBENCH ${fmt('zoom', zoom)}`;
  window.__bench = { drag, zoom, build: info.build, sprites: info.sprites };
  renderStats();
}

// ---------- wiring ----------

$('count').addEventListener('change', build);
$('rotation').addEventListener('change', build);
$('photo').addEventListener('change', (e) => {
  photoFile = e.target.files[0] || null;
  build();
});
// Fit toggles between "see everything" and the comfortable grab size.
$('fit').addEventListener('click', () => {
  const r = current?.renderer;
  if (!r) return;
  if (Math.abs(r.view.scale - r.fitScale()) / r.fitScale() < 0.02) r.startView();
  else r.fitAll();
});
$('bench').addEventListener('click', benchmark);
$('toggle-stats').addEventListener('click', () => statsEl.classList.toggle('hidden'));

window.__p1 = { benchmark, build, get current() { return current; } };
build();
