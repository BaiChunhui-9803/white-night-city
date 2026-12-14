import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempDisposableSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { addTimelineEntry, readCity, readPhoto, saveBuildingLayout } from '../src/db/content.ts';
import { commitDay, commitTime, githubCommits, recentRepositoryDays, savedRepositoryCommitWindow, updateAge, updateBands, validCommit } from '../src/data/repository-activity.ts';
import { experimentPanelTimeline, fetchGithubRepositories, rankRepositoryActivity, repositoryKey, repositorySectionsFor } from '../src/data/repository-catalog.ts';
import { changeRepositorySections, readLocalRepositoryCatalog, readRepositoryCatalog, saveRepositoryBranch, saveRepositorySections } from '../src/db/repository-catalog.ts';
import { cityRepository } from '../src/db/registered-repositories.ts';
import { readLocalMergeSummary, readRepositoryStatus, runGit } from '../src/db/local-git.ts';
import { commitAndPushCheckedOutBranch, fetchRepository, pushCheckedOutBranch, syncRepositoryBranch } from '../src/studio/repository-push.ts';
import { inspectRepositoryBranches } from '../src/studio/repository-branches.ts';
import { readRepositoryGraph } from '../src/studio/repository-graph.ts';
import { githubIncludedCommits } from '../src/data/repository-branches.ts';
import { sceneHash } from '../src/data/interiors.ts';
import { setAgenda } from '../src/studio/dispatch-db.ts';
import { buildModuleReport, readModuleCatalog } from '../src/studio/module-catalog.ts';
import { moduleReportTex } from '../src/studio/module-report-export.ts';
import { buildExperimentHub } from '../src/studio/experiment-hub.ts';
import {
  computeSkillAnalytics,
  createPolishProject,
  inferPolishDocType,
  ingestPolishAnnotations,
  ingestPolishSlots,
  ingestPolishVariant,
  listPolishProjects,
  loadPolishWorkbench,
  promoteDraftToPolish,
  restorePolishRevision,
  savePolishSelections,
  togglePolishSkillVote,
  updatePolishProjectAttachments,
  updatePolishProjectDocType,
} from '../src/studio/report-polish-store.ts';
import { buildSlotMultiSkillDiff, renderKeywordHighlightsHtml, splitLatexSentences } from '../src/studio/report-polish-diff.ts';

const scratch = resolve('work');
mkdirSync(scratch, { recursive: true });
using temporary = mkdtempDisposableSync(join(scratch, 'test-city-content-'));
process.env.WNC_CONTENT_DIR = temporary.path;

const initial = readCity();
assert.equal(initial.records.length, 14);
const manuscript = initial.records.find(({ id }) => id === 'writing');
assert.equal(manuscript.district, 'research');
assert.deepEqual(manuscript.floors.map(({ slug, rooms }) => [slug, rooms.map(({ kind }) => kind)]), [
  ['planning', ['roadmaps', 'report-builder']],
  ['polishing', ['draft-workbench', 'polish-workbench']],
]);
const laboratory = initial.records.find((building) => building.id === 'projects');
const projects = laboratory.cards;
assert.deepEqual(laboratory.floors.map(({ title }) => title), ['Experiments & servers', 'Results & analysis']);
assert.deepEqual(initial.records.find(({ id }) => id === 'books').floors.map(({ title }) => title), ['Books & excerpts', 'Reading notes']);
assert.ok(initial.records.every(({ floors }) => floors.every(({ title }) => !/^(Records|Reserved floor|B\d+)/i.test(title))));
assert.deepEqual(laboratory.floors.find(({ slug }) => slug === 'records').rooms.map(({ slug, kind, stage }) => [slug, kind, stage]),
  [['archive', 'record', 'construction'], ['servers', 'experiment-console', 'construction']]);
assert.deepEqual(projects.map(({ title, href }) => ({ title, href })), [{
  title: 'HEX Research Games',
  href: 'https://baichunhui-9803.github.io/hex-research-platform/?tab=problems&problem=fusion&scenario=rush--mixed&profile=gentle&seed=28',
}]);
const activity = projects.find(({ title }) => title === 'HEX Research Games').activity;
assert.equal(activity.repository, 'BaiChunhui-9803/hex-research-platform');
assert.equal(activity.commits.length, 5);
assert.ok(activity.commits.every(validCommit));
const sampleDate = activity.commits[0].date;
const sampleTime = Date.parse(sampleDate);
assert.match(commitTime(sampleDate), /19 Nov 2026,? 10:10/);
assert.equal(commitDay('2024-12-31T16:01:00Z'), '1 Jan 2025');
for (const [index, band] of updateBands.entries()) {
  if (!Number.isFinite(band.maximum)) continue;
  assert.equal(updateAge(sampleDate, sampleTime + band.maximum).color, band.color);
  assert.equal(updateAge(sampleDate, sampleTime + band.maximum + 1).color, updateBands[index + 1].color);
}
assert.deepEqual(githubCommits([
  { sha: 'invalid' },
  ...activity.commits.slice(0, 2).reverse().map(({ sha, date, title }) =>
    ({ sha, commit: { committer: { date }, message: title + '\n\nbody' } })),
]), activity.commits.slice(0, 2));
const catalog = readRepositoryCatalog();
const panel = experimentPanelTimeline(catalog).find(({ id }) => id === 'hrl-imcbs-state-encoding');
assert.equal(panel.repository, 'BaiChunhui-9803/HRL-IMCBS');
assert.deepEqual(panel.sections, [], 'An unverified panel repository has no activity to rank.');
assert.deepEqual(saveRepositorySections(panel.repository, ['archived', 'pinned']), ['pinned', 'archived']);
assert.deepEqual(experimentPanelTimeline(readRepositoryCatalog()).find(({ id }) => id === panel.id).sections, ['pinned', 'archived']);
assert.deepEqual(saveRepositorySections(panel.repository, []), []);
assert.deepEqual(experimentPanelTimeline(readRepositoryCatalog()).find(({ id }) => id === panel.id).sections, []);
const hex = catalog.repositories.find(({ repository }) => repository === activity.repository);
assert.ok(hex);
assert.deepEqual(repositorySectionsFor(hex, catalog.sections), ['active']);
assert.deepEqual(saveRepositorySections(hex.repository, ['archived', 'pinned', 'pinned']), ['pinned', 'archived']);
assert.deepEqual(repositorySectionsFor(hex, readRepositoryCatalog().sections), ['pinned', 'archived']);
assert.equal(saveRepositorySections(hex.repository, ['invalid']), null);
assert.deepEqual(saveRepositorySections(hex.repository, []), []);
assert.deepEqual(repositorySectionsFor(readRepositoryCatalog().repositories.find(({ repository }) => repository === hex.repository), {}), ['active']);
const oldHomepage = catalog.repositories.find(({ repository }) => repository.endsWith('.github.io'));
assert.deepEqual(repositorySectionsFor(oldHomepage, catalog.sections), ['archived']);
const secondRepo = catalog.repositories.find(({ name }) => name === 'SAGE');
assert.ok(secondRepo);
assert.equal(saveRepositorySections(secondRepo.repository, ['active']), null);
saveRepositorySections(secondRepo.repository, ['archived']);
const batch = [hex.repository, secondRepo.repository];
const hexKey = hex.repository.toLowerCase();
const secondKey = secondRepo.repository.toLowerCase();
assert.deepEqual(changeRepositorySections([...batch, hexKey], ['pinned'], 'add'), {
  [hexKey]: ['pinned'], [secondKey]: ['pinned', 'archived'],
});
const beforeRejected = readRepositoryCatalog().sections;
assert.equal(changeRepositorySections([...batch, 'BaiChunhui-9803/missing-fixture'], ['active'], 'set'), null);
assert.equal(changeRepositorySections(batch, ['invalid'], 'set'), null);
assert.deepEqual(readRepositoryCatalog().sections, beforeRejected);
assert.deepEqual(changeRepositorySections(batch, ['pinned'], 'remove'), {
  [hexKey]: [], [secondKey]: ['archived'],
});
assert.deepEqual(changeRepositorySections(batch, ['archived', 'pinned'], 'set'), {
  [hexKey]: ['pinned', 'archived'], [secondKey]: ['pinned', 'archived'],
});
assert.deepEqual(repositorySectionsFor(secondRepo, readRepositoryCatalog().sections), ['pinned', 'archived']);

