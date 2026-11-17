import assert from 'node:assert/strict';
import { SLOT_COUNT, SLOT_ANGLE, TAU, slotAtAngle, nearestSlotAngle, moduleAtSlot, phaseAtSlot, coast, spring } from '../src/lib/orbit-math.ts';
import { places } from '../src/data/world.ts';

assert.equal(places.length, 12);
assert.equal(new Set(places.map((place) => place.id)).size, 12);
assert.equal(places.filter((place) => place.phase === 'day').length, 6);
assert.equal(places.filter((place) => place.phase === 'night').length, 6);
assert.notEqual(places[0].id, places[6].id, 'Day and night must contain distinct modules.');

for (let slot = 0; slot < SLOT_COUNT; slot++) {
  assert.equal(slotAtAngle(-slot * SLOT_ANGLE), slot);
  assert.equal(moduleAtSlot(slot), slot);
  assert.equal(phaseAtSlot(slot), places[slot].phase);
}
assert.equal(slotAtAngle(TAU), 0);
assert.equal(slotAtAngle(-TAU), 0);

for (const angle of [-9 * TAU - .4, -Math.PI, -.05, 0, .7, 13 * TAU + .3]) {
  for (let slot = 0; slot < SLOT_COUNT; slot++) {
    const target = nearestSlotAngle(angle, slot);
    assert.ok(Math.abs(target - angle) <= Math.PI + 1e-10, 'A direct selection must take the shortest route.');
    assert.equal(slotAtAngle(target), slot);
    let settled = angle;
    for (let frame = 0; frame < 160; frame++) settled = spring(settled, target, 16.67);
    assert.equal(settled, target, 'The spring must land exactly on its selected slot.');
  }
}

const oneFrame = coast(.4, .003, 32);
const halfFrame = coast(.4, .003, 16);
const twoFrames = coast(halfFrame.angle, halfFrame.velocity, 16);
assert.ok(Math.abs(oneFrame.angle - twoFrames.angle) < 1e-12, 'Glide distance must not depend on frame rate.');
assert.ok(Math.abs(oneFrame.velocity - twoFrames.velocity) < 1e-12);
assert.ok(oneFrame.velocity > 0 && oneFrame.velocity < .003);
assert.ok(oneFrame.angle > .4, 'A release must continue in the direction of motion.');

console.log('Orbit tests passed: 12 distinct modules, hemisphere mapping, shortest-path selection, exact snapping, and frame-rate-independent inertia.');
