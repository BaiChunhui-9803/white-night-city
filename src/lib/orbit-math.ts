export const SLOT_COUNT = 12;
export const MODULE_COUNT = 12;
export const HEMISPHERE_SIZE = 6;
export const TAU = Math.PI * 2;
export const SLOT_ANGLE = TAU / SLOT_COUNT;

export const wrapSlot = (slot: number) => ((slot % SLOT_COUNT) + SLOT_COUNT) % SLOT_COUNT;
export const slotAtAngle = (angle: number) => wrapSlot(Math.round(-angle / SLOT_ANGLE));
export const moduleAtSlot = (slot: number) => wrapSlot(slot);
export const phaseAtSlot = (slot: number): 'night' | 'day' => wrapSlot(slot) < HEMISPHERE_SIZE ? 'night' : 'day';

export function visibilityAtAngle(angle: number, slot: number) {
  const front = slotAtAngle(angle);
  const distance = Math.min(wrapSlot(slot - front), wrapSlot(front - slot));
  const facing = Math.cos(angle + slot * SLOT_ANGLE);
  const visible = distance <= 2 && facing > .08;
  // The outer item fades to zero before it leaves the five visible positions.
  const fadeEdge = Math.cos(SLOT_ANGLE * 2.5);
  return { visible, depth: (facing + 1) / 2, exposure: visible ? Math.min(1, Math.max(0, (facing - fadeEdge) / .3)) : 0 };
}

export function nearestSlotAngle(current: number, slot: number): number {
  const base = -wrapSlot(slot) * SLOT_ANGLE;
  return base + Math.round((current - base) / TAU) * TAU;
}

export function coast(angle: number, velocity: number, milliseconds: number) {
  // Exponential drag makes the glide independent of the display's frame rate.
  const decay = Math.exp(-milliseconds / 175);
  return { angle: angle + velocity * 175 * (1 - decay), velocity: velocity * decay };
}

export function spring(angle: number, target: number, milliseconds: number) {
  const next = angle + (target - angle) * (1 - Math.exp(-milliseconds / 100));
  return Math.abs(next - target) < .0003 ? target : next;
}