const observed = (name, pushedAt, extra = {}) => ({ repository: `BaiChunhui-9803/${name}`, name, description: '', pushedAt, archived: false, ...extra });
const samples = [
  observed('frequent', '2026-11-20T02:00:00Z'),
  observed('local', null, { localHead: { sha: 'a'.repeat(40), branch: 'main', committedAt: '2026-11-22T01:00:00Z',
    commitDates: ['2026-11-22T01:00:00Z'] } }),
  observed('fresh', '2026-11-22T21:00:00Z'),
  observed('historical', '2026-09-25T03:00:00Z'),
  observed('older', '2026-08-25T03:00:00Z'),
  observed('SC2BA', '2024-03-24T02:10:17Z'),
  observed('retired', '2026-11-22T22:00:00Z'),
  observed('unknown', null),
];
const sampleHistory = new Map([['baichunhui-9803/frequent', [
  '2026-11-20T01:00:00Z', '2026-11-19T00:00:00Z', '2026-11-14T23:00:00Z', '2026-10-01T00:00:00Z',
]]]);
const ranks = (sections) => rankRepositoryActivity(samples, sections, sampleHistory, Date.parse('2026-11-23T00:00:00Z'))
  .filter(({ activeRank }) => activeRank !== undefined).sort((a, b) => a.activeRank - b.activeRank).map(({ name }) => name);
assert.deepEqual(ranks({ 'baichunhui-9803/retired': ['archived'] }), ['frequent', 'local', 'fresh', 'historical', 'SC2BA']);
assert.deepEqual(ranks({ 'baichunhui-9803/retired': ['archived'], 'baichunhui-9803/local': ['pinned', 'archived'] }),
  ['frequent', 'fresh', 'historical', 'older', 'SC2BA']);
assert.deepEqual(ranks({ 'baichunhui-9803/retired': ['archived'], 'baichunhui-9803/sc2ba': ['archived'] }),
  ['frequent', 'local', 'fresh', 'historical', 'older']);
const pendingSamples = [
  observed('clean-recent', '2026-11-22T12:00:00Z'),
  observed('dirty-local', '2026-11-22T08:00:00Z', {
    work: {
      committed: { count: 2, source: 'local' },
      days: {},
      pending: { files: 18, staged: 0, unstaged: 4, untracked: 14, conflicts: 0, ahead: 2 },
      pendingUpdatedAt: '2026-11-22T23:30:00Z',
    },
  }),
];
const pendingRanked = rankRepositoryActivity(pendingSamples, {}, new Map(), Date.parse('2026-11-23T00:00:00Z'))
  .filter(({ activeRank }) => activeRank !== undefined).sort((a, b) => a.activeRank - b.activeRank).map(({ name }) => name);
assert.deepEqual(pendingRanked, ['dirty-local', 'clean-recent'], 'Local uncommitted and unpushed work boosts active ranking.');
assert.ok(experimentPanelTimeline(catalog).some(({ id }) => id === 'sc2ba-lab'));
assert.ok(experimentPanelTimeline(catalog).some(({ id }) => id === 'dyim-chrl-v2'));
const hrlHub = buildExperimentHub('hrl-imcbs-state-encoding');
const sc2baHub = buildExperimentHub('sc2ba-lab');
const dyimHub = buildExperimentHub('dyim-chrl-v2');
assert.equal(hrlHub.projectId, 'hrl-imcbs-state-encoding');
assert.ok(hrlHub.batches.length >= 2);
assert.equal(sc2baHub.projectId, 'sc2ba-lab');
assert.ok(sc2baHub.batches.length >= 6);
assert.equal(dyimHub.projectId, 'dyim-chrl-v2');
assert.equal(dyimHub.repository, 'BaiChunhui-9803/SC2BA');
assert.ok(dyimHub.batches.length >= 4);
const b06 = sc2baHub.batches.find((b) => b.code === 'B06');
assert.ok(b06 && b06.records[0]?.roadmapBoard, 'SC2BA hub exposes B06 Route A master roadmap board.');
assert.ok(b06.records[0].roadmapBoard.nodes.length >= 14);
assert.ok(b06.records[0].roadmapBoard.reportTabs.length >= 4);

const now = new Date().toISOString();
writeFileSync(join(temporary.path, 'github-registered-repositories.json'), JSON.stringify({
  checkedAt: now,
  repositories: [observed('white-night-city', now, { visibility: 'private' })],
}));
const checkout = join(temporary.path, 'city-checkout');
mkdirSync(checkout);
const git = (...args) => execFileSync('git', ['--no-optional-locks', '-C', checkout, ...args], { encoding: 'utf8', windowsHide: true }).trim();
git('init', '-q', '-b', 'main');
git('config', 'user.name', 'Repository fixture');
git('config', 'user.email', 'fixture@example.test');
git('config', 'commit.gpgSign', 'false');
git('config', 'core.autocrlf', 'false');
git('config', 'core.hooksPath', join(temporary.path, 'empty-git-hooks'));
git('remote', 'add', 'origin', 'https://github.com/' + cityRepository + '.git');
writeFileSync(join(checkout, '.gitignore'), 'ignored.txt\n');
writeFileSync(join(checkout, 'tracked file.txt'), 'initial\n');
git('add', '.gitignore', 'tracked file.txt');
git('commit', '-qm', 'First commit');
git('update-ref', 'refs/remotes/origin/main', git('rev-parse', 'HEAD'));
git('branch', '--set-upstream-to=origin/main', 'main');
writeFileSync(join(checkout, 'committed.txt'), 'second\n');
git('add', 'committed.txt');
git('commit', '-qm', 'Second commit');
git('branch', 'another-local-branch');
writeFileSync(join(checkout, 'tracked file.txt'), 'staged\n');
git('add', 'tracked file.txt');
writeFileSync(join(checkout, 'tracked file.txt'), 'edited again\n');
writeFileSync(join(checkout, 'new file.txt'), 'untracked\n');
writeFileSync(join(checkout, 'ignored.txt'), 'not a pending modification\n');
writeFileSync(join(temporary.path, 'laboratory-checkouts.json'), JSON.stringify({ [repositoryKey(cityRepository)]: checkout }));
assert.deepEqual(saveRepositorySections(cityRepository, ['pinned']), ['pinned']);
const localCatalog = await readLocalRepositoryCatalog();
const city = localCatalog.repositories.find(({ repository }) => repository === cityRepository);
assert.equal(city.pushedAt, now);
assert.deepEqual(repositorySectionsFor(city, localCatalog.sections), ['pinned', 'active']);
assert.deepEqual(city.work.committed, { count: 2, source: 'local' });
assert.equal(Object.values(city.work.days).reduce((count, day) => count + day.count, 0), 2);
assert.deepEqual(Object.values(city.work.days).flatMap(({ commits }) => commits.map(({ title }) => title)).sort(),
  ['First commit', 'Second commit']);
assert.deepEqual(city.work.pending, { files: 2, staged: 1, unstaged: 1, untracked: 1, conflicts: 0, ahead: 1 });
assert.deepEqual(city.work.checkout, { branch: 'main', files: [
  { path: 'tracked file.txt', staged: true, unstaged: true, untracked: false, conflict: false },
  { path: 'new file.txt', staged: false, unstaged: false, untracked: true, conflict: false },
] });
assert.deepEqual(city.localMerge.branches.map(({ name, current }) => ({ name, current })), [
  { name: 'another-local-branch', current: false }, { name: 'main', current: true },
]);
assert.equal(city.localMerge.base, 'main');
assert.deepEqual(city.localMerge.unmerged, []);
assert.ok(!readRepositoryCatalog().repositories.some(({ repository }) => repository === cityRepository));
assert.ok(!Object.hasOwn(readRepositoryCatalog().sections, repositoryKey(cityRepository)));
assert.equal(readRepositoryCatalog().workPeriod, undefined);
assert.ok(readRepositoryCatalog().repositories.every(({ work }) => !work));

