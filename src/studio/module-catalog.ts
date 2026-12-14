import { activeBiweeklyPeriod, biweeklyPeriod, type BiweeklyPeriod } from '../data/biweekly.ts';
import { categories, type TaskStats } from '../data/dispatch.ts';
import { experimentPanelPath, experimentPanels, externalExperimentSites } from '../data/experiment-panels.ts';
import { agencyScene, authorizationScene, biweeklyScene, cameraScene, companionScene, draftWorkbenchScene, mailBridgeScene, networkScene, panelScene, polishWorkbenchScene, roadmapScene, sceneHash } from '../data/interiors.ts';
import { formatReportTime, reportScopes, type ModuleCatalog, type ModuleReport, type RegisteredRoute, type ReportSection,
  type ReportSource, type RouteUpdate } from '../data/module-catalog.ts';
import { repositorySectionsFor, sectionLabels } from '../data/repository-catalog.ts';
import { readCity, readCityUpdates } from '../db/content.ts';
import { readRepositoryCatalog } from '../db/repository-catalog.ts';
import { readAttendanceAuthSummary } from './attendance-auth.ts';
import { codexStats, dispatchDatabase, readAgenda, readBiweeklyBoundaries, trainingStats } from './dispatch-db.ts';
import { readBiweeklySchedule } from './dispatch-periods.ts';
import { savedGitHubCalendar } from './github-contributions.ts';
import { readLatestNetworkTimestamp } from './network-store.ts';
import { readLatestCameraTimestamp } from './camera-service.ts';
import { readLatestMailBridgeTimestamp } from './mail-bridge-service.ts';
import { listRoadmaps } from './roadmap-store.ts';
import { agencyControls } from './refresh-control.ts';
import { savedSkillActivity } from './skills-db.ts';

const dispatchHref = (view: string, extras: Record<string, string> = {}) => '/?' + new URLSearchParams({ view, ...extras }) + '#dispatch';
const number = new Intl.NumberFormat('en');
const duration = (seconds: number) => {
  const minutes = Math.round(seconds / 60);
  return Math.floor(minutes / 60) + ' h ' + minutes % 60 + ' min';
};
const stamp = (value: string | number | null | undefined, label: string): RouteUpdate | undefined => {
  const at = typeof value === 'string' ? Date.parse(value) : value;
  return typeof at === 'number' && Number.isFinite(at) && at > 0 ? { at, label } : undefined;
};

function dispatchMetadata() {
  const db = dispatchDatabase();
  try {
    db.exec('BEGIN');
    const boundaries = readBiweeklyBoundaries(db);
    const current = activeBiweeklyPeriod(boundaries);
    const periods = Array.from({ length: 8 }, (_, index) => biweeklyPeriod(current.id - index, boundaries));
    const times = db.prepare(`SELECT
      (SELECT MAX(observed_ms) FROM codex_turns) AS codex,
      (SELECT MAX(synced_ms) FROM training_days) AS training,
      (SELECT MAX(earned_ms) FROM companion_growth) AS companion,
      (SELECT updated_ms FROM dispatch_edits WHERE module = 'agenda') AS agenda,
      (SELECT updated_ms FROM dispatch_edits WHERE module = 'biweekly') AS biweekly`).get()! as Record<string, number | null>;
    return { periods, times };
  } finally { db.close(); }
}

type RouteFields = Omit<RegisteredRoute, 'id' | 'title' | 'href' | 'kind'>;

