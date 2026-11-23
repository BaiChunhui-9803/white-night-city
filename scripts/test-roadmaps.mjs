import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempDisposableSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { createRoadmap, deleteRoadmap, duplicateRoadmap, listRoadmaps, readRoadmap, readRoadmapImage,
  roadmapHistory, roadmapVersion, saveRoadmap, storeRoadmapImage, RoadmapConflict } from '../src/studio/roadmap-store.ts';
import { locateRoadmapNode } from '../src/data/roadmaps.ts';
import { alignRoadmapNodes, decodeRoadmapNode, duplicateRoadmapNode, encodeRoadmapNode, formatRoadmapTable, parseRoadmapTable,
  resizeRoadmapNode, roadmapNodeSize } from '../src/data/roadmap-diagram.ts';
import { connectionGuides, edgeLabelPosition, edgeRoute, nearestAnchor, snapConnection } from '../src/data/roadmap-geometry.ts';

const root = resolve(tmpdir());
using fixture = mkdtempDisposableSync(join(root, 'wnc-roadmaps-'));
assert.ok(fixture.path.startsWith(root + sep));
process.env.WNC_CONTENT_DIR = fixture.path;

const first = createRoadmap();
assert.equal(first.revision, 1);
assert.equal(readRoadmap(first.id).document.title, '');
const source = { id: randomUUID(), kind: 'motivation', title: '为何分析离线与在线差异', text: '', x: 12, y: 48 };
const target = { id: randomUUID(), kind: 'science', title: '表达与利用的关系', text: '', x: 303, y: 48 };
const second = saveRoadmap(first.id, 1, { ...first.document, title: '宏动作', category: '论文', tags: ['GP', 'GP'], nodes: [source, target] });
assert.deepEqual(second.document.tags, ['GP']);
assert.equal(second.document.nodes[0].text, '');
const edge = { id: randomUUID(), from: source.id, to: target.id, label: '需要验证' };
const external = { id: randomUUID(), kind: 'panel', repository: 'BaiChunhui-9803/hex-research-platform', panel: 'project-site', title: 'HEX Research Games' };
const qa = { id: randomUUID(), kind: 'qa', conversation: randomUUID(), turn: randomUUID(), at: Date.now(), title: '关键科学问题' };
const draft = { ...second.document, nodes: [{ ...source, text: '观察待补', x: 38 }, target], edges: [edge], resources: [external, qa] };
assert.equal(saveRoadmap(first.id, 2, draft).revision, 3);
assert.equal(saveRoadmap(first.id, 2, draft).revision, 3, 'Retry with an identical body');
assert.throws(() => saveRoadmap(first.id, 2, { ...draft, title: 'Older tab' }), RoadmapConflict);
assert.throws(() => saveRoadmap(first.id, 3, { ...draft, nodes: [source] }), /two distinct/);
assert.equal(readRoadmap(first.id).document.resources[1].turn, qa.turn);
assert.equal(listRoadmaps()[0].category, '论文');
assert.deepEqual(roadmapHistory(first.id, source.id, 0).revisions.map(({ revision }) => revision), [3, 2]);
assert.deepEqual(roadmapHistory(first.id, target.id, 0).revisions.map(({ revision }) => revision), [3, 2]);
assert.equal(roadmapVersion(first.id, 2).document.nodes[0].x, 12);
assert.equal(roadmapVersion(first.id, 2).document.edges.length, 0);
assert.equal(createRoadmap(draft).document.nodes[0].text, '观察待补');

