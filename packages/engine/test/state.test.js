import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generatePuzzle, planGrid, neighbours } from '../src/generate.js';
import { BoardState, rotateVec } from '../src/state.js';
import { pieceOutline } from '../src/shapes.js';
import { mulberry32 } from '../src/rng.js';

test('grid stays within 500 pieces with square cells', () => {
  for (const [w, h] of [[2048, 1536], [1536, 2048], [2048, 1024], [1000, 1000]]) {
    for (const target of [50, 100, 150, 200, 300, 500]) {
      const g = planGrid(w, h, target);
      assert.ok(g.rows * g.cols <= 500, `${w}x${h} ${target}`);
      assert.ok(Math.abs(g.rows * g.cols - target) / target < 0.15, `${w}x${h} ${target} -> ${g.rows * g.cols}`);
      assert.ok(g.crop.w <= w && g.crop.h <= h);
    }
  }
});

test('same seed gives the same puzzle', () => {
  const a = generatePuzzle({ seed: 42, imageW: 2048, imageH: 1536, target: 200 });
  const b = generatePuzzle({ seed: 42, imageW: 2048, imageH: 1536, target: 200 });
  assert.deepEqual(a, b);
});

test('neighbouring pieces share the exact same edge curve', () => {
  const p = generatePuzzle({ seed: 7, imageW: 1200, imageH: 900, target: 50 });
  const r = 1, c = 1;
  const right = pieceOutline(p, r, c)[1];
  const leftOfNext = pieceOutline(p, r, c + 1)[3];
  // leftOfNext is the same edge traced backwards.
  const fwd = [right.start, ...right.segs.map((s) => s.p)];
  const back = [leftOfNext.start, ...leftOfNext.segs.map((s) => s.p)].reverse();
  assert.deepEqual(fwd, back);
});

test('rotation is four quarter turns', () => {
  let v = [3, 1];
  for (let i = 0; i < 4; i++) v = rotateVec(v[0], v[1], 1);
  assert.deepEqual(v, [3, 1]);
  assert.deepEqual(rotateVec(1, 0, 1).map((n) => n + 0), [0, 1]); // right turns to down (y is down)
});

function solvedState(target = 50) {
  const p = generatePuzzle({ seed: 1, imageW: 1000, imageH: 800, target });
  return new BoardState(p);
}

test('aligned neighbours snap, misaligned do not', () => {
  const s = solvedState();
  // All groups start at the identity transform: move piece 1 slightly off.
  s.moveGroup(1, s.snapTolerance * 0.5, 0);
  let res = s.snap(1);
  assert.equal(res.id, 0);
  assert.ok(res.merged.length >= 1);

  const s2 = solvedState();
  s2.moveGroup(1, s2.snapTolerance * 3, 0);
  s2.moveGroup(0, 500, 500);
  s2.moveGroup(2, 500, 500);
  s2.moveGroup(1 + s2.puzzle.cols, 500, 500);
  res = s2.snap(1);
  assert.equal(res.merged.length, 0);
});

test('different rotation never snaps', () => {
  const s = solvedState();
  for (const id of [0, 2, 1 + s.puzzle.cols]) s.moveGroup(id, 1e4, 1e4);
  const [cx, cy] = s.pieceWorldCenter(1);
  s.rotateGroup(1, cx, cy);
  assert.equal(s.snap(1).merged.length, 0);
});

test('rotating a group four times around a point restores it', () => {
  const s = solvedState();
  s.moveGroup(5, 123, -45);
  const before = { ...s.groups.get(5) };
  for (let i = 0; i < 4; i++) s.rotateGroup(5, 77, 31);
  const after = s.groups.get(5);
  assert.ok(Math.abs(after.x - before.x) < 1e-9 && Math.abs(after.y - before.y) < 1e-9);
  assert.equal(after.rot, 0);
});

test('scattered puzzle can be solved by snapping every piece home', () => {
  const s = solvedState(100);
  s.scatter(mulberry32(9), { rotation: true });
  assert.equal(s.groups.size, s.puzzle.count);
  // Put every group back to rot 0 at the identity transform, then snap.
  for (const g of s.groups.values()) {
    g.rot = 0;
    g.x = 0;
    g.y = 0;
  }
  for (let i = 0; i < s.puzzle.count; i++) s.snap(s.pieceGroup[i]);
  assert.ok(s.isComplete());
  assert.equal(s.order.length, 1);
});

test('locked groups are not snapped onto', () => {
  const s = solvedState();
  const locked = new Set(neighbours(s.puzzle, 1).map((q) => s.pieceGroup[q]));
  assert.equal(s.snap(1, (id) => locked.has(id)).merged.length, 0);
});

test('scatter: every piece placed, off the board, never on top of another, repeatable', async () => {
  const { scatterPoints } = await import('../src/state.js');
  for (const target of [50, 200, 500]) {
    const p = generatePuzzle({ seed: 3, imageW: 2048, imageH: 1536, target });
    const pts = scatterPoints(mulberry32(11), p, p.count);
    assert.equal(pts.length, p.count);
    const gap = p.cell * 1.3;
    for (const [x, y] of pts) {
      const dx = Math.max(-x, 0, x - p.crop.w);
      const dy = Math.max(-y, 0, y - p.crop.h);
      assert.ok(Math.hypot(dx, dy) >= p.cell * 0.8 - 1e-9, 'inside board margin');
    }
    for (let i = 0; i < pts.length; i++)
      for (let j = i + 1; j < pts.length; j++)
        assert.ok(Math.hypot(pts[i][0] - pts[j][0], pts[i][1] - pts[j][1]) >= gap - 1e-9, 'pieces overlap');
    assert.deepEqual(scatterPoints(mulberry32(11), p, p.count), pts);
  }
});

test('snapshot round-trips and mergeInto mirrors snap', () => {
  const a = solvedState(50);
  a.scatter(mulberry32(5), { rotation: true });
  const b = new BoardState(a.puzzle);
  b.loadSnapshot(a.toSnapshot());
  assert.deepEqual(b.toSnapshot(), a.toSnapshot());
  // Make piece 1 line up with piece 0 on the "server" (a), snap, then replay on b.
  const g0 = a.groups.get(a.pieceGroup[0]);
  a.setTransform(a.pieceGroup[1], g0.x + 1, g0.y, g0.rot);
  const res = a.snap(a.pieceGroup[1]);
  assert.ok(res.merged.length >= 1);
  const s = a.groups.get(res.id);
  b.mergeInto(res.id, res.merged, s.x, s.y, s.rot);
  assert.deepEqual(Array.from(b.pieceGroup), Array.from(a.pieceGroup));
  assert.equal(b.groups.size, a.groups.size);
});

test('smoother glides to the target, stops, and forgets merged groups', async () => {
  const { Smoother } = await import('../src/smoothing.js');
  const s = solvedState(50);
  const sm = new Smoother(60);
  sm.set(3, 100, 50);
  let frames = 0;
  while (sm.tick(s, 16.7)) frames++;
  assert.deepEqual([s.groups.get(3).x, s.groups.get(3).y], [100, 50]);
  assert.ok(frames > 5 && frames < 60, `frames ${frames}`);
  sm.set(4, 10, 10);
  s.groups.delete(4);
  assert.equal(sm.tick(s, 16), false);
});
