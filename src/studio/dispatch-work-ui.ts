import { workWeights, type ClockSpan, type WorkDay, type WorkReport } from '../data/dispatch-work';
import { agentLabel, type AgentProvider } from '../data/agents';
import { categories, dayMilliseconds, pendingCategoryLabel, type Dates, type TaskCategory, type TaskStats } from '../data/dispatch';
import { authorizationScene, sceneHash } from '../data/interiors';
import { element } from '../scripts/render-record';
import { metricAmount } from './dispatch-sunburst';
import { sharePercentages, type ShareSegment } from '../data/dispatch-directions';

const colorFor = (id: TaskCategory) => categories[id].color;
const ids = Object.keys(categories) as TaskCategory[];
const dateLabel = new Intl.DateTimeFormat('en', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' });
const pageSize = 14;

function gradient(shares: NonNullable<WorkReport['shares']>) {
  const present = ids.filter((id) => shares[id] > 0);
  let position = 0;
  let blend = 0;
  const stops: string[] = [];
  for (const [index, id] of present.entries()) {
    const start = position + blend;
    position += shares[id] * 100;
    const next = present[index + 1];
    blend = next && (id === 'minigame' || next === 'minigame') ? Math.min(.7, shares[id] * 15, shares[next] * 15) : 0;
    stops.push(`${colorFor(id)} ${start}%`, `${colorFor(id)} ${position - blend}%`);
  }
  return 'linear-gradient(90deg, ' + stops.join(', ') + ')';
}

export function shareDisplay(segments: ShareSegment[], background?: string) {
  const labels = sharePercentages(segments);
  const display = element('span', 'work-share-display');
  const legend = element('span', 'work-share-legend');
  const bar = element('span', 'work-mix-bar');
  if (background) bar.style.backgroundImage = background;
  for (const [index, segment] of segments.entries()) {
    const title = segment.name + ' · ' + labels[index];
    const label = element('span', '', segment.name);
    label.style.setProperty('--share-color', segment.color);
    label.title = title;
    legend.append(label);
    if (!segment.share) continue;
    const fill = element('span', 'work-share-segment', labels[index]);
    fill.style.setProperty('--share-width', segment.share * 100 + '%');
    if (!background) fill.style.background = segment.color;
    fill.toggleAttribute('data-small', segment.share < .09);
    fill.title = title;
    bar.append(fill);
  }
  bar.setAttribute('aria-label', segments.map(({ name }, index) => name + ' ' + labels[index]).join(', '));
  display.append(legend, bar);
  return display;
}

function clock(offset: number) {
  const seconds = Math.floor(offset / 1000);
  const fields = [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60];
  if (seconds % 60) fields.push(seconds % 60);
  return fields.map((part) => String(part).padStart(2, '0')).join(':');
}

function timelineTooltip() {
  const card = element('div', 'work-timeline-tooltip');
  card.id = 'work-timeline-tooltip';
  card.setAttribute('role', 'tooltip');
  card.setAttribute('popover', 'manual');
  let owner: HTMLElement | undefined;
  let dismiss: ReturnType<typeof setTimeout> | undefined;

  function hide() {
    clearTimeout(dismiss);
    owner?.removeAttribute('aria-describedby');
    owner = undefined;
    if (card.matches(':popover-open')) card.hidePopover();
  }

  function bind(target: HTMLElement, color: string, label: string, detail: string, conversations: string[] = []) {
    target.tabIndex = 0;
    target.setAttribute('aria-label', label);
    const show = (x: number, y: number) => {
      if (!card.isConnected) return;
      clearTimeout(dismiss);
      if (owner !== target) {
        owner?.removeAttribute('aria-describedby');
        owner = target;
        card.style.setProperty('--tooltip-color', color);
        card.replaceChildren(element('strong', '', label), element('p', '', detail));
        if (conversations.length) {
          const list = element('ul', '');
          list.append(...conversations.map((title) => element('li', '', title)));
          card.append(list);
        }
        target.setAttribute('aria-describedby', card.id);
      }
      if (!card.matches(':popover-open')) card.showPopover();
      const { width, height } = card.getBoundingClientRect();
      const edge = 8, gap = 12;
      const left = Math.max(edge, Math.min(x + gap, window.innerWidth - width - edge));
      const top = y + gap + height <= window.innerHeight - edge ? y + gap : Math.max(edge, y - height - gap);
      card.style.left = left + 'px';
      card.style.top = top + 'px';
    };
    target.addEventListener('pointerenter', (event) => show(event.clientX, event.clientY));
    target.addEventListener('pointerleave', () => {
      if (owner === target && !target.matches(':focus-visible')) dismiss = setTimeout(hide, 140);
    });
    target.addEventListener('focus', () => {
      const bounds = target.getBoundingClientRect();
      show(bounds.left + bounds.width / 2, bounds.bottom);
    });
    target.addEventListener('blur', () => { if (owner === target) hide(); });
  }

  card.addEventListener('pointerenter', () => clearTimeout(dismiss));
  card.addEventListener('pointerleave', () => { if (!owner?.matches(':focus-visible')) hide(); });
  return { card, hide, bind };
}

type TooltipBinder = ReturnType<typeof timelineTooltip>['bind'];

function piece([from, to]: ClockSpan, color: string, label: string, bind: TooltipBinder, conversations?: string[]) {
  const segment = element('span', 'work-timeline-piece');
  segment.style.setProperty('--span-from', from / dayMilliseconds * 100 + '%');
  segment.style.setProperty('--span-size', (to - from) / dayMilliseconds * 100 + '%');
  segment.style.setProperty('--span-color', color);
  segment.setAttribute('role', 'img');
  bind(segment, color, label, clock(from) + '–' + clock(to) + ' · ' + metricAmount('milliseconds', to - from), conversations);
  return segment;
}

function timelineDay(day: WorkDay, titles: WorkReport['conversationTitles'], bind: TooltipBinder) {
  const row = element('div', 'work-timeline-day');
  const label = element('div', 'work-timeline-label');
  const date = element('time', '', dateLabel.format(new Date(day.date + 'T12:00:00Z')));
  date.dateTime = day.date;
  label.append(date, element('span', '', day.reason ?? (day.work.length ? 'Workday' : 'No paired punches')));
  const chart = element('div', 'work-timeline-tracks');
  const work = element('div', 'work-timeline-work');
  let start = 0;
  const workDescription: string[] = [];
  for (const [from, to] of day.work) {
    if (start < from) work.append(piece([start, from], 'var(--timeline-off)', 'Off work', bind));
    work.append(piece([from, to], 'var(--timeline-work)', 'At work', bind));
    workDescription.push(clock(from) + '–' + clock(to));
    start = to;
  }
  if (start < day.visibleUntil) work.append(piece([start, day.visibleUntil], 'var(--timeline-off)', 'Off work', bind));
  chart.append(work);
  for (const id of ids) {
    const lane = element('div', 'work-timeline-lane');
    lane.append(...day.activity[id].map(({ from, to, conversationIds }) => piece([from, to], colorFor(id), categories[id].title, bind,
      conversationIds.map((id) => titles[id] || 'Agent task ' + id.slice(-6)))));
    chart.append(lane);
  }
  const elapsed = element('p', 'work-timeline-elapsed', day.elapsed ? metricAmount('milliseconds', day.elapsed) : '—');
  const breakdown = metricAmount('milliseconds', day.workElapsed) + ' at work · '
    + metricAmount('milliseconds', day.elapsed - day.workElapsed) + ' off work';
  if (day.elapsed) bind(elapsed, 'var(--timeline-work)', 'Agent elapsed · ' + elapsed.textContent, breakdown);
  chart.setAttribute('role', 'group');
  chart.setAttribute('aria-label', (workDescription.length ? 'Work intervals ' + workDescription.join(', ') : 'Entire recorded day off work')
    + '. ' + (day.elapsed ? 'Agent ' + breakdown : 'No agent elapsed time'));
  row.append(label, chart, elapsed);
  return row;
}

export function createWorkAnalysis(personal: HTMLElement) {
  const summary = element('figure', 'dispatch-chart work-mix');
  summary.append(element('figcaption', '', 'Work-weighted focus'));
  const pendingLane = element('div', 'dispatch-pending-lane');
  pendingLane.hidden = true;
  const mix = element('div', 'work-mix-body');
  const formula = element('p', 'work-mix-rule', `${workWeights.work} at work · ${workWeights.off} off work`);
  summary.append(pendingLane, mix, formula, personal);
  const details = element('details', 'dispatch-details work-timeline-details');
  const heading = element('summary', '', 'Work hours and Agent timeline');
  const period = element('span', 'dispatch-detail-period');
  heading.append(period);
  const timeline = element('div', 'work-timeline');
  const tooltip = timelineTooltip();
  details.append(heading, timeline, tooltip.card);
  let key = '';
  let report: WorkReport | undefined;
  let pendingTasks: TaskStats[] = [];
  let onAssignCategory: ((id: string, category: TaskCategory | null) => void) | undefined;
  let message = 'Reading attendance…';
  let page = 0;

  function drawTimeline() {
    tooltip.hide();
    if (!details.open) return;
    timeline.replaceChildren();
    if (!report?.days.length) {
      timeline.append(statusNote(report ? 'No past dates in this range.' : message));
      return;
    }
    const subset = report.days.slice(page * pageSize, (page + 1) * pageSize);
    const head = element('div', 'work-timeline-head');
    const legend = element('div', 'work-timeline-legend');
    for (const [label, color] of [['At work', 'var(--timeline-work)'], ['Off work', 'var(--timeline-off)'], ...ids.map((id) => [categories[id].title, colorFor(id)])]) {
      const item = element('span', '', label);
      const mark = element('i', '');
      mark.style.backgroundColor = color;
      item.prepend(mark);
      legend.append(item);
    }
    head.append(legend);
    if (report.days.length > pageSize) {
      const buttons = element('div', 'work-timeline-pages');
      for (const [direction, label, disabled] of [[-1, 'Earlier', page === 0], [1, 'Later', (page + 1) * pageSize >= report.days.length]] as const) {
        const button = element('button', 'dispatch-button', label);
        button.type = 'button';
        button.disabled = disabled;
        button.addEventListener('click', () => {
          page += direction;
          drawTimeline();
          const available = [...timeline.querySelectorAll<HTMLButtonElement>('.work-timeline-pages button:enabled')];
          (available.find((item) => item.textContent === label) ?? available[0])?.focus({ preventScroll: true });
        });
        buttons.append(button);
      }
      head.append(buttons);
    }
    const ruler = element('div', 'work-timeline-ruler');
    ruler.append(element('span', '', 'Asia/Shanghai'));
    const ticks = element('div', 'work-timeline-ticks');
    for (const hour of [0, 4, 8, 12, 16, 20, 24]) ticks.append(element('span', '', clock(hour * 3_600_000)));
    ruler.append(ticks, element('span', '', 'Elapsed'));
    const titles = report.conversationTitles;
    timeline.append(head, ruler, ...subset.map((day) => timelineDay(day, titles, tooltip.bind)));
    if (report.missingHolidayYear) timeline.append(element('p', 'dispatch-muted', 'Some dates are outside the published holiday calendar. Saturday and Sunday still count as off work.'));
  }

  function statusNote(text: string) {
    const note = element('p', 'dispatch-muted');
    if (/authorization|token|credential/i.test(text)) {
      const manage = element('a', 'text-link', 'Manage authorization ↗');
      manage.href = '/' + sceneHash(authorizationScene);
      note.append(text + ' ', manage);
    } else {
      note.textContent = text;
    }
    return note;
  }

  function drawPendingLane() {
    if (!pendingTasks.length) {
      pendingLane.hidden = true;
      pendingLane.replaceChildren();
      return;
    }
    pendingLane.hidden = false;
    const head = element('div', 'dispatch-pending-head');
    head.append(
      element('span', 'dispatch-pending-badge', pendingCategoryLabel),
      element('strong', '', `${pendingTasks.length} 个新增会话待归类`),
    );
    const list = element('ul', 'dispatch-pending-list');
    for (const task of pendingTasks) {
      const item = element('li', 'dispatch-pending-item');
      const provider: AgentProvider = task.provider ?? 'codex';
      const titleWrap = element('span', 'dispatch-pending-title');
      const badge = element('span', 'dispatch-agent-badge', agentLabel(provider));
      badge.dataset.agent = provider;
      titleWrap.append(badge, ' ', task.title);
      titleWrap.title = task.title;
      const select = element('select', 'dispatch-pending-select');
      select.dataset.pending = 'true';
      select.setAttribute('aria-label', 'Assign Category 1 for ' + task.title);
      select.append(new Option(pendingCategoryLabel, ''));
      for (const id of ids) select.append(new Option(categories[id].title, id));
      select.value = '';
      select.addEventListener('change', () => {
        if (!select.value) return;
        onAssignCategory?.(task.id, select.value as TaskCategory);
      });
      item.append(titleWrap, select);
      list.append(item);
    }
    pendingLane.replaceChildren(head, list);
  }

  function draw() {
    drawPendingLane();
    const shares = report?.shares;
    if (!shares) {
      const emptyText = report
        ? (pendingTasks.length ? '当前会话均在上方「待分配」栏，分配后计入 Work-weighted focus。' : 'No agent activity in this range.')
        : message;
      mix.replaceChildren(statusNote(emptyText));
    } else {
      mix.replaceChildren(shareDisplay(ids.map((id) => ({ name: categories[id].title, color: colorFor(id), share: shares[id] })), gradient(shares)));
    }
    drawTimeline();
  }
  details.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || !tooltip.card.matches(':popover-open')) return;
    event.preventDefault();
    event.stopPropagation();
    tooltip.hide();
  });
  details.addEventListener('toggle', drawTimeline);
  draw();
  return {
    summary, details,
    setPending(tasks: TaskStats[], assignCategory: (id: string, category: TaskCategory | null) => void) {
      pendingTasks = tasks;
      onAssignCategory = assignCategory;
      draw();
    },
    pending(dates: Dates) {
      period.textContent = dates.from + ' – ' + dates.to;
      const next = dates.from + '/' + dates.to;
      if (key === next && report) return;
      if (key !== next) page = -1;
      key = next;
      report = undefined;
      message = 'Reading attendance…';
      draw();
    },
    update(result: WorkReport) {
      report = result;
      const last = Math.max(0, Math.ceil(result.days.length / pageSize) - 1);
      page = page < 0 ? last : Math.min(last, page);
      draw();
    },
    fail(error: string) { report = undefined; message = error; draw(); },
  };
}