const module = { ...source, kind: 'module', title: '宏动作模块' };
const encoder = { ...target, id: randomUUID(), kind: 'module', title: '编码模块' };
const observation = { ...source, id: randomUUID(), title: '输入观测' };
const decision = { ...target, id: randomUUID(), title: '动作输出' };
const innerLink = { id: randomUUID(), from: encoder.id, to: decision.id, label: '传给策略' };
const nested = createRoadmap({ ...first.document, nodes: [module], edges: [] });
const withExpansion = { ...nested.document, nodes: [{ ...module, subdiagram: {
  nodes: [{ ...encoder, subdiagram: { nodes: [observation], edges: [] } }, decision], edges: [innerLink],
} }] };
const versionTwo = saveRoadmap(nested.id, 1, withExpansion);
assert.equal(versionTwo.revision, 2);
const edited = readRoadmap(nested.id).document;
const inner = locateRoadmapNode(edited, observation.id);
assert.deepEqual(inner.ancestors.map(({ id }) => id), [module.id, encoder.id]);
assert.equal(saveRoadmap(nested.id, 2, edited).revision, 2, 'An unchanged nested graph does not add a revision');
inner.node.text = '待验证的输入维度';
assert.equal(saveRoadmap(nested.id, 2, edited).revision, 3);
assert.deepEqual(roadmapHistory(nested.id, observation.id, 0).revisions.map(({ revision }) => revision), [3, 2]);
assert.deepEqual(roadmapHistory(nested.id, encoder.id, 0).revisions.map(({ revision }) => revision), [3, 2]);
assert.deepEqual(roadmapHistory(nested.id, module.id, 0).revisions.map(({ revision }) => revision), [3, 2, 1]);
assert.equal(roadmapVersion(nested.id, 1).document.nodes[0].subdiagram, undefined);
assert.equal(locateRoadmapNode(roadmapVersion(nested.id, 2).document, observation.id).node.text, '');
assert.throws(() => saveRoadmap(nested.id, 3, { ...edited, edges: [{ ...innerLink, from: module.id }] }), /same diagram/);
assert.throws(() => saveRoadmap(nested.id, 3, { ...edited, nodes: [...edited.nodes, decision] }), /duplicate node IDs/);

const method = { ...source, id: randomUUID(), kind: 'method', title: '状态编码', text: '观测 → 向量', color: '#E891A2' };
const appearance = createRoadmap({ ...first.document, nodes: [method, target] });
assert.equal(appearance.document.nodes[0].kind, 'method');
assert.equal(appearance.document.nodes[0].color, '#e891a2');
assert.equal(appearance.document.nodes[1].color, undefined);
const defaults = readRoadmap(appearance.id).document;
delete defaults.nodes[0].color;
assert.equal(saveRoadmap(appearance.id, 1, defaults).document.nodes[0].color, undefined);
assert.equal(roadmapVersion(appearance.id, 1).document.nodes[0].color, '#e891a2');
assert.ok(roadmapHistory(appearance.id, method.id, 0).revisions[0].changes.some((line) => line.startsWith('Changed color')));
const invalidColor = { ...defaults, nodes: [{ ...method, color: 'blue' }, target] };
assert.throws(() => saveRoadmap(appearance.id, 2, invalidColor), /valid node color/);
const copied = decodeRoadmapNode(encodeRoadmapNode(versionTwo.document.nodes[0]));
const pasted = duplicateRoadmapNode(copied, { x: 42, y: 56 }, randomUUID);
assert.notEqual(pasted.id, copied.id);
assert.equal(pasted.x, 42);
assert.equal(pasted.y, 56);
assert.equal(pasted.subdiagram.nodes[0].subdiagram.nodes[0].title, observation.title);
assert.notEqual(pasted.subdiagram.nodes[0].subdiagram.nodes[0].id, observation.id);
assert.notEqual(pasted.subdiagram.edges[0].id, innerLink.id);
assert.equal(pasted.subdiagram.edges[0].from, pasted.subdiagram.nodes[0].id);
assert.equal(pasted.subdiagram.edges[0].to, pasted.subdiagram.nodes[1].id);
assert.equal(decodeRoadmapNode(encodeRoadmapNode({ ...copied, color: 'blue' })), undefined);
assert.equal(decodeRoadmapNode('ordinary text'), undefined);
assert.equal(createRoadmap({ ...first.document, nodes: [copied, pasted] }).document.nodes.length, 2);

const free = createRoadmap({ ...first.document, nodes: [copied], grid: { size: 24, snap: false } });
assert.deepEqual(roadmapNodeSize(free.document.nodes[0]), { width: 205, height: 90 });
assert.equal(free.document.nodes[0].x, copied.x);
const aligned = saveRoadmap(free.id, 1, { ...free.document, grid: { size: 24, snap: true } });
const boxes = [aligned.document.nodes[0], ...aligned.document.nodes[0].subdiagram.nodes];
for (const node of boxes) {
  const { width, height } = roadmapNodeSize(node);
  assert.ok([node.x, node.y, width, height].every((value) => value % 24 === 0));
}
assert.equal(saveRoadmap(free.id, aligned.revision, aligned.document).revision, aligned.revision);
const resized = structuredClone(aligned.document);
resizeRoadmapNode(resized.nodes[0], 287, 110, resized.grid);
assert.deepEqual(roadmapNodeSize(saveRoadmap(free.id, 2, resized).document.nodes[0]), { width: 288, height: 120 });
assert.ok(roadmapHistory(free.id, copied.id, 0).revisions[0].changes.some((line) => line.startsWith('Resized')));
assert.deepEqual(roadmapNodeSize(roadmapVersion(free.id, 1).document.nodes[0]), { width: 205, height: 90 });
assert.throws(() => saveRoadmap(free.id, 3, { ...resized, grid: { size: 0, snap: true } }), /Choose a grid size/);

