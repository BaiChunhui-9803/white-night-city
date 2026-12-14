import assert from 'node:assert/strict';
import { places } from '../src/data/world.ts';
import { buildingSlug } from '../src/data/building-addresses.ts';
import { agencyScene, authorizationScene, cameraScene, draftWorkbenchScene, mailBridgeScene, networkScene, panelScene, parseSceneHash, polishWorkbenchScene, roadmapScene, sceneHash } from '../src/data/interiors.ts';
import { canWalk, nearestWalkable, streetEntrance, streetSites, streetSpawn, walkRoute } from '../src/lib/street-map.ts';
import { RecordStore } from '../src/scripts/record-store.ts';

assert.equal(places.length, 14);
assert.equal(new Set(streetSites.map((site) => site.id)).size, 14);
assert.deepEqual(new Set(streetSites.map((site) => site.id)), new Set(places.map((place) => place.id)));
assert.equal(new Set(places.map((place) => buildingSlug(place.id))).size, places.length);
for (const place of places) {
  assert.equal(buildingSlug(place.id), place.name.toLowerCase());
  assert.equal(parseSceneHash('#' + place.id + '/').building, place.id);
  assert.equal(parseSceneHash(sceneHash({ building: place.id })).building, place.id);
}
assert.deepEqual(parseSceneHash('#projects/records/panel/'), panelScene);
assert.equal(sceneHash(panelScene), '#laboratory/records/archive');
assert.deepEqual(parseSceneHash('#observer'), mailBridgeScene);
assert.deepEqual(parseSceneHash('#observer/mail'), mailBridgeScene);
assert.deepEqual(parseSceneHash('#observer/mailbox'), mailBridgeScene);
assert.deepEqual(parseSceneHash('#observer/records/mailbox'), mailBridgeScene);
assert.equal(sceneHash(mailBridgeScene), '#observer/records/mailbox');
assert.deepEqual(parseSceneHash('#creations/skills/agency'), agencyScene);
assert.equal(sceneHash(agencyScene), '#studio/services/agency');
assert.deepEqual(parseSceneHash('#studio/services/authorization'), authorizationScene);
assert.equal(sceneHash(authorizationScene), '#studio/services/authorization');
assert.deepEqual(parseSceneHash('#studio/records'), { building: 'creations', floor: 'network' });
assert.deepEqual(parseSceneHash('#studio/network'), { building: 'creations', floor: 'network' });
assert.deepEqual(parseSceneHash('#studio/records/archive'), networkScene);
assert.deepEqual(parseSceneHash('#studio/records/network'), networkScene);
assert.deepEqual(parseSceneHash('#studio/records/monitor'), networkScene);
assert.deepEqual(parseSceneHash('#studio/network/monitor'), networkScene);
assert.equal(sceneHash(networkScene), '#studio/network/monitor');
assert.deepEqual(parseSceneHash('#studio/records/camera'), cameraScene);
assert.deepEqual(parseSceneHash('#studio/network/camera'), cameraScene);
assert.equal(sceneHash(cameraScene), '#studio/network/camera');
assert.deepEqual(parseSceneHash('#manuscript/planning/roadmaps'), roadmapScene);
assert.deepEqual(parseSceneHash('#manuscript/polishing/drafting'), draftWorkbenchScene);
assert.deepEqual(parseSceneHash('#manuscript/drafting/workbench'), draftWorkbenchScene);
assert.deepEqual(parseSceneHash('#manuscript/drafting'), { building: 'writing', floor: 'polishing' });
assert.equal(sceneHash(draftWorkbenchScene), '#manuscript/polishing/drafting');
assert.deepEqual(parseSceneHash('#manuscript/polishing/workbench'), polishWorkbenchScene);
assert.equal(sceneHash(polishWorkbenchScene), '#manuscript/polishing/workbench');
assert.equal(parseSceneHash('#updates').building, 'journal');
assert.equal(parseSceneHash('#laboratory/records/archive/extra'), null);
assert.ok(canWalk(streetSpawn));
for (const site of streetSites) {
  const entrance = streetEntrance(site);
  assert.ok(canWalk(entrance), site.id + ' has a reachable entrance.');
  const footprint = { x: site.x + site.width / 2, y: site.y + site.height / 2 };
  assert.equal(canWalk(footprint), false, site.id + ' blocks movement through its roof.');
  assert.ok(canWalk(nearestWalkable(footprint)), site.id + ' blink snaps off roof to walkable street.');
  assert.ok(canWalk(walkRoute(streetSpawn, footprint).at(-1)), 'A ground click snaps to a walkable position.');
  for (const start of [streetSpawn, ...streetSites.map(streetEntrance)]) {
    const route = walkRoute(start, entrance);
    assert.deepEqual(route.at(-1), entrance);
    let previous = start;
    for (const point of route) {
      const steps = Math.ceil(Math.hypot(point.x - previous.x, point.y - previous.y) / 3);
      for (let index = 1; index <= steps; index++) {
        assert.ok(canWalk({
          x: previous.x + (point.x - previous.x) * index / steps,
          y: previous.y + (point.y - previous.y) * index / steps,
        }), 'A route can pass a building corner without crossing the footprint.');
      }
      previous = point;
    }
  }
}

