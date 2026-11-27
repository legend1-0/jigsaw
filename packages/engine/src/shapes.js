// Piece outlines as cubic Bézier segments. Pure maths: works in a worker, on
// the main thread, or in Node.

// Tab template along a unit edge: u runs 0→1 along the edge, v is the bulge
// (positive = towards the normal). Each entry is [c1, c2, end].
function tabTemplate({ c, h, w }) {
  return [
    [[0.25, 0], [c - 0.02 * w, -0.02 * h], [c - 0.07 * w, 0.03 * h]],
    [[c - 0.13 * w, 0.1 * h], [c - 0.12 * w, 0.22 * h], [c, 0.22 * h]],
    [[c + 0.12 * w, 0.22 * h], [c + 0.13 * w, 0.1 * h], [c + 0.07 * w, 0.03 * h]],
    [[c + 0.02 * w, -0.02 * h], [0.75, 0], [1, 0]],
  ];
}

/**
 * An edge in puzzle coordinates: { start:[x,y], segs:[{c1,c2,p}] }.
 * A straight edge has one segment with c1/c2 null.
 */
function buildEdge(start, along, normal, params) {
  const pt = ([u, v]) => [start[0] + along[0] * u + normal[0] * v, start[1] + along[1] * u + normal[1] * v];
  if (!params) {
    return { start, segs: [{ c1: null, c2: null, p: pt([1, 0]) }] };
  }
  const n = [normal[0] * params.s, normal[1] * params.s];
  const ptN = ([u, v]) => [start[0] + along[0] * u + n[0] * v, start[1] + along[1] * u + n[1] * v];
  return {
    start,
    segs: tabTemplate(params).map(([c1, c2, p]) => ({ c1: ptN(c1), c2: ptN(c2), p: ptN(p) })),
  };
}

function reverseEdge(edge) {
  const points = [edge.start, ...edge.segs.map((s) => s.p)];
  const segs = [];
  for (let i = edge.segs.length - 1; i >= 0; i--) {
    const s = edge.segs[i];
    segs.push({ c1: s.c2, c2: s.c1, p: points[i] });
  }
  return { start: points[points.length - 1], segs };
}

function hEdge(puzzle, r, c) {
  const { cell } = puzzle;
  return buildEdge([c * cell, r * cell], [cell, 0], [0, cell], puzzle.hEdges[r][c]);
}

function vEdge(puzzle, r, c) {
  const { cell } = puzzle;
  return buildEdge([c * cell, r * cell], [0, cell], [cell, 0], puzzle.vEdges[r][c]);
}

/** The four edges of a piece, clockwise, in solved puzzle coordinates. */
export function pieceOutline(puzzle, r, c) {
  return [hEdge(puzzle, r, c), vEdge(puzzle, r, c + 1), reverseEdge(hEdge(puzzle, r + 1, c)), reverseEdge(vEdge(puzzle, r, c))];
}

/**
 * Trace a piece onto anything with moveTo/lineTo/bezierCurveTo/closePath
 * (a Path2D or a 2D context), in sprite-local coordinates (origin at the
 * sprite's top-left, which is the cell's top-left minus pad).
 */
export function tracePiece(target, puzzle, r, c) {
  const ox = c * puzzle.cell - puzzle.pad;
  const oy = r * puzzle.cell - puzzle.pad;
  const edges = pieceOutline(puzzle, r, c);
  target.moveTo(edges[0].start[0] - ox, edges[0].start[1] - oy);
  for (const e of edges) {
    for (const s of e.segs) {
      if (s.c1) target.bezierCurveTo(s.c1[0] - ox, s.c1[1] - oy, s.c2[0] - ox, s.c2[1] - oy, s.p[0] - ox, s.p[1] - oy);
      else target.lineTo(s.p[0] - ox, s.p[1] - oy);
    }
  }
  target.closePath();
}
