// Touch and mouse input with Pointer Events.
// One finger on a piece: drag. One finger on empty space: pan.
// Two fingers: pinch zoom. Tap on a piece: rotate 90° (if enabled).
// Mouse wheel: zoom.

const TAP_SLOP = 8; // px a finger may wander before a tap becomes a drag
const TAP_TIME = 300; // ms

export class InputController {
  /**
   * localSnap: snap on drop/rotate here (single player). In multiplayer the
   * server decides snaps, so it is false and only the move/rotation is local.
   * canGrab(gid): return false to refuse (e.g. another player holds it).
   */
  constructor(canvas, renderer, state, { rotation = true, localSnap = true, canGrab, onDragStart, onDrag, onDrop, onRotate } = {}) {
    this.canvas = canvas;
    this.renderer = renderer;
    this.state = state;
    this.rotation = rotation;
    this.localSnap = localSnap;
    this.hooks = { canGrab, onDragStart, onDrag, onDrop, onRotate };
    this.pointers = new Map();
    this.mode = 'idle'; // idle | press | drag | pan | pinch
    this.press = null;
    this.pinch = null;

    this.onDown = this.onDown.bind(this);
    this.onMove = this.onMove.bind(this);
    this.onUp = this.onUp.bind(this);
    this.onWheel = this.onWheel.bind(this);
    canvas.addEventListener('pointerdown', this.onDown);
    canvas.addEventListener('pointermove', this.onMove);
    canvas.addEventListener('pointerup', this.onUp);
    canvas.addEventListener('pointercancel', this.onUp);
    canvas.addEventListener('wheel', this.onWheel, { passive: false });
    canvas.addEventListener('contextmenu', (e) => e.preventDefault());
  }

  destroy() {
    const c = this.canvas;
    c.removeEventListener('pointerdown', this.onDown);
    c.removeEventListener('pointermove', this.onMove);
    c.removeEventListener('pointerup', this.onUp);
    c.removeEventListener('pointercancel', this.onUp);
    c.removeEventListener('wheel', this.onWheel);
  }

  local(e) {
    const rect = this.canvas.getBoundingClientRect();
    return [e.clientX - rect.left, e.clientY - rect.top];
  }

  onDown(e) {
    this.canvas.setPointerCapture(e.pointerId);
    const [x, y] = this.local(e);
    this.pointers.set(e.pointerId, { x, y });

    if (this.pointers.size === 2) {
      // A second finger always means zoom; finish any drag first.
      if (this.mode === 'drag') this.finishDrag();
      const [a, b] = [...this.pointers.values()];
      this.pinch = { dist: Math.hypot(a.x - b.x, a.y - b.y), mx: (a.x + b.x) / 2, my: (a.y + b.y) / 2 };
      this.mode = 'pinch';
      return;
    }
    if (this.pointers.size > 2) return;

    let gid = this.renderer.hitTest(x, y);
    if (gid >= 0 && this.hooks.canGrab && !this.hooks.canGrab(gid)) gid = -1;
    this.press = { gid, x, y, lastX: x, lastY: y, t: performance.now() };
    this.mode = gid >= 0 ? 'press' : 'pan';
  }

  onMove(e) {
    const p = this.pointers.get(e.pointerId);
    if (!p) return;
    const [x, y] = this.local(e);
    p.x = x;
    p.y = y;

    if (this.mode === 'pinch' && this.pointers.size >= 2) {
      const [a, b] = [...this.pointers.values()];
      const dist = Math.hypot(a.x - b.x, a.y - b.y);
      const mx = (a.x + b.x) / 2;
      const my = (a.y + b.y) / 2;
      this.renderer.panBy(mx - this.pinch.mx, my - this.pinch.my);
      if (this.pinch.dist > 0) this.renderer.zoomAt(mx, my, dist / this.pinch.dist);
      this.pinch = { dist, mx, my };
      return;
    }

    const pr = this.press;
    if (!pr) return;
    if (this.mode === 'press' && Math.hypot(x - pr.x, y - pr.y) > TAP_SLOP) {
      this.mode = 'drag';
      this.state.bringToFront(pr.gid);
      this.hooks.onDragStart?.(pr.gid);
    }
    const dx = x - pr.lastX;
    const dy = y - pr.lastY;
    pr.lastX = x;
    pr.lastY = y;
    if (this.mode === 'drag') {
      const s = this.renderer.view.scale;
      this.state.moveGroup(pr.gid, dx / s, dy / s);
      this.hooks.onDrag?.(pr.gid);
      this.renderer.requestRender();
    } else if (this.mode === 'pan') {
      this.renderer.panBy(dx, dy);
    }
  }

  onUp(e) {
    this.pointers.delete(e.pointerId);
    if (this.mode === 'pinch') {
      if (this.pointers.size === 0) this.mode = 'idle';
      // With one finger left, wait for a fresh touch instead of panning abruptly.
      this.press = null;
      return;
    }
    const pr = this.press;
    if (this.mode === 'drag') {
      this.finishDrag();
    } else if (this.mode === 'press' && pr && this.rotation && performance.now() - pr.t < TAP_TIME) {
      const [wx, wy] = this.renderer.screenToWorld(pr.x, pr.y);
      this.state.bringToFront(pr.gid);
      this.state.rotateGroup(pr.gid, wx, wy);
      const result = this.localSnap ? this.state.snap(pr.gid) : { id: pr.gid, merged: [] };
      this.hooks.onRotate?.(pr.gid, result, wx, wy);
      this.renderer.requestRender();
    }
    this.mode = 'idle';
    this.press = null;
  }

  finishDrag() {
    const pr = this.press;
    if (!pr) return;
    const result = this.localSnap ? this.state.snap(pr.gid) : { id: pr.gid, merged: [] };
    this.hooks.onDrop?.(pr.gid, result);
    this.renderer.requestRender();
    this.mode = 'idle';
    this.press = null;
  }

  /** Stop the current drag without a drop (e.g. the server refused the grab). */
  cancelDrag() {
    if (this.mode === 'drag' || this.mode === 'press') {
      this.mode = 'idle';
      this.press = null;
    }
  }

  /** Group currently being dragged by this player, or -1. */
  get draggingGroup() {
    return this.mode === 'drag' && this.press ? this.press.gid : -1;
  }

  onWheel(e) {
    e.preventDefault();
    const [x, y] = this.local(e);
    this.renderer.zoomAt(x, y, Math.exp(-e.deltaY * 0.0015));
  }
}