const bare = join(temporary.path, 'push-destination.git');
await runGit(['init', '--bare', '-q', bare]);
const remoteUrl = 'https://github.com/' + cityRepository + '.git';
const bareUrl = pathToFileURL(bare).href;
git('push', '-q', bareUrl, 'refs/remotes/origin/main:refs/heads/main');
let sent = 0;
const pushThroughFixture = async (args, input, timeout) => {
  const command = args[2];
  if (command === 'ls-remote') {
    assert.ok(args.includes(remoteUrl));
    return runGit(args.map((value) => value === remoteUrl ? bareUrl : value), input, timeout);
  }
  if (command !== 'push' && command !== 'fetch') return runGit(args, input, timeout);
  const redirect = ['-c', `url.${bareUrl}.insteadOf=${remoteUrl}`];
  const pushOption = command === 'push' ? ['--push'] : [];
  const destination = await runGit([...redirect, '-C', checkout, 'remote', 'get-url', ...pushOption, '--all', 'origin']);
  assert.equal(destination.trim(), bareUrl, 'The test ' + command + ' uses the temporary bare repository.');
  if (command === 'push') sent++;
  return runGit([...redirect, ...args], input, timeout);
};
const localChanges = git('status', '--porcelain=v2', '-z');
const pushed = await pushCheckedOutBranch(cityRepository, checkout, 'main', pushThroughFixture);
assert.deepEqual({ branch: pushed.branch, target: pushed.target, updated: pushed.updated, verified: pushed.verified },
  { branch: 'main', target: 'origin/main', updated: true, verified: true });
assert.equal((await runGit(['-C', bare, 'rev-parse', 'refs/heads/main'])).trim(), git('rev-parse', 'HEAD'));
assert.equal(pushed.remoteBranch.head, git('rev-parse', 'HEAD'));
assert.equal(pushed.remoteBranch.ahead, 0);
assert.equal((await readRepositoryStatus(checkout)).workingTree.ahead, 0);
assert.equal(git('status', '--porcelain=v2', '-z'), localChanges);
const current = await pushCheckedOutBranch(cityRepository, checkout, 'main', pushThroughFixture);
assert.equal(current.updated, false);
assert.equal(current.verified, true);
const unconfirmed = await pushCheckedOutBranch(cityRepository, checkout, 'main', (args, input, timeout) =>
  args[2] === 'ls-remote' ? Promise.resolve('') : pushThroughFixture(args, input, timeout));
assert.equal(unconfirmed.verified, false);
saveRepositoryBranch(cityRepository, pushed.remoteBranch, true);
saveRepositoryBranch(cityRepository, current.remoteBranch);
const pushedCity = (await readLocalRepositoryCatalog()).repositories.find(({ repository }) => repository === cityRepository);
assert.ok(Date.parse(pushedCity.pushedAt) > Date.parse(city.pushedAt));
assert.equal(pushedCity.pushedAt, new Date(pushed.remoteBranch.checkedAt).toISOString());
assert.equal(pushedCity.remoteBranch.head, git('rev-parse', 'HEAD'));
assert.equal(pushedCity.work.pending.ahead, 0);
assert.equal(readRepositoryCatalog().repositories.some(({ repository }) => repository === cityRepository), false);
const remoteCommit = git('commit-tree', git('rev-parse', 'HEAD^{tree}'), '-p', 'HEAD', '-m', 'Remote-only commit');
git('push', '-q', bareUrl, remoteCommit + ':refs/heads/main');
await assert.rejects(pushCheckedOutBranch(cityRepository, checkout, 'main', pushThroughFixture), /remote branch has newer commits/);
assert.equal((await runGit(['-C', bare, 'rev-parse', 'refs/heads/main'])).trim(), remoteCommit);
git('switch', '-qc', 'next/work');
await assert.rejects(pushCheckedOutBranch(cityRepository, checkout, 'main', pushThroughFixture), /checked-out branch changed/);
const first = await pushCheckedOutBranch(cityRepository, checkout, 'next/work', pushThroughFixture);
assert.deepEqual({ branch: first.branch, target: first.target, updated: first.updated, verified: first.verified },
  { branch: 'next/work', target: 'origin/next/work', updated: true, verified: true });
assert.equal((await readRepositoryStatus(checkout)).summary.upstream, 'origin/next/work');
git('remote', 'set-url', '--push', 'origin', 'https://github.com/BaiChunhui-9803/different.git');
await assert.rejects(pushCheckedOutBranch(cityRepository, checkout, 'next/work', pushThroughFixture), /push destination does not match/);
assert.equal(sent, 5);

await runGit(['-C', bare, 'symbolic-ref', 'HEAD', 'refs/heads/main']);
const localOnly = git('commit-tree', git('rev-parse', 'HEAD^{tree}'), '-p', 'refs/heads/main~1', '-m', 'Local branch commit');
git('update-ref', 'refs/heads/local-design', localOnly);
git('push', '-q', bareUrl, remoteCommit + ':refs/heads/github-only');
const branches = await inspectRepositoryBranches({ repository: cityRepository }, checkout, pushThroughFixture);
assert.deepEqual(branches.base, { source: 'github', name: 'main', sha: remoteCommit });
assert.deepEqual(branches.localBase, { source: 'local', name: 'main', sha: git('rev-parse', 'refs/heads/main') });
assert.equal(branches.branches[0].name, 'next/work');
assert.equal(branches.branches[0].current, true);
assert.equal(branches.branches[0].upstream, 'origin/next/work');
assert.deepEqual(branches.branches[0].github.difference, { ahead: 0, behind: 1 });
const mainBranch = branches.branches.find(({ name }) => name === 'main');
assert.deepEqual(mainBranch.local.difference, { ahead: 0, behind: 0 });
assert.deepEqual(mainBranch.github.difference, { ahead: 0, behind: 0 });
const feature = branches.branches.find(({ name }) => name === 'local-design');
assert.deepEqual(feature.local.difference, { ahead: 1, behind: 1 });
assert.equal(feature.local.fork, git('rev-parse', 'refs/heads/main~1'));
assert.equal(feature.github, undefined);
const remoteOnly = branches.branches.find(({ name }) => name === 'github-only');
assert.equal(remoteOnly.local, undefined);
assert.equal(remoteOnly.github.sha, remoteCommit);
const offline = await inspectRepositoryBranches({ repository: cityRepository }, checkout, (args, input, timeout) =>
  args[2] === 'ls-remote' ? Promise.reject(new Error('Unavailable in fixture')) : pushThroughFixture(args, input, timeout));
assert.equal(offline.githubAvailable, false);
assert.equal(offline.base.source, 'local');
assert.deepEqual(offline.branches.find(({ name }) => name === 'local-design').local.difference, { ahead: 1, behind: 1 });
const fixtureGit = (args) => runGit(['-C', checkout, ...args]);
const unmerged = await readLocalMergeSummary(fixtureGit);
assert.equal(unmerged.base, 'main');
assert.deepEqual(unmerged.unmerged, ['local-design']);
assert.ok(Number.isFinite(Date.parse(unmerged.branches.find(({ name }) => name === 'local-design').committedAt)));
const joined = git('commit-tree', git('rev-parse', 'refs/heads/main^{tree}'), '-p', 'refs/heads/main', '-p', 'refs/heads/local-design', '-m', 'Merge local design');
git('update-ref', 'refs/heads/main', joined);
assert.deepEqual((await readLocalMergeSummary(fixtureGit)).unmerged, []);
const shallow = await readLocalMergeSummary((args) => args[0] === 'rev-parse' ? Promise.resolve('true') : fixtureGit(args));
assert.equal(shallow.unmerged, null);
assert.equal(shallow.branches.length, unmerged.branches.length);

git('remote', 'set-url', '--push', 'origin', remoteUrl);
const previousTip = git('rev-parse', 'HEAD');
const combined = await commitAndPushCheckedOutBranch(cityRepository, checkout, 'next/work', pushThroughFixture);
assert.equal(combined.target, 'origin/next/work');
assert.equal(combined.updated, true);
assert.equal(combined.verified, true);
assert.deepEqual(combined.createdCommit, { sha: git('rev-parse', 'HEAD'), files: 2 });
assert.equal(git('rev-parse', 'HEAD^'), previousTip);
const remoteGit = (...args) => runGit(['-C', bare, ...args]).then((value) => value.trim());
assert.equal(await remoteGit('rev-parse', 'refs/heads/next/work'), combined.createdCommit.sha);
assert.equal(await remoteGit('rev-parse', 'refs/heads/main'), remoteCommit);
assert.equal(await remoteGit('show', 'refs/heads/next/work:tracked file.txt'), 'edited again');
assert.equal(await remoteGit('show', 'refs/heads/next/work:new file.txt'), 'untracked');
assert.equal(await remoteGit('ls-tree', '--name-only', 'refs/heads/next/work', 'ignored.txt'), '');
assert.equal((await readRepositoryStatus(checkout)).workingTree.files, 0);
saveRepositoryBranch(cityRepository, combined.remoteBranch, true);
const refreshed = (await readLocalRepositoryCatalog()).repositories.find(({ repository }) => repository === cityRepository);
assert.equal(refreshed.remoteBranch.head, combined.createdCommit.sha);
assert.equal(refreshed.work.pending.files, 0);
assert.equal(refreshed.work.pending.ahead, 0);

