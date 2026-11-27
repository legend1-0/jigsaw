// In-memory store with the same interface the Prisma store will have (M2/M4).
// The conditional transitions mirror `UPDATE ... WHERE status IN (...)`.

export function createMemoryStore() {
  const rooms = new Map();
  const payments = new Map();
  const events = new Map();
  const clone = (o) => (o ? structuredClone(o) : null);

  return {
    async createRoom(room) {
      rooms.set(room.id, { ...room });
      return clone(room);
    },
    async getRoom(id) {
      return clone(rooms.get(id));
    },
    async updateRoom(id, patch) {
      Object.assign(rooms.get(id), patch);
    },
    async transitionRoom(id, from, to, patch = {}) {
      const r = rooms.get(id);
      if (!r || !from.includes(r.status)) return false;
      Object.assign(r, patch, { status: to });
      return true;
    },

    async createPayment(p) {
      payments.set(p.id, { ...p });
      return clone(p);
    },
    async getPayment(id) {
      return clone(payments.get(id));
    },
    async getPaymentByCheckout(checkoutId) {
      for (const p of payments.values()) if (p.checkoutId === checkoutId) return clone(p);
      return null;
    },
    async listPaymentsForRoom(roomId) {
      return [...payments.values()].filter((p) => p.roomId === roomId).map(clone);
    },
    async listPaymentsByStatus(status) {
      return [...payments.values()].filter((p) => p.status === status).map(clone);
    },
    async updatePayment(id, patch) {
      Object.assign(payments.get(id), patch);
    },
    async transitionPayment(id, from, to, patch = {}) {
      const p = payments.get(id);
      if (!p || !from.includes(p.status)) return false;
      Object.assign(p, patch, { status: to });
      return true;
    },

    /** Returns false if this event id was already recorded (unique key in Postgres). */
    async recordEvent(id, type, payload) {
      if (events.has(id)) return false;
      events.set(id, { id, type, payload, receivedAt: Date.now() });
      return true;
    },
    async forgetEvent(id) {
      events.delete(id);
    },
  };
}