export function readModuleCatalog(): ModuleCatalog {
  const { records } = readCity();
  const cityUpdates = readCityUpdates();
  const { periods, times } = dispatchMetadata();
  const contributions = stamp(savedGitHubCalendar()?.checkedAt, 'Saved calendar');
  const repositories = stamp(readRepositoryCatalog().checkedAt, 'Saved catalogue');
  const roadmaps = stamp(listRoadmaps()[0]?.updated, 'Last edited roadmap');
  const skills = stamp(savedSkillActivity().syncedAt, 'Last skill scan');
  const runs = agencyControls().flatMap(({ id, lastRun }) =>
    lastRun && lastRun.outcome !== 'failed' ? [{ id, at: lastRun.at }] : []);
  const lastRun = (service?: string) => Math.max(0, ...runs.filter(({ id }) => !service || id === service).map(({ at }) => at));
  const codex = stamp(times.codex, 'Latest recorded activity');
  const routes: RegisteredRoute[] = [];
  function add(id: string, title: string, href: string, kind: RegisteredRoute['kind'], fields: RouteFields = {}) {
    routes.push({ id, title, href, kind, ...fields });
  }
  function module(id: string, parent: string, title: string, href: string, fields: RouteFields = {}) {
    add(id, title, href, 'Module', { parent, ...fields });
  }
  const local = { access: 'Local' } as const;

  add('pages', 'Site pages', '/', 'District');
  add('home', 'Game city', '/?home=game', 'Page', { parent: 'pages' });
  add('home-menu', 'Simple menu', '/?home=menu', 'Page', { parent: 'pages' });
  add('index', 'Text index', '/reading/', 'Page', { parent: 'pages' });
  add('settings', 'Settings', '/?overlay=settings', 'Page', { parent: 'pages' });
  add('fonts', 'Typography preview', '/?overlay=fonts', 'Page', { parent: 'settings', ...local });
  add('photo-studio', 'Photo Studio', '/studio/', 'Page', { parent: 'settings', ...local });
  add('building-layout', 'Building layout', '/studio/layout/', 'Page', { parent: 'settings', ...local,
    updated: stamp(Math.max(0, ...[...cityUpdates].filter(([hash]) => !hash.includes('/')).map(([, at]) => at)), 'Last layout change') });
  add('first-light', 'First Light', '/notes/first-light/', 'Page', { parent: 'pages' });

  const districts = [['research', 'Research', 'research'], ['neutral', 'Planning', 'dispatch'], ['personal', 'Personal', 'personal']] as const;
  for (const [district, title, anchor] of districts) {
    const group = 'district:' + district;
    add(group, title, '/?home=menu#home-' + anchor, 'District');
    for (const building of records.filter((item) => item.district === district)) {
      const path = { building: building.id };
      const buildingId = sceneHash(path);
      add(buildingId, building.name, '/' + buildingId, 'Building', {
        parent: group, stage: building.stage, updated: stamp(cityUpdates.get(buildingId), 'Last layout change'),
      });
      if (building.layout === 'board') {
        module('activity', buildingId, 'Activity', dispatchHref('activity'), local);
        module('attendance', 'activity', 'Attendance', dispatchHref('activity', { focus: 'attendance' }),
          { ...local, relayScope: 'Weekly or biweekly credited hours by day and shift' });
        module('contributions', 'activity', 'GitHub contributions', dispatchHref('activity', { focus: 'contributions' }),
          { ...local, updated: contributions, report: 'contributions', relayScope: 'GitHub contributions in the selected platform period' });
        module('codex', 'activity', 'Agent activity', dispatchHref('activity', { focus: 'codex' }),
          { ...local, updated: codex, report: 'codex', relayScope: 'Overview charts and timeline for the selected dates' });
        module('work-focus', 'codex', 'Work-weighted focus', dispatchHref('activity', { focus: 'focus' }), local);
        module('work-timeline', 'codex', 'Work hours and Agent timeline', dispatchHref('activity', { focus: 'timeline' }), local);
        module('codex-tasks', 'codex', 'Tasks and categories', dispatchHref('activity', { focus: 'tasks' }), local);
        module('directions', 'codex', 'Personal directions', dispatchHref('activity', { directions: '1' }), local);
        module('agenda', buildingId, 'Agenda', dispatchHref('agenda'),
          { ...local, updated: stamp(times.agenda, 'Last saved plan'), report: 'agenda' });
        module('training', buildingId, 'Training', dispatchHref('training'),
          { ...local, updated: stamp(times.training, 'Saved training data'), report: 'training' });
      }
      for (const floor of building.floors) {
        const floorPath = { ...path, floor: floor.slug };
        const floorId = sceneHash(floorPath);
        add(floorId, floor.title, '/' + floorId, 'Floor', { parent: buildingId, stage: floor.stage });
        for (const room of floor.rooms) {
          const roomId = sceneHash({ ...floorPath, room: room.slug });
          const fields: RouteFields = { parent: floorId, stage: room.stage };
          switch (roomId) {
            case sceneHash(agencyScene): Object.assign(fields, local, { updated: stamp(lastRun(), 'Latest service data') }); break;
            case sceneHash(authorizationScene): Object.assign(fields, local, { updated: stamp(readAttendanceAuthSummary().token.updatedAt, 'Last token update') }); break;
            case sceneHash(networkScene): Object.assign(fields, local, { updated: stamp(readLatestNetworkTimestamp(), 'Latest captured flow') }); break;
            case sceneHash(cameraScene): Object.assign(fields, local, { updated: stamp(readLatestCameraTimestamp(), 'Last camera service activity') }); break;
            case sceneHash(mailBridgeScene): Object.assign(fields, local, { updated: stamp(readLatestMailBridgeTimestamp(), 'Latest mail bridge activity') }); break;
            case sceneHash(biweeklyScene): Object.assign(fields, local, { updated: stamp(times.biweekly, 'Last boundary edit'), report: 'biweekly' }); break;
            case sceneHash(companionScene): fields.updated = stamp(times.companion, 'Last growth event'); break;
            case sceneHash(roadmapScene): Object.assign(fields, local, { updated: roadmaps, report: 'roadmaps', nativeFormats: ['svg', 'pdf', 'png'],
              relayScope: 'Selected canvas with optional subdiagrams' }); break;
            case sceneHash(panelScene): Object.assign(fields, { updated: repositories, report: 'repositories',
              relayScope: 'Daily commits for the chosen range and repository filter' }); break;
          }
          if (room.kind === 'module-catalog' || room.kind === 'skills' || room.kind === 'experiment-console' || room.kind === 'network' || room.kind === 'camera' || room.kind === 'mail-bridge') fields.access = 'Local';
          if (room.kind === 'report-builder') Object.assign(fields, local, { nativeFormats: ['tex', 'pdf', 'png'] });
          if (room.kind === 'draft-workbench') Object.assign(fields, local, { nativeFormats: ['tex', 'pdf'] });
          if (room.kind === 'polish-workbench') Object.assign(fields, local, { nativeFormats: ['tex', 'pdf'] });
          if (room.kind === 'experiment-console') fields.updated = stamp(lastRun('experiment-servers'), 'Saved server snapshot');
          if (room.kind === 'timeline') {
            fields.updated = stamp(cityUpdates.get(roomId), 'Last saved entry') ??
              stamp(room.entries[0] && room.entries[0].date + 'T00:00:00+08:00', 'Latest entry date');
          }
          add(roomId, room.title, '/' + roomId, 'Room', fields);
          if (roomId === sceneHash(draftWorkbenchScene)) {
            module('draft-workbench-standalone', roomId, 'Standalone wide-screen drafting workbench', '/experiment-panels/manuscript-draft-workbench/', local);
          }
          if (roomId === sceneHash(polishWorkbenchScene)) {
            module('polish-workbench-standalone', roomId, 'Standalone wide-screen workbench', '/experiment-panels/report-polish-workbench/', local);
          }
          if (room.kind === 'skills') {
            module('skills-library', roomId, 'Skill library', '/' + roomId, local);
            module('skill-activity', roomId, 'Skill activity', '/?skills=activity' + roomId, { ...local, updated: skills, report: 'skill-activity' });
          }
          if (roomId === sceneHash(panelScene)) {
            module('experiment-panels', roomId, 'Experiment panels', '/experiment-panels/');
            for (const panel of experimentPanels) module('panel:' + panel.id, 'experiment-panels', panel.title, experimentPanelPath(panel.id), {
              updated: stamp(panel.publishedOn + 'T00:00:00+08:00', 'Published'),
            });
            for (const site of externalExperimentSites) {
              const href = '/?' + new URLSearchParams({ repository: site.repository }) + roomId;
              module('external:' + site.repository, 'experiment-panels', site.title, href, { access: 'External' });
            }
          }
        }
      }
    }
  }
  const byId = new Map(routes.map((route) => [route.id, route]));
  for (const route of routes.toReversed()) {
    const parent = route.parent && byId.get(route.parent);
    if (parent && route.updated && route.updated.at > (parent.updated?.at ?? 0)) parent.updated = route.updated;
  }
  return { routes, periods };
}