writeFileSync(join(checkout, 'tracked file.txt'), 'preserve while retrying\n');
const beforeRetry = git('rev-parse', 'HEAD');
await assert.rejects(commitAndPushCheckedOutBranch(cityRepository, checkout, 'next/work', (args, input, timeout) =>
  args[2] === 'commit' ? Promise.reject(new Error('pre-commit hook failed')) : pushThroughFixture(args, input, timeout)),
  /could not create a commit/);
assert.equal(git('rev-parse', 'HEAD'), beforeRetry);
assert.equal((await readRepositoryStatus(checkout)).workingTree.staged, 1);
await assert.rejects(commitAndPushCheckedOutBranch(cityRepository, checkout, 'next/work', (args, input, timeout) =>
  args[2] === 'push' ? Promise.reject(new Error('authentication failed')) : pushThroughFixture(args, input, timeout)),
  (error) => error.reply?.createdCommit?.sha === git('rev-parse', 'HEAD') && error.reply.remoteBranch.head === beforeRetry);
const retryTip = git('rev-parse', 'HEAD');
assert.notEqual(retryTip, beforeRetry);
assert.equal(await remoteGit('rev-parse', 'refs/heads/next/work'), beforeRetry);
assert.equal((await readRepositoryStatus(checkout)).workingTree.ahead, 1);
const retried = await commitAndPushCheckedOutBranch(cityRepository, checkout, 'next/work', pushThroughFixture);
assert.equal(retried.createdCommit, undefined);
assert.equal(retried.verified, true);
assert.equal(await remoteGit('rev-parse', 'refs/heads/next/work'), retryTip);
assert.equal(git('rev-parse', 'HEAD'), retryTip);

const localMain = git('rev-parse', 'refs/heads/main');
const mergedOnGitHub = git('commit-tree', git('rev-parse', 'HEAD^{tree}'),
  '-p', remoteCommit, '-p', localMain, '-p', retryTip, '-m', 'Merge published branch');
git('push', '-q', bareUrl, mergedOnGitHub + ':refs/heads/main');
const afterMerge = await inspectRepositoryBranches({ repository: cityRepository }, checkout, pushThroughFixture);
const mergedBranch = afterMerge.branches.find(({ name }) => name === 'next/work');
assert.equal(afterMerge.localBaseDifference.ahead, 0);
assert.ok(afterMerge.localBaseDifference.behind > 0);
assert.ok(mergedBranch.local.difference.ahead > 0);
assert.equal(mergedBranch.github.difference.ahead, 0);
assert.equal(mergedBranch.localIncludedOnGitHub, true);
assert.ok(githubIncludedCommits(afterMerge).has(retryTip));
const unchangedLocal = await readLocalMergeSummary(fixtureGit);
assert.ok(unchangedLocal.unmerged.includes('next/work'));
assert.equal(unchangedLocal.branches.find(({ name }) => name === 'next/work').sha, retryTip);
assert.equal(git('rev-parse', 'refs/heads/main'), localMain);

const unpublished = git('commit-tree', git('rev-parse', 'HEAD^{tree}'), '-p', retryTip, '-m', 'Follow-up work');
git('update-ref', 'refs/heads/next/work', unpublished);
const newerLocal = await inspectRepositoryBranches({ repository: cityRepository }, checkout, pushThroughFixture);
assert.ok(githubIncludedCommits(newerLocal).has(retryTip));
assert.ok(!githubIncludedCommits(newerLocal).has(unpublished));
git('update-ref', 'refs/heads/next/work', retryTip);
git('push', '-q', bareUrl, '--delete', 'next/work');
const afterDelete = await inspectRepositoryBranches({ repository: cityRepository }, checkout, pushThroughFixture);
assert.equal(afterDelete.branches.find(({ name }) => name === 'next/work').github, undefined);
assert.ok(githubIncludedCommits(afterDelete).has(retryTip));

const mergeMarker = git('rev-parse', '--path-format=absolute', '--git-path', 'MERGE_HEAD');
writeFileSync(mergeMarker, joined + '\n');
try {
  await assert.rejects(commitAndPushCheckedOutBranch(cityRepository, checkout, 'next/work', pushThroughFixture), /in-progress Git operation/);
} finally { unlinkSync(mergeMarker); }

await fetchRepository(cityRepository, pushThroughFixture);
assert.equal(git('rev-parse', 'HEAD'), retryTip);
assert.equal(git('rev-parse', 'refs/heads/main'), localMain);
assert.equal(git('rev-parse', 'refs/remotes/origin/main'), mergedOnGitHub);
await assert.rejects(commitAndPushCheckedOutBranch(cityRepository, checkout, 'next/work', pushThroughFixture), /tracked branch .* is gone/);
assert.equal(await remoteGit('for-each-ref', 'refs/heads/next/work'), '');

git('tag', '-am', 'Remote merge tag', 'remote-merge', mergedOnGitHub);
const historyGraph = await readRepositoryGraph(cityRepository);
assert.equal(historyGraph.base, mergedOnGitHub);
assert.equal(historyGraph.shallow, false);
const mergeIndex = historyGraph.commits.findIndex(({ sha }) => sha === mergedOnGitHub);
assert.ok(mergeIndex >= 0);
const mergeCommit = historyGraph.commits[mergeIndex];
assert.deepEqual(mergeCommit.parents, [remoteCommit, localMain, retryTip]);
assert.ok(mergeCommit.parents.every((id) => historyGraph.commits.findIndex(({ sha }) => sha === id) > mergeIndex));
assert.ok(mergeCommit.refs.some(({ kind, name }) => kind === 'remote' && name === 'origin/main'));
assert.ok(mergeCommit.refs.some(({ kind, name }) => kind === 'tag' && name === 'remote-merge'));
assert.ok(historyGraph.commits.find(({ sha }) => sha === localMain).refs.some(({ kind, name }) => kind === 'local' && name === 'main'));
const headRefs = historyGraph.commits.find(({ sha }) => sha === retryTip).refs;
assert.ok(headRefs.some(({ kind, name }) => kind === 'head' && name === 'HEAD → next/work'));
assert.ok(!headRefs.some(({ name }) => name === 'origin/next/work'));
const shortGraph = await readRepositoryGraph(cityRepository, 1);
assert.equal(shortGraph.hasMore, true);
assert.deepEqual(shortGraph.commits, historyGraph.commits.slice(0, 1));

git('switch', '-q', 'main');
writeFileSync(join(checkout, 'local notes.txt'), 'keep this after syncing\n');
const behind = Number(git('rev-list', '--count', localMain + '..' + mergedOnGitHub));
const synced = await commitAndPushCheckedOutBranch(cityRepository, checkout, 'main', pushThroughFixture);
assert.equal(synced.fastForwarded, behind);
assert.equal(git('rev-parse', 'HEAD^'), mergedOnGitHub);
assert.equal(synced.verified, true);
assert.equal(await remoteGit('rev-parse', 'refs/heads/main'), synced.createdCommit.sha);
assert.equal(await remoteGit('show', 'refs/heads/main:local notes.txt'), 'keep this after syncing');

git('switch', '-qc', 'remote-fixture');
writeFileSync(join(checkout, 'tracked file.txt'), 'edited on remote\n');
git('add', 'tracked file.txt');
git('commit', '-qm', 'Remote edit');
const remoteEdit = git('rev-parse', 'HEAD');
git('push', '-q', bareUrl, remoteEdit + ':refs/heads/main');
git('switch', '-q', 'main');
writeFileSync(join(checkout, 'tracked file.txt'), 'local edit to preserve\n');
const beforeOverlap = git('diff', '--', 'tracked file.txt');
await assert.rejects(commitAndPushCheckedOutBranch(cityRepository, checkout, 'main', pushThroughFixture), /overlap the remote update/);
await assert.rejects(syncRepositoryBranch(cityRepository, 'main', pushThroughFixture), /overlap the remote update/);
assert.equal(git('rev-parse', 'HEAD'), synced.createdCommit.sha);
assert.equal(git('diff', '--', 'tracked file.txt'), beforeOverlap);
assert.equal(git('diff', '--cached', '--name-only'), '');

