import type { ExperimentIdentity, ExperimentPhase, ExperimentRequest, ExperimentServer } from '../data/experiment-console';
import type { ExperimentRecord } from '../data/experiment-groups';
import { experimentProjectHref } from '../data/experiment-project-links';
import { jobTitle } from '../data/experiment-task-types';
import { element } from '../scripts/render-record';

const states = {
  planned: 'Planned', waiting: 'Waiting for dispatch', running: 'Running', complete: 'Complete', resumed: 'Resumed',
  interrupted: 'Interrupted', recorded: 'Recorded', sent: 'Dispatched',
} as const;
type State = keyof typeof states;

interface Span { name: string; state: State; start: number; end: number; open?: boolean }
interface Lane { title: string; detail: string; href: string | null; spans: Span[] }

const clock = new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Shanghai' });
const tick = new Intl.DateTimeFormat('en', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit',
  hourCycle: 'h23', timeZone: 'Asia/Shanghai' });

function sampleSpan(phase: ExperimentPhase, observed: number, live: boolean, running: boolean): Span[] {
  const start = Date.parse(phase.from);
  let end = phase.to ? Date.parse(phase.to) : start;
  const open = running && !phase.to && (phase.status === 'running' || phase.status === 'resumed');
  if (open && Number.isFinite(observed)) end = observed;
  if (!Number.isFinite(start) || !Number.isFinite(end)) return [];
  const name = phase.name + (phase.code === null ? '' : ' · exit ' + phase.code) + (open && !live ? ' · last observed' : '');
  return [{ name, state: phase.status, start, end: Math.max(start, end), open }];
}

function lane(job: ExperimentIdentity, server: ExperimentServer, request?: ExperimentRequest): Lane {
  const observed = Date.parse(server.snapshot?.observedAt ?? '');
  const phases = job.phases ?? [];
  const running = job.status === 'RUNNING' || job.status === 'STARTING';
  const spans = phases.flatMap((phase) => sampleSpan(phase, observed, server.snapshot?.connection === 'online', running));
  const started = job.times.startedAt ?? job.times.trainingAt;
  if (!spans.length && started) {
    const status = running ? 'running' : job.status === 'COMPLETE' ? 'complete'
      : ['FAILED', 'INTERRUPTED', 'CANCELLED'].includes(job.status) ? 'interrupted' : 'recorded';
    spans.push(...sampleSpan({ name: 'Execution', status, from: started, to: job.times.endedAt, code: null },
      observed, server.snapshot?.connection === 'online', running));
  }
  if (request) spans.push({ name: 'Task saved locally', state: 'planned', start: request.created, end: request.created });
  if (job.times.registeredAt) {
    const start = Date.parse(job.times.registeredAt);
    if (Number.isFinite(start)) spans.push({ name: 'Registered on server', state: 'sent', start, end: start });
  }
  return {
    title: jobTitle(job),
    detail: server.label + ' · ' + job.id,
    href: job.project ? experimentProjectHref(job.project, !!job.project.panel) : null,
    spans,
  };
}

function waitingLane(request: ExperimentRequest, servers: ExperimentServer[]): Lane {
  const { spec, created, updated, state } = request;
  const target = servers.find((server) => server.id === request.target)?.label;
  return {
    title: spec.title,
    detail: (target ?? 'Ranked dispatch') + ' · ' + spec.id,
    href: request.project ? experimentProjectHref(request.project, !!request.project.panel) : null,
    spans: [{
      start: created, end: state === 'waiting' || state === 'submitting' ? Date.now() : updated,
      name: state === 'review' ? 'Confirmation pending' : state === 'cancelled' ? 'Cancelled before dispatch'
        : state === 'submitted' ? states.sent : state === 'planned' ? states.planned : states.waiting,
      state: state === 'cancelled' || state === 'review' ? 'interrupted' : state === 'submitted' ? 'sent' : state === 'planned' ? 'planned' : 'waiting',
    }],
  };
}