const compactGrid = { size: 12, snap: true };
const compact = { ...source, x: 24, y: 24 };
resizeRoadmapNode(compact, 204, 10, compactGrid);
assert.equal(roadmapNodeSize(compact).height, 24);
const compactRecord = createRoadmap({ ...first.document, grid: compactGrid, nodes: [compact] });
assert.equal(readRoadmap(compactRecord.id).document.nodes[0].height, 24);
assert.equal(decodeRoadmapNode(encodeRoadmapNode(compact)).height, 24);
const moved = saveRoadmap(compactRecord.id, 1, { ...compactRecord.document, nodes: [{ ...compact, x: -38, y: -54 }] });
assert.deepEqual([moved.document.nodes[0].x, moved.document.nodes[0].y], [-36, -48]);
assert.equal(readRoadmap(compactRecord.id).document.nodes[0].x, -36);
assert.equal(decodeRoadmapNode(encodeRoadmapNode(moved.document.nodes[0])).y, -48);
resizeRoadmapNode(compact, 204, 10, { size: 24, snap: true });
assert.equal(compact.height, 48);
const legacyGrid = createRoadmap({ ...first.document, grid: { size: 64, snap: true }, nodes: [{ ...source, height: 64 }] });
assert.equal(saveRoadmap(legacyGrid.id, 1, { ...legacyGrid.document, title: 'Revised' }).document.nodes[0].height, 64);

const a = { x: 0, y: 0, width: 204, height: 96 }, b = { ...a, x: 300 };
const straight = edgeRoute(a, b);
assert.deepEqual(straight.points, [{ x: 204, y: 48 }, { x: 300, y: 48 }]);
assert.deepEqual(straight.arrows[0].points[1], { x: 300, y: 48 });
assert.ok(straight.arrows[0].points[0].x < 300);
const reverse = edgeRoute(b, a);
assert.deepEqual(reverse.arrows[0].points[1], { x: 204, y: 48 });
assert.ok(reverse.arrows[0].points[0].x > 204);
const near = { ...b, x: 228 };
const short = edgeRoute(a, near);
assert.deepEqual(short.points, [{ x: 204, y: 48 }, { x: 228, y: 48 }]);
assert.ok(short.leadA.x < short.leadB.x);
const slid = edgeRoute(a, near, { bends: [{ ...short.leadA, y: 60 }, { ...short.leadB, y: 60 }] });
assert.deepEqual(slid.points.filter(({ y }) => y === 60), [{ x: 212, y: 60 }, { x: 220, y: 60 }]);
const touching = edgeRoute(a, { ...b, x: 204 });
assert.ok(touching.points.some(({ y }) => y < a.y));
assert.equal(touching.toAnchor.side, 'top');
const vertical = edgeRoute(a, { ...b, x: 0, y: -240 });
assert.equal(vertical.toAnchor.side, 'bottom');
assert.ok(vertical.arrows[0].points[0].y > vertical.arrows[0].points[1].y);
const connector = { ...edge, fromAnchor: { side: 'right', offset: .2 }, toAnchor: { side: 'top', offset: .8 },
  bends: [{ x: 249.25, y: -32.75 }], startArrow: 'circle', endArrow: 'diamond' };
const manual = edgeRoute(a, b, connector);
assert.ok(Math.abs(manual.points.at(-1).x - 463.2) < 1e-7);
assert.equal(manual.points.at(-1).y, 0);
assert.ok(manual.arrows[0].radius > 0);
assert.deepEqual(manual.arrows[1].points[0], manual.points.at(-1));
assert.ok(manual.arrows[1].points[2].y < 0);
assert.deepEqual(nearestAnchor({ ...a, height: 24 }, { x: 204, y: 12 }, 9), { side: 'right', offset: .5 });
assert.deepEqual(nearestAnchor({ ...a, height: 36 }, { x: 204, y: 13 }, 7), { side: 'right', offset: 1 / 3 });
const clearLabel = edgeLabelPosition(straight.points, { x: 296, y: 48 }, 60, [a, b]);
assert.ok(clearLabel.x + 30 <= b.x);