git('add', 'tracked file.txt');
git('commit', '-qm', 'Divergent local edit');
const diverged = git('rev-parse', 'HEAD');
writeFileSync(join(checkout, 'uncommitted.txt'), 'still untracked\n');
await assert.rejects(commitAndPushCheckedOutBranch(cityRepository, checkout, 'main', pushThroughFixture), /has diverged.*1 ahead, 1 behind/);
assert.equal(git('rev-parse', 'HEAD'), diverged);
assert.equal(git('status', '--short'), '?? uncommitted.txt');
assert.equal(await remoteGit('rev-parse', 'refs/heads/main'), remoteEdit);

const sentBeforeSync = sent;
await assert.rejects(syncRepositoryBranch(cityRepository, 'main', pushThroughFixture), /has diverged.*1 ahead, 1 behind/);
assert.equal(git('rev-parse', 'HEAD'), diverged);
git('branch', '--track', 'update-target', 'origin/main');
git('update-ref', 'refs/heads/update-target', synced.createdCommit.sha);
const pendingSync = (await readLocalMergeSummary(fixtureGit)).branches.find(({ name }) => name === 'update-target');
assert.equal(pendingSync.upstream, 'origin/main');
assert.equal(pendingSync.upstreamFastForward, true);

const linkedCheckout = join(temporary.path, 'linked-sync-checkout');
git('worktree', 'add', '-q', linkedCheckout, 'update-target');
try {
  await assert.rejects(syncRepositoryBranch(cityRepository, 'update-target', pushThroughFixture), /checked out in another worktree/);
  assert.equal(git('rev-parse', 'refs/heads/update-target'), synced.createdCommit.sha);
} finally { git('worktree', 'remove', linkedCheckout); }

const updatedLocal = await syncRepositoryBranch(cityRepository, 'update-target', pushThroughFixture);
assert.deepEqual({ head: updatedLocal.head, target: updatedLocal.target, behind: updatedLocal.fastForwarded },
  { head: remoteEdit, target: 'origin/main', behind: 1 });
assert.equal(git('rev-parse', 'refs/heads/update-target'), remoteEdit);
assert.equal(git('symbolic-ref', '--short', 'HEAD'), 'main');
assert.equal(git('rev-parse', 'HEAD'), diverged);
assert.equal(git('status', '--short'), '?? uncommitted.txt');
const currentSync = await syncRepositoryBranch(cityRepository, 'update-target', pushThroughFixture);
assert.equal(currentSync.fastForwarded, 0);
const updatedSummary = currentSync.catalog.repositories.find(({ repository }) => repository === cityRepository).localMerge;
assert.equal(updatedSummary.branches.find(({ name }) => name === 'update-target').upstreamFastForward, false);

git('switch', '-q', 'update-target');
const nextRemote = git('commit-tree', 'HEAD^{tree}', '-p', remoteEdit, '-m', 'Later remote update');
git('push', '-q', bareUrl, nextRemote + ':refs/heads/main');
const syncedCurrent = await syncRepositoryBranch(cityRepository, 'update-target', pushThroughFixture);
assert.equal(syncedCurrent.fastForwarded, 1);
assert.equal(git('rev-parse', 'HEAD'), nextRemote);
assert.equal(git('status', '--short'), '?? uncommitted.txt');
assert.equal(sent, sentBeforeSync);

const beginning = Date.parse('2026-11-16T00:00:00+08:00'), end = Date.parse('2026-11-23T23:59:59+08:00');
const pushedAt = '2026-11-23T00:00:00Z';
const cached = { commits: [], pushedAt, checkedAt: end, stale: false,
  commitDates: ['2026-11-15T15:59:59Z', '2026-11-15T16:00:00Z', pushedAt, '2026-11-23T16:00:00Z'] };
const savedWeek = savedRepositoryCommitWindow(cached, pushedAt, beginning, end, false);
assert.deepEqual(savedWeek.committed, { count: 2, source: 'github' });
assert.deepEqual(Object.fromEntries(Object.entries(savedWeek.days).map(([day, { count }]) => [day, count])),
  { '2026-11-16': 1, '2026-11-23': 1 });
assert.deepEqual(savedRepositoryCommitWindow({ ...cached, commitDates: Array(50).fill(pushedAt) }, pushedAt, beginning, end, false).committed,
  { count: 50, source: 'github', partial: true });
assert.equal(savedRepositoryCommitWindow(undefined, pushedAt, beginning, end, false).committed, null);
assert.deepEqual(recentRepositoryDays('2026-11-23'), Array.from({ length: 7 }, (_, day) => '2026-11-' + (17 + day)));
assert.deepEqual(recentRepositoryDays('2026-11-29'), Array.from({ length: 7 }, (_, day) => '2026-11-' + (23 + day)));
assert.deepEqual(recentRepositoryDays('2026-12-01'), ['2026-11-25', '2026-11-26', '2026-11-27', '2026-11-28', '2026-11-29', '2026-11-30', '2026-12-01']);

const pageRequests = [];
const githubRow = (name, extra = {}) => ({
  name, full_name: `BaiChunhui-9803/${name}`, private: false, archived: false, ...extra,
});
const mockCatalog = await fetchGithubRepositories(async (request) => {
  const page = new URL(request).searchParams.get('page');
  pageRequests.push(page);
  return Response.json(page === '1' ? Array.from({ length: 100 }, (_, i) => githubRow('Repo' + i)) : [
    githubRow('Latest', { pushed_at: '2026-11-19T02:10:30Z' }),
    githubRow('Private', { private: true }),
    githubRow('Outside', { full_name: 'someone-else/Outside' }),
  ]);
});
assert.deepEqual(pageRequests, ['1', '2']);
assert.equal(mockCatalog.repositories.length, 101);
assert.equal(mockCatalog.repositories[0].name, 'Latest');
assert.ok(initial.records.every((building) => !/^the /i.test(building.name)));
assert.deepEqual(initial.records.filter((building) => building.stage === 'construction').map((building) => building.id), ['about', 'interests', 'creations', 'links', 'projects', 'dispatch', 'writing']);
assert.equal(initial.records.filter((building) => building.stage === 'planned').length, 7);
assert.deepEqual(initial.records.find(({ id }) => id === 'about').floors[0].rooms.map(({ slug, kind }) => [slug, kind]),
  [['archive', 'record'], ['mailbox', 'mail-bridge']]);
assert.deepEqual(initial.records.find(({ id }) => id === 'links').floors[0].rooms.map(({ slug, kind }) => [slug, kind]),
  [['archive', 'record'], ['companion', 'companion']]);
assert.equal(initial.records.find((building) => building.id === 'about').floors[1].rooms[0].kind, 'reserved');
const cabinet = initial.records.find((building) => building.id === 'interests');
const board = initial.records.find((building) => building.id === 'dispatch');
assert.equal(board.district, 'neutral');
assert.equal(board.layout, 'board');
assert.deepEqual(board.floors, []);
assert.equal(cabinet.floors[0].stage, 'construction');
assert.equal(cabinet.floors[0].rooms[0].stage, 'construction');
assert.deepEqual(cabinet.floors.map((floor) => floor.level), [1, 2, 3]);
assert.deepEqual(cabinet.floors[0].rooms.map((room) => room.slug), ['city-walks', 'further-afield']);
assert.ok(initial.records.every((building) => building.floors.every((floor) => floor.rooms.length > 0)));
const workshop = initial.records.find((building) => building.id === 'creations');
assert.deepEqual(workshop.floors.map(({ slug, title }) => [slug, title]), [
  ['network', 'Network'], ['skills', 'Agent skills'], ['services', 'Site services'],
]);
assert.deepEqual(workshop.floors[0].rooms.map(({ slug, kind }) => [slug, kind]), [['monitor', 'network'], ['camera', 'camera']]);
assert.equal(workshop.floors[1].rooms[0].kind, 'skills');
assert.deepEqual(workshop.floors[2].rooms.map(({ slug, kind }) => [slug, kind]), [
  ['agency', 'agency'], ['biweekly', 'biweekly'], ['modules', 'module-catalog'], ['authorization', 'authorization'],
]);

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9dyW4AAAAASUVORK5CYII=', 'base64');
const input = { room: 'interests/places/city-walks', date: '2026-05-08', title: 'Later entry', text: 'A caption.', alt: 'A test image', files: [png] };
assert.throws(() => addTimelineEntry({ ...input, room: 'about/records/archive' }), /unavailable/);
assert.throws(() => addTimelineEntry({ ...input, date: '2026-02-30' }), /valid date/);
assert.throws(() => addTimelineEntry({ ...input, files: [Buffer.from('unexpected format')] }), /JPEG, PNG, or WebP/);
assert.equal(readCity().version, initial.version, 'Rejected uploads do not change the content version.');

