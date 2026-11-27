// Apply authoritative server events to a local BoardState (ADR-003).
// Pure: used by the browser client and by the server tests.

/**
 * Tracks the room sequence number. Returns 'ok', 'stale' (already applied,
 * ignore) or 'gap' (we missed something: ask for a snapshot).
 */
export function checkSeq(local, seq) {
  if (seq <= local.seq) return 'stale';
  if (seq !== local.seq + 1) return 'gap';
  local.seq = seq;
  return 'ok';
}

/**
 * @param {import('./state.js').BoardState} state
 * @param {string} type event name
 * @param {any} p payload
 */
export function applyEvent(state, type, p) {
  switch (type) {
    case 'placed':
    case 'rotated':
      state.setTransform(p.g, p.x, p.y, p.rot);
      state.bringToFront(p.g);
      return true;
    case 'merged':
      return state.mergeInto(p.into, p.from, p.x, p.y, p.rot);
    case 'moved':
      return state.setTransform(p.g, p.x, p.y);
    default:
      return false;
  }
}
