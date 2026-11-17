import assert from 'node:assert/strict';
import { SLOT_COUNT, SLOT_ANGLE, TAU, slotAtAngle, nearestSlotAngle, moduleAtSlot, phaseAtSlot, visibilityAtAngle, coast, spring } from '../src/lib/orbit-math.ts';
import { moonArtwork, solarArtwork } from '../src/lib/orbit-art.ts';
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

for (let sample = 0; sample < 720; sample++) {
  const angle = sample * TAU / 720;
  const shown = Array.from({ length: SLOT_COUNT }, (_, slot) => visibilityAtAngle(angle, slot).visible);
  assert.equal(shown.filter(Boolean).length, 5, 'Only the front five positions may be visible.');
  assert.ok(shown[slotAtAngle(angle)], 'The selected front module must never be occluded.');
}
for (let index = 0; index < 6; index++) {
  const lunar = moonArtwork(index);
  const solar = solarArtwork(index);
  assert.equal(lunar.replace('moon-object', 'solar-object'), solar, 'Day and night must share the same curved symbol.');
  assert.doesNotMatch(lunar, /<image|<filter|Gradient|Turbulence/i, 'The orbit marks must remain line graphics.');
  assert.match(lunar, /[Aa]68/, 'The lunar contour must retain its curved arcs.');
}

console.log('Orbit tests passed: 12 distinct modules, hemisphere mapping, shortest paths, snapping, inertia, front-five occlusion and identical monochrome curved marks.');