type ReportContent = Pick<ReportSection, 'columns' | 'rows' | 'widths' | 'note'>;
const omitted = (total: number, limit: number) => total > limit ? number.format(total - limit) + ' additional rows in the module.' : undefined;

function activityTotals(tasks: TaskStats[]) {
  return [number.format(tasks.length), duration(tasks.reduce((sum, row) => sum + row.milliseconds, 0) / 1000),
    number.format(tasks.reduce((sum, row) => sum + row.exchanges, 0)), number.format(tasks.reduce((sum, row) => sum + row.tokens, 0))];
}

function reportContent(source: ReportSource, period: BiweeklyPeriod): ReportContent {
  switch (source) {
    case 'agenda': {
      const entries = readAgenda().agenda.filter(({ day }) => day >= period.from && day <= period.to);
      const limit = 40;
      return { columns: ['Plan', 'Date', 'Status'], widths: [3, 1, 1], note: omitted(entries.length, limit),
        rows: entries.slice(0, limit).map(({ title, day, done }) => [title, day, done ? 'Complete' : 'Open']) };
    }
    case 'codex': {
      const { tasks, reviewed } = codexStats(period, period.id);
      const rows = Object.entries(categories).map(([key, { title }]) => [title, ...activityTotals(tasks.filter(({ category }) => category === key))]);
      return { columns: ['Category', 'Chats', 'Time', 'Exchanges', 'Tokens'], widths: [2, 1, 1.4, 1, 1.3],
        rows: tasks.length ? [...rows, ['Total', ...activityTotals(tasks)]] : [],
        note: reviewed?.limited ? 'The saved agent scan is partial.' : undefined };
    }
    case 'training': {
      const saved = trainingStats(period, false);
      return { columns: ['Activity', 'Sessions', 'Recorded duration'], note: saved.checkedDays ? saved.checkedDays + ' days checked.' : undefined,
        rows: [['gym', 'Fitness'], ['swimming', 'Swimming'], ['other', 'Other']].flatMap(([kind, label]) => {
          const sessions = saved.items.filter((item) => item.kind === kind);
          const timed = sessions.flatMap(({ seconds }) => seconds === null ? [] : [seconds]);
          return sessions.length ? [[label, number.format(sessions.length), timed.length ? duration(timed.reduce((sum, value) => sum + value, 0)) : '—']] : [];
        }) };
    }
    case 'contributions': {
      const calendar = savedGitHubCalendar();
      const days = Object.entries(calendar?.days ?? {}).filter(([day]) => day >= period.from && day <= period.to).sort(([a], [b]) => a.localeCompare(b));
      return { columns: ['Date', 'Contributions'], rows: days.map(([day, { count }]) => [day, number.format(count)]),
        note: days.length ? number.format(days.reduce((sum, [, value]) => sum + value.count, 0)) + ' contributions over '
          + days.length + ' saved days.' + (calendar?.stale ? ' The saved calendar is stale.' : '') : undefined };
    }
    case 'repositories': {
      const saved = readRepositoryCatalog();
      const entries = saved.repositories.filter(({ visibility, pushedAt }) => !visibility && pushedAt);
      return { columns: ['Public repository', 'Recent push', 'Section'], widths: [2.7, 1.1, 1],
        rows: entries.slice(0, 16).map((row) => [row.repository, row.pushedAt!.slice(0, 10),
          repositorySectionsFor(row, saved.sections).map((section) => sectionLabels[section]).join(', ') || '—']),
        note: omitted(entries.length, 16) };
    }
    case 'biweekly': {
      const recap = readBiweeklySchedule(period.id).periods.find(({ period: item }) => item.id === period.id)!;
      return { columns: ['Metric', 'Value'], rows: [
        ['Agent conversations', number.format(recap.conversations)], ['Agent time', duration(recap.milliseconds / 1000)],
        ['Agent exchanges', number.format(recap.exchanges)], ['Agent tokens', number.format(recap.tokens)],
        ['Companion XP', number.format(recap.growth.xp)], ['Focus', number.format(recap.growth.focus)],
        ['Momentum', number.format(recap.growth.momentum)], ['Bond', number.format(recap.growth.bond)],
      ] };
    }
    case 'skill-activity': {
      const { rows } = savedSkillActivity(period);
      return { columns: ['Skill', 'Detected uses', 'Last activity'], widths: [2.5, 1, 1.2],
        rows: rows.slice(0, 24).map(({ name, count, lastDate }) => [name, number.format(count), lastDate]), note: omitted(rows.length, 24) };
    }
    case 'roadmaps': {
      const rows = listRoadmaps();
      return { columns: ['Roadmap', 'Category', 'Revision', 'Last edit'], widths: [2.8, 1.5, 1, 1.8],
        rows: rows.slice(0, 16).map(({ title, category, revision, updated }) =>
          [title || 'Untitled roadmap', category || '—', String(revision), formatReportTime(updated)]),
        note: omitted(rows.length, 16) };
    }
  }
}

export class ModuleReportError extends Error {}

export function buildModuleReport(selection: unknown, periodId: unknown): ModuleReport {
  if (!Array.isArray(selection) || !selection.length || selection.length > Object.keys(reportScopes).length
    || !selection.every((id) => typeof id === 'string' && id.length <= 120) || new Set(selection).size !== selection.length) {
    throw new ModuleReportError('Select one or more report modules.');
  }
  const { routes, periods } = readModuleCatalog();
  const period = periods.find(({ id }) => id === periodId);
  if (!period) throw new ModuleReportError('Choose a period from the catalogue.');
  const selected = new Set(selection);
  const approved = routes.filter((route): route is RegisteredRoute & { report: ReportSource } => selected.has(route.id) && !!route.report);
  if (approved.length !== selected.size) throw new ModuleReportError('At least one selected route has no batch export.');
  const sections = approved.map(({ title, href, report, updated }): ReportSection => ({
    title, route: href, scope: reportScopes[report], updated, ...reportContent(report, period),
  }));
  return { generatedAt: Date.now(), period, sections };
}
