// Puzzle layout from a seed (ADR-002). Pure data, no DOM, so the server can
// use the same module to know the grid and cell size for snap checks.

import { mulberry32, range } from './rng.js';

export const MAX_PIECES = 500;

/**
 * Pick rows and cols so cells are square (needed for 90° rotation) and the
 * count is close to the target. The image is centre-cropped to fit the grid.
 */
export function planGrid(imageW, imageH, target) {
  const aspect = imageW / imageH;
  let cols = Math.max(2, Math.round(Math.sqrt(target * aspect)));
  let rows = Math.max(2, Math.round(target / cols));
  while (rows * cols > MAX_PIECES) {
    if (cols / rows > aspect) cols--;
    else rows--;
  }
  const cell = Math.floor(Math.min(imageW / cols, imageH / rows));
  const w = cell * cols;
  const h = cell * rows;
  return {
    rows,
    cols,
    cell,
    crop: { x: Math.floor((imageW - w) / 2), y: Math.floor((imageH - h) / 2), w, h },
  };
}

function edgeParams(rng) {
  return {
    s: rng() < 0.5 ? -1 : 1, // which side the tab bulges to
    c: range(rng, 0.44, 0.56), // tab centre along the edge
    h: range(rng, 0.9, 1.1), // tab height scale
    w: range(rng, 0.9, 1.1), // tab width scale
  };
}

/**
 * @param {{seed:number, imageW:number, imageH:number, target:number}} opts
 */
export function generatePuzzle({ seed, imageW, imageH, target }) {
  const grid = planGrid(imageW, imageH, target);
  const { rows, cols, cell } = grid;
  const rng = mulberry32(seed);
  // hEdges[r][c]: edge between row r-1 and row r (r = 1..rows-1)
  // vEdges[r][c]: edge between col c-1 and col c (c = 1..cols-1)
  const hEdges = [];
  for (let r = 0; r <= rows; r++) {
    hEdges.push([]);
    for (let c = 0; c < cols; c++) hEdges[r].push(r === 0 || r === rows ? null : edgeParams(rng));
  }
  const vEdges = [];
  for (let r = 0; r < rows; r++) {
    vEdges.push([]);
    for (let c = 0; c <= cols; c++) vEdges[r].push(c === 0 || c === cols ? null : edgeParams(rng));
  }
  return {
    seed,
    ...grid,
    count: rows * cols,
    pad: Math.ceil(cell * 0.28), // room for tabs around each cell in a sprite
    hEdges,
    vEdges,
  };
}

export function pieceRowCol(puzzle, index) {
  return { r: Math.floor(index / puzzle.cols), c: index % puzzle.cols };
}

/** Indices of the up-to-4 grid neighbours of a piece. */
export function neighbours(puzzle, index) {
  const { r, c } = pieceRowCol(puzzle, index);
  const out = [];
  if (r > 0) out.push(index - puzzle.cols);
  if (r < puzzle.rows - 1) out.push(index + puzzle.cols);
  if (c > 0) out.push(index - 1);
  if (c < puzzle.cols - 1) out.push(index + 1);
  return out;
}

export function isEdgePiece(puzzle, index) {
  const { r, c } = pieceRowCol(puzzle, index);
  return r === 0 || c === 0 || r === puzzle.rows - 1 || c === puzzle.cols - 1;
}

/** Smallest piece, in source-image pixels, that still looks sharp enough. */
export const MIN_CELL_PX = 48;

/** Piece-count tiers this image has enough resolution for. */
export function allowedTiers(imageW, imageH, tiers, minCell = MIN_CELL_PX) {
  return tiers.filter((t) => planGrid(imageW, imageH, t).cell >= minCell);
}
