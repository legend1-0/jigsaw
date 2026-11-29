// Glide other players' pieces toward their latest reported position instead
// of jumping there. Moves arrive about 15 times a second, often unevenly over
// mobile networks; drawing at 60 fps with smoothing hides the steps.
// Pure (no DOM): exponential smoothing with a short time constant.

export class Smoother {
  /** @param {number} tauMs smaller = snappier, larger = smoother but more lag */
  constructor(tauMs = 60) {
    this.tau = tauMs;
    /** @type {Map<number, {x:number, y:number}>} */
    this.targets = new Map();
  }

  set(gid, x, y) {
    this.targets.set(gid, { x, y });
  }

  /** Stop gliding a group (e.g. this player grabbed it). */
  cancel(gid) {
    this.targets.delete(gid);
  }

  /**
   * Advance every glide by dtMs. Returns true while anything is still moving,
   * so the caller keeps drawing frames.
   */
  tick(state, dtMs) {
    if (!this.targets.size) return false;
    const k = 1 - Math.exp(-Math.max(0, Math.min(dtMs, 100)) / this.tau);
    for (const [gid, t] of this.targets) {
      const g = state.groups.get(gid);
      if (!g) {
        this.targets.delete(gid); // merged away
        continue;
      }
      g.x += (t.x - g.x) * k;
      g.y += (t.y - g.y) * k;
      if (Math.abs(t.x - g.x) < 0.3 && Math.abs(t.y - g.y) < 0.3) {
        g.x = t.x;
        g.y = t.y;
        this.targets.delete(gid);
      }
    }
    return this.targets.size > 0;
  }
}