addTimelineEntry(input);
addTimelineEntry({ ...input, date: '2025-12-20', title: 'Earlier entry', files: [png, png] });
const persisted = readCity();
const rooms = persisted.records.find((building) => building.id === 'interests').floors[0].rooms;
assert.notEqual(persisted.version, initial.version);
assert.deepEqual(rooms[0].entries.map((entry) => entry.title), ['Later entry', 'Earlier entry']);
assert.equal(rooms[1].entries.length, 0, 'New entries remain scoped to the selected room.');
assert.equal(rooms[0].entries[1].photos.length, 2);
const file = rooms[0].entries[0].photos[0].url.slice('/media/'.length);
assert.deepEqual(readPhoto(file)?.bytes, png);
assert.equal(readPhoto(file)?.type, 'image/png');
assert.equal(readPhoto('../city.sqlite'), null);

saveBuildingLayout('interests', 5, 'construction');
const enlarged = readCity().records.find((building) => building.id === 'interests');
assert.equal(enlarged.floors.length, 5);
assert.ok(enlarged.floors.slice(3).every((floor) => floor.reserved && floor.rooms[0].kind === 'reserved'));
assert.deepEqual(enlarged.floors.slice(3).map(({ title }) => title), ['Photo collections', 'Photo essays']);
assert.throws(() => saveBuildingLayout('interests', 2, 'complete'), /3 configured floors/);
saveBuildingLayout('interests', 3, 'construction');
const restored = readCity().records.find((building) => building.id === 'interests');
assert.equal(restored.floors.length, 3);
assert.deepEqual(restored.floors[0].rooms[0].entries, rooms[0].entries, 'Resizing generated floors preserves the photo walls.');

const catalogue = readModuleCatalog();
const registered = new Map(catalogue.routes.map((route) => [route.id, route]));
assert.equal(registered.size, catalogue.routes.length);
for (const route of registered.values()) assert.ok(!route.parent || registered.has(route.parent));
for (const building of readCity().records) {
  const path = { building: building.id };
  assert.ok(registered.has(sceneHash(path)));
  for (const floor of building.floors) {
    assert.ok(registered.has(sceneHash({ ...path, floor: floor.slug })));
    for (const room of floor.rooms) assert.ok(registered.has(sceneHash({ ...path, floor: floor.slug, room: room.slug })));
  }
}
assert.equal(registered.get('#studio/services/modules').access, 'Local');
assert.equal(registered.get('#studio/services/authorization').access, 'Local');
assert.equal(registered.get('#studio/network/monitor').access, 'Local');
assert.equal(registered.get('#studio/network/camera').access, 'Local');
assert.equal(registered.get('#cabinet/places/city-walks').updated.label, 'Last saved entry');
const reportingPeriod = catalogue.periods[0];
const agendaTitle = '研究进度 50% & \\\\{核对}';
setAgenda({ day: reportingPeriod.from, title: agendaTitle, notes: 'Private test-only detail' });
const report = buildModuleReport(['agenda', 'codex'], reportingPeriod.id);
assert.deepEqual(report.sections.map(({ title }) => title), ['Agent activity', 'Agenda']);
assert.equal(report.sections[1].rows[0][0], agendaTitle);
assert.ok(report.sections[1].updated.at > 0);
assert.ok(!JSON.stringify(report).includes('Private test-only detail'));
assert.ok(moduleReportTex(report).includes('50\\% \\& \\textbackslash{}'));
assert.throws(() => buildModuleReport(['agenda', 'attendance'], reportingPeriod.id), /no batch export/);
assert.throws(() => buildModuleReport(['agenda'], reportingPeriod.id + 1), /Choose a period/);

const db = new DatabaseSync(join(temporary.path, 'city.sqlite'));
try {
  db.exec('PRAGMA foreign_keys = ON');
  db.exec(`
    DELETE FROM buildings WHERE id = 'writing';
    UPDATE floors SET title = 'Records' WHERE building_id = 'projects' AND slug = 'records';
    UPDATE floors SET title = 'My field notes' WHERE building_id = 'notes' AND slug = 'records';
    UPDATE floors SET slug = 'records', title = 'Personal projects' WHERE building_id = 'creations' AND slug = 'network';
    DELETE FROM rooms WHERE workspace IN ('camera', 'mail-bridge');
    UPDATE rooms SET slug = 'archive', title = 'Personal creations', workspace = NULL WHERE workspace = 'network';
    DELETE FROM rooms WHERE workspace IN ('module-catalog','report-builder','authorization');
    PRAGMA user_version = 11;
  `);
  const renamed = readCity().records;
  assert.equal(renamed.find(({ id }) => id === 'projects').floors[0].title, 'Experiments & servers');
  assert.equal(renamed.find(({ id }) => id === 'notes').floors[0].title, 'My field notes');
  assert.equal(renamed.find(({ id }) => id === 'writing').floors[0].rooms[0].kind, 'roadmaps');
  assert.equal(renamed.find(({ id }) => id === 'writing').floors[1].slug, 'polishing');
  assert.deepEqual(
    renamed.find(({ id }) => id === 'writing').floors[1].rooms.map(({ slug, kind }) => [slug, kind]),
    [['drafting', 'draft-workbench'], ['workbench', 'polish-workbench']],
  );
  assert.equal(renamed.find(({ id }) => id === 'creations').floors[0].slug, 'network');
  assert.equal(renamed.find(({ id }) => id === 'creations').floors[0].title, 'Network');
  assert.equal(renamed.find(({ id }) => id === 'creations').floors[0].rooms[0].kind, 'network');
  assert.equal(renamed.find(({ id }) => id === 'creations').floors[0].rooms[1].kind, 'camera');
  assert.deepEqual(
    renamed.find(({ id }) => id === 'about').floors[0].rooms.map(({ slug, kind }) => [slug, kind]),
    [['archive', 'record'], ['mailbox', 'mail-bridge']],
  );
  assert.throws(() => db.prepare('INSERT INTO timeline_entries (room_id, occurred_on, title, body) VALUES (?,?,?,?)').run(999, input.date, 'Orphan', ''), /FOREIGN KEY/);
  const archive = db.prepare(`SELECT r.id, r.floor_id FROM rooms r JOIN floors f ON r.floor_id = f.id
    WHERE f.building_id = 'projects' AND f.slug = 'records' AND r.slug = 'archive'`).get();
  db.exec("DELETE FROM rooms WHERE workspace = 'experiment-console'");
  const room = db.prepare(`INSERT INTO rooms (floor_id,slug,position,title,description,kind,workspace,stage)
    VALUES (?,'panel',1,'Panel','','record','panels','complete')`).run(archive.floor_id);
  const entry = db.prepare('INSERT INTO timeline_entries (room_id, occurred_on, title, body) VALUES (?,?,?,?)')
    .run(room.lastInsertRowid, input.date, 'Legacy panel entry', '');
  db.exec("DELETE FROM buildings WHERE id = 'writing'; UPDATE floors SET slug = 'records', title = 'Personal projects' WHERE building_id = 'creations' AND slug = 'network'; DELETE FROM rooms WHERE workspace IN ('camera', 'mail-bridge'); UPDATE rooms SET slug = 'archive', title = 'Personal creations', workspace = NULL WHERE workspace = 'network'; DELETE FROM rooms WHERE workspace IN ('biweekly','module-catalog','authorization'); PRAGMA user_version = 7");
  const merged = readCity().records.find(({ id }) => id === 'projects').floors[0];
  assert.deepEqual(merged.rooms.map(({ slug }) => slug), ['archive', 'servers']);
  assert.equal(db.prepare('SELECT room_id FROM timeline_entries WHERE id = ?').get(entry.lastInsertRowid).room_id, archive.id);
  assert.equal(db.prepare('PRAGMA foreign_key_check').get(), undefined);
} finally {
  db.close();
}