const guides = connectionGuides([{ x: 0, y: 72, width: 120, height: 36 }],
  [[{ x: 543, y: 24 }, { x: 543, y: 60 }]], []);
const acrossCenter = snapConnection({ x: 144.5, y: 89 }, { x: 276.25, y: 89 }, ['y'], compactGrid, 1, guides);
assert.deepEqual(acrossCenter.point, { x: 144.5, y: 90 });
assert.deepEqual(acrossCenter.matches, [{ axis: 'y', at: 90, start: 0, end: 276.25 }]);
const offGridBend = { x: 542.5, y: 90.25 };
assert.deepEqual(snapConnection(offGridBend, offGridBend, ['x', 'y'], compactGrid, 2, guides).point, { x: 543, y: 90 });
assert.deepEqual(snapConnection(offGridBend, offGridBend, ['x', 'y'], compactGrid, 2).point, offGridBend);
const third = { x: 39.5, y: -10 };
assert.equal(snapConnection(third, third, ['x'], compactGrid, 1, guides).point.x, 40);
const between = { x: 310, y: -55 };
assert.deepEqual(snapConnection(between, between, ['x', 'y'], compactGrid, 1, guides).point, { x: 312, y: -60 });

const content = parseRoadmapTable('指标,结果\n"包含,逗号",2\n"换行\n单元格",3');
assert.deepEqual(content, [['指标', '结果'], ['包含,逗号', '2'], ['换行\n单元格', '3']]);
assert.deepEqual(parseRoadmapTable(formatRoadmapTable(content)), content);
const pixel = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+XZc0AAAAASUVORK5CYII=', 'base64');
const asset = storeRoadmapImage(pixel, 'result.png');
assert.equal(readRoadmapImage(asset.id).mime, 'image/png');
assert.deepEqual(Buffer.from(readRoadmapImage(asset.id).data), pixel);
const updated = createRoadmap({ ...draft, grid: compactGrid, nodes: [
  { ...source, kind: 'custom', categoryLabel: '推导', text: 'First line\nSecond line',
    style: { borderStyle: 'dashed', borderColor: '#9900AA', textColor: '#FFFFFF', background: 'transparent', fontSize: 18 },
    subdiagram: { nodes: [{ ...observation, kind: 'image', image: asset }], edges: [] }, subdiagramPosition: { x: -32, y: 117 } },
  { ...target, kind: 'table', table: content },
], edges: [connector] });
const replica = duplicateRoadmap(updated.document);
assert.notEqual(replica.id, updated.id);
assert.equal(replica.document.nodes[0].style.borderColor, '#9900aa');
assert.equal(replica.document.nodes[0].text, 'First line\nSecond line');
assert.deepEqual(replica.document.nodes[0].subdiagramPosition, { x: -36, y: 120 });
assert.equal(replica.document.nodes[0].subdiagram.nodes[0].image.id, asset.id);
assert.notEqual(replica.document.nodes[0].subdiagram.nodes[0].id, observation.id);
assert.notEqual(replica.document.edges[0].id, connector.id);
assert.equal(replica.document.edges[0].from, replica.document.nodes[0].id);
assert.deepEqual(replica.document.edges[0].bends, connector.bends);
assert.equal(replica.document.edges[0].endArrow, 'diamond');
assert.deepEqual(replica.document.nodes[1].table, content);
const regridded = { ...structuredClone(replica.document), grid: { size: 24, snap: true } };
alignRoadmapNodes(regridded.nodes, regridded.grid);
regridded.edges[0].fromAnchor.offset = 1 / 3;
saveRoadmap(replica.id, replica.revision, regridded);
const savedConnection = readRoadmap(replica.id).document.edges[0];
assert.deepEqual(savedConnection.bends, connector.bends);
assert.equal(savedConnection.fromAnchor.offset, 1 / 3);
assert.throws(() => deleteRoadmap(updated.id, 0), RoadmapConflict);
assert.equal(deleteRoadmap(updated.id, 1).deleted, updated.id);
assert.throws(() => readRoadmap(updated.id), /unavailable/);
assert.deepEqual(roadmapHistory(updated.id, null, 0).revisions, []);
assert.equal(readRoadmap(replica.id).document.nodes[0].subdiagram.nodes[0].image.id, asset.id);
console.log('Roadmap tests passed: routing, signed snap grid, nested content, styles, media, clipboard, duplication, deletion, and history.');