export function experimentTimeline() {
  const view = element('details', 'experiment-timeline');
  view.append(element('summary', '', 'Dispatch timeline'));
  const body = element('div', 'experiment-gantt-body');
  view.append(body);
  const pageSize = 8;
  const items: Lane[] = [];
  let page = 0;

  function draw() {
    body.replaceChildren();
    if (!items.length) {
      body.append(element('p', 'experiment-note', 'No dispatch timestamps recorded for this view.'));
      return;
    }
    const slice = items.slice(page * pageSize, (page + 1) * pageSize);
    const legend = element('div', 'experiment-gantt-legend');
    const used = new Set(slice.flatMap(({ spans }) => spans.map(({ state }) => state)));
    for (const [state, label] of Object.entries(states)) if (used.has(state as State)) {
      const key = element('span', '', label);
      key.dataset.state = state;
      legend.append(key);
    }
    const heading = element('div', 'experiment-gantt-heading');
    const pager = element('div', 'experiment-gantt-pages');
    for (const [label, offset] of [['Previous runs', -1], ['More runs', 1]] as const) {
      const button = element('button', 'experiment-button', label);
      button.type = 'button';
      button.disabled = offset < 0 ? page === 0 : (page + 1) * pageSize >= items.length;
      button.addEventListener('click', () => { page += offset; draw(); });
      pager.append(button);
    }
    heading.append(legend, pager);

    const min = Math.min(...slice.flatMap(({ spans }) => spans.map(({ start }) => start)));
    const max = Math.max(...slice.flatMap(({ spans }) => spans.map(({ end }) => end)));
    const duration = Math.max(max - min, 5 * 60_000);
    const scroll = element('div', 'experiment-gantt-scroll');
    const chart = element('div', 'experiment-gantt');
    const ruler = element('div', 'experiment-gantt-row');
    const ticks = element('div', 'experiment-gantt-ticks');
    for (let index = 0; index <= 4; index++) ticks.append(element('time', '', tick.format(min + duration * index / 4)));
    ruler.append(element('span', '', 'Asia/Shanghai'), ticks);
    chart.append(ruler);
    const hint = element('p', 'experiment-gantt-hint', 'Point to a segment or focus it for timing.');
    for (const row of slice) {
      const line = element('div', 'experiment-gantt-row');
      const label = element('div', 'experiment-gantt-label');
      if (row.href) {
        const link = element('a', '', row.title);
        link.href = row.href;
        label.append(link);
      } else label.append(element('strong', '', row.title));
      label.append(element('small', '', row.detail));
      const lanes = element('div', 'experiment-gantt-lanes');
      const ends: number[] = [];
      for (const span of [...row.spans].sort((a, b) => a.start - b.start)) {
        let index = ends.findIndex((end) => end <= span.start);
        if (index < 0) {
          index = ends.length;
          const track = element('div', 'experiment-gantt-track');
          lanes.append(track);
          ends.push(span.end);
        } else ends[index] = span.end;
        const bar = element('span', 'experiment-gantt-bar');
        bar.dataset.state = span.state;
        const from = Math.min(99.5, (span.start - min) / duration * 100);
        bar.style.setProperty('--gantt-start', from + '%');
        bar.style.setProperty('--gantt-width', Math.max(.4, (span.end - span.start) / duration * 100) + '%');
        bar.tabIndex = 0;
        const stamp = [row.title, states[span.state], span.name, clock.format(span.start),
          span.end > span.start ? (span.open ? 'last observation ' : '') + clock.format(span.end) : ''].filter(Boolean).join(' · ');
        bar.setAttribute('aria-label', stamp);
        bar.addEventListener('pointerenter', () => { hint.textContent = stamp; });
        bar.addEventListener('focus', () => { hint.textContent = stamp; });
        lanes.children[index].append(bar);
      }
      line.append(label, lanes);
      chart.append(line);
    }
    scroll.append(chart);
    body.append(heading, scroll, hint);
  }

  view.addEventListener('toggle', () => { if (view.open) draw(); });
  return { view, update(records: ExperimentRecord[], servers: ExperimentServer[]) {
    const relevant = records.map((record) => record.kind === 'request' ? waitingLane(record.request, servers) : lane(record.job, record.server, record.request));
    items.splice(0, items.length, ...relevant.filter(({ spans }) => spans.length));
    page = Math.min(page, Math.max(0, Math.ceil(items.length / pageSize) - 1));
    if (view.open) draw();
  } };
}