const polishDraft = createPolishProject({
  id: 'unit-test-paper',
  title: 'Unit Test Paper Polish',
  description: 'Verify external LLM ingestion and resource mounting.',
});
assert.equal(polishDraft.project_id, 'unit-test-paper');
assert.equal(polishDraft.slots.length, 0);
const mountedDraft = updatePolishProjectAttachments('unit-test-paper', [
  { id: 'att-1', kind: 'repository', label: 'HRL-IMCBS', repository: 'BaiChunhui-9803/HRL-IMCBS' },
  { id: 'att-2', kind: 'panel', label: 'SC2BA Lab', repository: 'BaiChunhui-9803/SC2BA', panel: 'sc2ba-lab' },
]);
assert.equal(mountedDraft.attachments.length, 2);
const slotted = ingestPolishSlots('unit-test-paper', {
  slots: [{ id: 'P01', section: '1. Intro', label: 'Lead', original_tex: 'Original text 50\\%.' }],
});
assert.equal(slotted.slotCount, 1);
const ingested = ingestPolishVariant('unit-test-paper', {
  skill_id: 'external-llm-polish',
  skill_name: 'External LLM Skill',
  summary: 'Ingested via JSON contract.',
  provider: 'codex',
  slots: { P01: { tex: 'Polished text 50\\%.', note: 'Clearer phrasing' } },
});
assert.equal(ingested.ingestedSlots, 1);
assert.ok(ingested.payload.variant_order.includes('external-llm-polish'));
const savedPolish = savePolishSelections(
  { P01: { selected_source: 'external-llm-polish', custom_edited: true, review_status: 'done', final_tex: 'Edited final text 50\\%.' } },
  'Test Snapshot',
  false,
  'unit-test-paper',
);
assert.equal(savedPolish.revisionId, 1);
const reloadedPolish = loadPolishWorkbench('unit-test-paper');
assert.equal(reloadedPolish.state.P01.final_tex, 'Edited final text 50\\%.');
assert.equal(reloadedPolish.state.P01.review_status, 'done');
assert.equal(reloadedPolish.revisions.length, 1);

const multiDiff = buildSlotMultiSkillDiff(
  '在原有框架中，\\mname{im-hash} 采用简单哈希。经系统诊断与大样本复测，其性能达到 50\\%。',
  [
    { id: 'para', label: '通俗降重', tex: '在原有框架当中，\\mname{im-hash} 选用简单哈希。结合诊断与复测结果，其性能达到 50\\%。' },
    { id: 'human', label: '学术自然度', tex: '在原有框架中，\\mname{im-hash} 采用哈希编码。结合复测结果，其性能达到 50\\%。' },
  ],
);
assert.equal(multiDiff.sentenceCount, 2);
assert.ok(multiDiff.originalHtml.includes('data-sent-idx="0"') && multiDiff.originalHtml.includes('data-sent-idx="1"'));
assert.ok(multiDiff.originalHtml.includes('pw-orig-hot'), 'Original card highlights phrases edited by multiple skills');
assert.ok(multiDiff.variantsHtml.para.includes('pw-diff-rep'), 'Paraphraser card highlights key replacements');
assert.ok(multiDiff.variantsHtml.human.includes('pw-diff-del'), 'Humanizer card marks deleted AI fluff');
assert.ok(
  multiDiff.variantsHtml.para.includes('data-tex="\\mname{im-hash}"')
    && multiDiff.variantsHtml.para.includes('>im-hash</code>')
    && multiDiff.variantsHtml.para.includes('50%'),
  'LaTeX macros and numbers remain intact',
);

const annIngested = ingestPolishAnnotations('unit-test-paper', {
  generated_by: 'test-llm',
  slots: {
    P01: {
      advice: 'Recommend polished version for clarity.',
      highlights: {
        original: [{ phrase: 'Original text', kind: 'issue', reason: 'Too generic' }],
        'external-llm-polish': [{ phrase: 'Polished text', kind: 'term', reason: 'Crisper wording' }],
      },
    },
  },
});
assert.equal(annIngested.annotatedSlots, 1);
assert.equal(loadPolishWorkbench('unit-test-paper').annotations?.slots.P01?.advice, 'Recommend polished version for clarity.');
const kwHtml = renderKeywordHighlightsHtml(
  '在原有框架中，\\mname{im-hash} 存在\\textbf{本质缺陷}。',
  [{ phrase: '本质缺陷', kind: 'issue', reason: '过于笼统' }],
);
assert.ok(kwHtml.includes('class="pw-kw"') && kwHtml.includes('data-kw-kind="issue"') && !kwHtml.includes('<del'));

// Drafting workbench stage isolation & promote-to-polish workflow
const emptyDraftWb = loadPolishWorkbench(undefined, 'draft');
assert.equal(emptyDraftWb.stage, 'draft');
assert.equal(emptyDraftWb.project_id, '');
assert.equal(emptyDraftWb.projects.length, 0, 'Drafting workbench starts clean without leaking polish projects.');

const draftProject = createPolishProject({
  id: 'unit-test-draft',
  stage: 'draft',
  title: 'Unit Test First Draft',
  description: 'Multi-skill drafting synthesis test.',
});
assert.equal(draftProject.stage, 'draft');
assert.equal(draftProject.project_id, 'unit-test-draft');
assert.equal(listPolishProjects('draft').length, 1);
assert.ok(listPolishProjects('polish').every((p) => p.id !== 'unit-test-draft'), 'Draft projects are isolated from polish projects.');

ingestPolishSlots('unit-test-draft', {
  slots: [{ id: 'P01', section: 'Abstract', label: '摘要', original_tex: 'Outline points for abstract.' }],
});
ingestPolishVariant('unit-test-draft', {
  skill_id: 'research-paper-writing',
  skill_name: '彭思达写作',
  summary: '6-sentence structured abstract.',
  provider: 'antigravity',
  slots: { P01: { tex: 'Structured IEEE abstract draft 50\\%.', note: 'Contribution + technical advantage' } },
});
ingestPolishVariant('unit-test-draft', {
  skill_id: 'sciwrite',
  skill_name: 'SciWrite 精简',
  summary: 'Concise active-voice abstract.',
  provider: 'antigravity',
  slots: { P01: { tex: 'Concise abstract draft 50\\%.', note: '6-pass tightening' } },
});
savePolishSelections(
  { P01: { selected_source: 'research-paper-writing', custom_edited: true, review_status: 'done', final_tex: 'Synthesized IEEE abstract draft 50\\%.' } },
  'Draft v1 Confirmed',
  false,
  'unit-test-draft',
);
const promoted = promoteDraftToPolish('unit-test-draft');
assert.equal(promoted.stage, 'polish');
assert.equal(promoted.slots.length, 1);
assert.equal(promoted.slots[0].original_tex, 'Synthesized IEEE abstract draft 50\\%.');
assert.ok(listPolishProjects('polish').some((p) => p.id === promoted.project_id));

// Isolated 4-item protection suite: shared-manuscript peer detection, delta save merge, 409 conflict, incompatible revision restore block, and sentence split
const sharedReportDir = join(temporary.path, 'shared-paper-dir');
mkdirSync(join(sharedReportDir, 'workbench'), { recursive: true });
createPolishProject({
  id: 'shared-draft-proj',
  stage: 'draft',
  title: 'Shared Draft Entry',
  report_dir: sharedReportDir,
  final_tex_name: 'shared_paper.tex',
});
// Register peer manually sharing exact workbench_dir + outTex
const regDbForShare = new DatabaseSync(join(temporary.path, 'polish-workbench-registry.sqlite'));
try {
  const nowIso = new Date().toISOString();
  regDbForShare.prepare(`
    INSERT INTO polish_projects (id, stage, title, description, report_dir, workbench_dir, final_tex_name, final_pdf_name, attachments_json, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, '[]', ?, ?)
  `).run(
    'shared-polish-proj',
    'polish',
    'Shared Polish Entry',
    'Peer sharing workbench dir',
    sharedReportDir,
    join(sharedReportDir, 'workbench'),
    'shared_paper.tex',
    'shared_paper.pdf',
    nowIso,
    nowIso,
  );
} finally {
  regDbForShare.close();
}
ingestPolishSlots('shared-draft-proj', {
  slots: [
    { id: 'P01', section: 'IV', label: 'Slot 1', original_tex: 'Orig 1.' },
    { id: 'P02', section: 'IV', label: 'Slot 2', original_tex: 'Orig 2.' },
  ],
});
const sharedDraftLoaded = loadPolishWorkbench('shared-draft-proj', 'draft');
assert.equal(sharedDraftLoaded.shared_peers.length, 1);
assert.equal(sharedDraftLoaded.shared_peers[0].id, 'shared-polish-proj');
assert.throws(() => promoteDraftToPolish('shared-draft-proj'), /共享同一工作台/);

