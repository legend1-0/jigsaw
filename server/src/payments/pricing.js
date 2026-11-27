// Server-side price table (PD-2, PD-3). The client never sends a price.

export const TIERS = [50, 100, 150, 200, 300, 500];
export const EXTENSION_PRICE = '100.00';
export const MAX_ROOM_MINUTES = 6 * 60;

/** NGN price for creating a puzzle with this many pieces (as a Bachs decimal string). */
export function creationPrice(tier) {
  if (!TIERS.includes(tier)) throw new Error(`unknown tier ${tier}`);
  return tier < 200 ? '100.00' : '150.00';
}

/** Play time included with the puzzle (PD-3). */
export function includedMinutes(tier) {
  return tier < 200 ? 60 : 120;
}