function memoryStorage() {
  const values = new Map();
  return { getItem: (key) => values.get(key) ?? null, setItem: (key, value) => values.set(key, value) };
}
const data = places[0];
const response = (record = data, version = 'content-a') => new Response(JSON.stringify({ version, record }), { status: 200 });
const storage = memoryStorage();
let calls = 0, now = 1000;
const fetcher = async () => { calls++; return response(); };
const store = new RecordStore('content-a', { storage, fetcher, now: () => now, ttl: 100 });
const [first, duplicate] = await Promise.all([store.load(data.id), store.load(data.id)]);
assert.equal(calls, 1, 'Concurrent visits and hover prefetches share one request.');
assert.equal(first.source, 'network');
assert.equal(duplicate.record.id, data.id);
assert.equal((await store.load(data.id)).source, 'memory');
const reloadedPage = new RecordStore('content-a', { storage, fetcher, now: () => now, ttl: 100 });
assert.equal((await reloadedPage.load(data.id)).source, 'session');
assert.equal(calls, 1, 'A page reload can reuse a still-fresh session entry.');
now += 101;
assert.equal((await store.load(data.id)).source, 'network');
assert.equal(calls, 2, 'Expired records are requested again.');
const newBuild = new RecordStore('content-b', { storage, fetcher: async () => response(data, 'content-b'), now: () => now });
assert.equal((await newBuild.load(data.id)).source, 'network', 'A content fingerprint isolates old build caches.');

let valid = false, attempts = 0;
const failing = new RecordStore('content-a', { fetcher: async () => { attempts++; return valid ? response() : response({ ...data, id: 'wrong-room' }); } });
await assert.rejects(failing.load(data.id));
valid = true;
assert.equal((await failing.load(data.id)).record.id, data.id);
assert.equal(attempts, 2, 'A failed response must not poison retries.');
const blockedStorage = new RecordStore('content-a', { fetcher, storage: { getItem() { throw new Error('disabled'); }, setItem() { throw new Error('disabled'); } } });
assert.equal((await blockedStorage.load(data.id)).source, 'network', 'Storage restrictions do not prevent a visit.');

const queued = [], requestOptions = [];
const racing = new RecordStore('content-a', { fetcher: (_url, options) => { requestOptions.push(options); return new Promise((resolve) => queued.push(resolve)); } });
const oldPrefetch = racing.load(data.id);
const refresh = racing.load(data.id, true);
queued[1](response({ ...data, name: 'The refreshed room' }));
await refresh;
queued[0](response({ ...data, name: 'The stale room' }));
await oldPrefetch;
assert.equal((await racing.load(data.id)).record.name, 'The refreshed room', 'A late prefetch cannot overwrite a newer refresh.');
assert.equal(requestOptions[1].cache, 'reload', 'Refresh bypasses the browser HTTP cache.');
assert.ok(requestOptions[0].signal instanceof AbortSignal, 'Requests have a bounded timeout.');

console.log('City tests passed: fourteen sites, street routing, continuous movement, request deduplication, memory/session cache, TTL, content invalidation, retry, blocked storage and refresh races.');