// Client A saves P01; Client B loaded before Client A saves P02 (delta merge)
const snapA1 = savePolishSelections(
  { P01: { selected_source: 'original', custom_edited: true, review_status: 'done', final_tex: 'Client A P01.' } },
  'Client A P01',
  false,
  'shared-draft-proj',
  { baseUpdatedAt: { P01: sharedDraftLoaded.state.P01.updated_at } },
);
assert.equal(snapA1.ok, true);

const snapB2 = savePolishSelections(
  { P02: { selected_source: 'original', custom_edited: true, review_status: 'done', final_tex: 'Client B P02.' } },
  'Client B P02',
  false,
  'shared-polish-proj',
  { baseUpdatedAt: { P02: sharedDraftLoaded.state.P02.updated_at } },
);
assert.equal(snapB2.ok, true);
assert.equal(snapB2.payload.state.P01.final_tex, 'Client A P01.');
assert.equal(snapB2.payload.state.P02.final_tex, 'Client B P02.');

// Same-slot concurrent save: Client C holds stale baseUpdatedAt for P01 -> must intercept conflict without overwriting P01
const conflictRes = savePolishSelections(
  { P01: { selected_source: 'original', custom_edited: true, review_status: 'done', final_tex: 'Stale Client C P01.' } },
  'Stale Client C',
  false,
  'shared-draft-proj',
  { baseUpdatedAt: { P01: sharedDraftLoaded.state.P01.updated_at } },
);
assert.equal(conflictRes.ok, false);
assert.equal(conflictRes.conflict, true);
assert.equal(conflictRes.conflicts[0].slot_id, 'P01');
assert.equal(conflictRes.conflicts[0].server.final_tex, 'Client A P01.');
assert.equal(conflictRes.conflicts[0].client.final_tex, 'Stale Client C P01.');
assert.equal(loadPolishWorkbench('shared-draft-proj', 'draft').state.P01.final_tex, 'Client A P01.');

// Active conflict resolution: taking server keeps Client A's r1 cleanly; force-overwrite explicitly saves Client C's chosen version
const forceRes = savePolishSelections(
  { P01: { selected_source: 'original', custom_edited: true, review_status: 'done', final_tex: 'Force-Resolved C P01.' } },
  'Resolve Keep C',
  false,
  'shared-draft-proj',
  { baseUpdatedAt: { P01: sharedDraftLoaded.state.P01.updated_at }, forceOverwriteSlots: ['P01'] },
);
assert.equal(forceRes.ok, true);
assert.equal(loadPolishWorkbench('shared-draft-proj', 'draft').state.P01.final_tex, 'Force-Resolved C P01.');

// Re-ingest with new slot structure (E01..E02) -> restoring old P01/P02 snapshot #1 must fail safely without mutating DB or .tex
ingestPolishSlots('shared-polish-proj', {
  slots: [
    { id: 'E01', section: 'IV', label: 'New 1', original_tex: 'New E01.' },
    { id: 'E02', section: 'IV', label: 'New 2', original_tex: 'New E02.' },
  ],
});
savePolishSelections(
  { E01: { selected_source: 'original', custom_edited: false, review_status: 'editing', final_tex: 'Keep E01 intact.' } },
  'New Schema Baseline',
  false,
  'shared-polish-proj',
);
const texBeforeRestore = readFileSync(join(sharedReportDir, 'shared_paper.tex'), 'utf8');
const restoreBlocked = restorePolishRevision(1, 'shared-polish-proj');
assert.equal(restoreBlocked.ok, false);
assert.equal(restoreBlocked.incompatible, true);
assert.equal(restoreBlocked.preview.matched_count, 0);
assert.equal(readFileSync(join(sharedReportDir, 'shared_paper.tex'), 'utf8'), texBeforeRestore);
assert.equal(loadPolishWorkbench('shared-polish-proj', 'polish').state.E01.final_tex, 'Keep E01 intact.');

// Sentence splitter preserves abbreviations, math, percentages, page locators (pp. 12--14), and splits at percentage-point endings (~pp.)
const splitEn = splitLatexSentences(
  String.raw`\rev{Pairwise matchups in Fig.~\ref{fig:pk_5x5}(c) confirm that \texttt{DyIM~(pool)} scores above $50\%$ vs.\ others by $+10.1$~pp. Conversely, see Smith et al. (pp. 12--14) where \texttt{R-MAPPO~(pool)} hits $49.55\%$ over $336$ games.}`,
);
assert.equal(splitEn.length, 2);
assert.ok(splitEn[0].endsWith('+10.1$~pp.') && splitEn[1].startsWith('Conversely, see Smith et al. (pp. 12--14)'));

// Per-doc-type skill frequency analytics, deduplication across shared workbench_dir, and clickable thumbs-up votes
assert.equal(inferPolishDocType({ id: 'biweekly-20261213', title: '两周小结' }), 'zh-report');
assert.equal(inferPolishDocType({ id: 'tog-2026-0487-review', title: '审稿意见' }), 'review-rebuttal');
assert.equal(inferPolishDocType({ id: 'dyim-exp-review-20261213', title: '实验正文' }), 'en-paper-exp');
assert.equal(sharedDraftLoaded.doc_type, 'en-paper-main');

// Shared workbench_dir peers stay synced when updating doc_type
const switchedDoc = updatePolishProjectDocType('shared-draft-proj', 'en-paper-exp');
assert.equal(switchedDoc.doc_type, 'en-paper-exp');
assert.equal(loadPolishWorkbench('shared-polish-proj', 'polish').doc_type, 'en-paper-exp');

// Add offered variant for shared-draft-proj E01..E02 and confirm one slot while leaving E02 pending
ingestPolishVariant('shared-draft-proj', {
  skill_id: 'academic-humanizer',
  skill_name: '学术自然度',
  summary: 'Clean academic voice.',
  slots: {
    E01: { tex: 'Clean E01.', note: 'Polished E01' },
    E02: { tex: 'Clean E02.', note: 'Polished E02' },
  },
});
ingestPolishVariant('shared-draft-proj', {
  skill_id: 'sciwrite',
  skill_name: 'SciWrite 精简',
  summary: 'Active voice.',
  slots: {
    E01: { tex: 'Tight E01.', note: 'Tight E01' },
    E02: { tex: 'Tight E02.', note: 'Tight E02' },
  },
});
savePolishSelections(
  { E01: { selected_source: 'academic-humanizer', custom_edited: false, review_status: 'done', final_tex: 'Clean E01.' } },
  'Confirm E01',
  false,
  'shared-draft-proj',
);

const voteOn = togglePolishSkillVote('shared-draft-proj', 'E01', 'sciwrite');
assert.equal(voteOn.voted, true);
assert.deepEqual(voteOn.skill_analytics.current_project_votes.E01, ['sciwrite']);
const expBucket = voteOn.skill_analytics.by_doc_type['en-paper-exp'];
const humStat = expBucket.skills.find((s) => s.skill_id === 'academic-humanizer');
const sciStat = expBucket.skills.find((s) => s.skill_id === 'sciwrite');
// Shared peers (shared-draft-proj + shared-polish-proj) share one workbench_dir so E01 only counts ONCE (not twice), and pending E02 is excluded!
assert.equal(expBucket.reviewed_slots, 1);
assert.equal(expBucket.project_count, 1);
assert.equal(humStat.exposed, 1);
assert.equal(humStat.adopted, 1);
assert.equal(humStat.direct_adopted, 1);
assert.equal(sciStat.exposed, 1);
assert.equal(sciStat.adopted, 0);
assert.equal(sciStat.thumbs_up, 1);

const voteOff = togglePolishSkillVote('shared-draft-proj', 'E01', 'sciwrite');
assert.equal(voteOff.voted, false);
assert.equal(computeSkillAnalytics('shared-draft-proj').by_doc_type['en-paper-exp'].skills.find((s) => s.skill_id === 'sciwrite').thumbs_up, 0);
const tempLedger = JSON.parse(readFileSync(join(temporary.path, 'skill-usage-stats.json'), 'utf8'));
assert.equal(tempLedger.by_doc_type['en-paper-exp'].reviewed_slots, 1);

console.log('Content tests passed: building–floor–room links, persisted photos, room boundaries, dates, upload validation, content versions, and 4-item workbench safety.');
