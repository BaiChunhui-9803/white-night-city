import { agentConversationHref, agentLabel, type AgentProvider } from '../data/agents';
import { skillEvidenceSignals, type ActivityReport } from './skill-types';
import { element } from '../scripts/render-record';
import { refreshLabel } from '../data/refresh';

const dateFormat = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Shanghai', dateStyle: 'medium', timeStyle: 'medium', hourCycle: 'h23',
});
const methodLabels: Record<string, string> = {
  'structured-read': 'Codex structured read',
  'powershell-read': 'PowerShell read + confirmed output',
  'typed-skill': 'Codex skill attachment',
  'legacy-read': 'Earlier local scan',
  'antigravity-read-file': 'Antigravity file read',
  'antigravity-powershell-read': 'Antigravity PowerShell read + confirmed output',
  'xunji-codex-read': 'Xunji read-only check in Codex',
  'xunji-antigravity-read': 'Xunji read-only check in Antigravity',
  'xunji-dispatch-read': 'Dispatch Xunji read',
  'mailmaster-self-send': 'MailMaster self-delivery',
};
type Group = ActivityReport['ranking'][number];
type Cell = { skill: Group; x: number; y: number; width: number; height: number };

export function treemap(groups: Group[], x = 0, y = 0, width = 520, height = 205): Cell[] {
  if (!groups.length) return [];
  if (groups.length === 1) return [{ skill: groups[0], x, y, width, height }];
  const total = groups.reduce((sum, item) => sum + item.count, 0);
  let split = 1;
  let amount = groups[0].count;
  while (split < groups.length - 1 && Math.abs(total / 2 - (amount + groups[split].count)) < Math.abs(total / 2 - amount)) {
    amount += groups[split++].count;
  }
  const part = amount / total;
  if (width >= height) {
    const first = width * part;
    return [...treemap(groups.slice(0, split), x, y, first, height),
      ...treemap(groups.slice(split), x + first, y, width - first, height)];
  }
  const first = height * part;
  return [...treemap(groups.slice(0, split), x, y, width, first),
    ...treemap(groups.slice(split), x, y + first, width, height - first)];
}

function control(label: string, action: () => void, disabled = false) {
  const button = element('button', 'workshop-action', label);
  button.type = 'button';
  button.disabled = disabled;
  button.addEventListener('click', action);
  return button;
}

interface ActivityControls {
  skill: string;
  choose: (id: string) => void;
  page: (page: number) => void;
  viewSkill: (id: string) => void;
}

function showTreemap(report: ActivityReport, ui: ActivityControls) {
  const section = element('section', 'skill-treemap-section');
  const header = element('header', 'skill-activity-heading');
  header.append(element('h3', '', 'Frequency treemap'));
  if (ui.skill) header.append(control('Show all skills', () => ui.choose('')));
  section.append(header);
  if (!report.ranking.length) {
    section.append(element('p', 'skills-muted', report.lastSync ? 'No evidence matches this period and source.' : 'Waiting for the first scan of saved sessions.'));
    return section;
  }
  const map = element('div', 'skill-treemap');
  map.setAttribute('aria-label', 'Skills sized by observed turns or executions');
  for (const [index, box] of treemap(report.ranking).entries()) {
    const item = box.skill;
    const cell = element('button', 'skill-treemap-cell');
    cell.type = 'button';
    cell.style.left = (box.x / 520 * 100) + '%';
    cell.style.top = (box.y / 205 * 100) + '%';
    cell.style.width = (box.width / 520 * 100) + '%';
    cell.style.height = (box.height / 205 * 100) + '%';
    cell.style.setProperty('--tile-hue', String((169 + 47 * index) % 360));
    cell.dataset.compact = String(box.width < 72 || box.height < 45);
    cell.setAttribute('aria-label', item.name + ', ' + item.count + ' records');
    cell.setAttribute('aria-pressed', String(item.id === ui.skill));
    cell.title = item.name + ' · ' + item.count;
    cell.append(element('strong', '', item.name), element('span', '', String(item.count)));
    cell.addEventListener('click', () => ui.choose(item.id === ui.skill ? '' : item.id));
    map.append(cell);
  }
  section.append(map);
  return section;
}

function showTimeline(report: ActivityReport) {
  const section = element('section', 'skill-timeline');
  section.append(element('h3', '', 'Daily activity'));
  const chart = element('div', 'skill-chart');
  chart.style.setProperty('--columns', String(report.days.length));
  chart.setAttribute('role', 'list');
  chart.setAttribute('aria-label', 'Observed daily records');
  const maximum = Math.max(1, ...report.days.map((day) => day.count));
  for (const day of report.days) {
    const bar = element('div', 'skill-chart-day');
    bar.setAttribute('role', 'listitem');
    bar.setAttribute('aria-label', day.date + ': ' + day.count);
    bar.title = day.date + ' · ' + day.count;
    bar.dataset.empty = String(day.count === 0);
    bar.style.setProperty('--bar-height', String(day.count / maximum * 100) + '%');
    const show = report.days.length === 7 || day.date.endsWith('-01') || day.date === report.start || day.date === report.end;
    bar.append(element('i', ''), element('span', '', show ? day.date.slice(5) : ''));
    chart.append(bar);
  }
  section.append(chart);
  return section;
}

function showLogs(report: ActivityReport, ui: ActivityControls) {
  const section = element('section', 'skill-log');
  const item = report.ranking.find((entry) => entry.id === ui.skill);
  const header = element('header', 'skill-activity-heading');
  header.append(element('h3', '', item ? item.name + ' · Event log' : 'Event log'), element('span', '', report.log.total + ' events · Asia/Shanghai'));
  section.append(header);
  if (!report.log.rows.length) {
    section.append(element('p', 'skills-muted', 'No matching events.'));
    return section;
  }
  const wrapper = element('div', 'skill-log-overflow');
  const table = element('table', 'skill-log-table');
  const headings = element('tr', '');
  for (const name of ['Time', 'Skill', 'Conversation', 'Evidence']) {
    const th = element('th', '', name);
    th.scope = 'col';
    headings.append(th);
  }
  const head = element('thead', '');
  head.append(headings);
  table.append(head);
  const list = element('tbody', '');
  for (const event of report.log.rows) {
    const provider: AgentProvider = event.provider ?? 'codex';
    const row = element('tr', '');
    row.dataset.signal = event.signal;
    const when = element('td', '');
    const time = element('time', '', event.at === null ? event.day : dateFormat.format(event.at));
    time.dateTime = event.at === null ? event.day : new Date(event.at).toISOString();
    when.append(time);
    if (event.at === null) when.append(element('small', '', 'Date only'));
    const skill = element('td', '');
    const name = element('button', 'skill-log-skill', event.skillName);
    name.type = 'button';
    name.addEventListener('click', () => ui.viewSkill(event.skillId));
    skill.append(name);
    const conversation = element('td', '');
    const agentBadge = element('span', 'skill-agent-badge', agentLabel(provider));
    agentBadge.dataset.agent = provider;
    if (event.threadId && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(event.threadId)) {
      const thread = element('a', 'skill-thread', event.threadTitle || (agentLabel(provider) + ' conversation ' + event.threadId.slice(-7)));
      thread.href = agentConversationHref(event.threadId, provider);
      thread.title = agentLabel(provider) + ' · ' + event.threadId;
      conversation.append(agentBadge, ' ', thread);
    } else {
      const origin = event.method === 'xunji-dispatch-read' ? 'Dispatch dashboard'
        : event.method === 'mailmaster-self-send' ? 'MailMaster' : 'Unavailable';
      conversation.append(agentBadge, ' ', element('span', '', origin));
    }
    if (event.turnId) {
      const turn = element('small', '', 'Turn ' + event.turnId.slice(-8));
      turn.title = event.turnId;
      conversation.append(turn);
    }
    const evidence = element('td', '');
    const badge = element('span', 'skill-evidence-badge', skillEvidenceSignals[event.signal] ?? 'Local event');
    evidence.append(badge, element('small', '', [methodLabels[event.method] ?? 'Local capture', event.outcome].filter(Boolean).join(' · ')));
    row.append(when, skill, conversation, evidence);
    list.append(row);
  }
  table.append(list);
  wrapper.append(table);
  section.append(wrapper);
  const pages = Math.ceil(report.log.total / report.log.pageSize);
  if (pages > 1) {
    const toolbar = element('div', 'skill-log-pages');
    toolbar.append(control('Previous', () => ui.page(report.log.page - 1), report.log.page <= 1),
      element('span', '', String(report.log.page) + ' / ' + pages),
      control('Next', () => ui.page(report.log.page + 1), report.log.page >= pages));
    section.append(toolbar);
  }
  return section;
}

export function drawActivity(target: HTMLElement, report: ActivityReport, ui: ActivityControls) {
  target.replaceChildren();
  const totals = element('div', 'skill-activity-totals');
  for (const [value, label] of [[report.total, 'Observed turns & runs'], [report.bySignal['skill-executed'], 'Verified runs'], [report.activeSkills, 'Skills observed']]) {
    const cell = element('div', '');
    cell.append(element('strong', '', String(value)), element('span', '', String(label)));
    totals.append(cell);
  }
  const period = element('div', 'skill-period');
  period.append(element('span', '', report.start + ' – ' + report.end));
  if (report.byProvider) {
    period.append(element('small', '', 'Codex ' + report.byProvider.codex + ' · Antigravity ' + report.byProvider.antigravity));
  }
  period.append(element('small', '', report.automatic ? 'Auto scan every ' + refreshLabel(report.intervalSeconds) + ' · Agency' : 'Automatic scan off · Agency'));
  if (report.lastSync) {
    period.append(element('small', '', report.lastSync.files + ' sessions checked · ' + dateFormat.format(new Date(report.lastSync.at))
      + (report.lastSync.limited ? ' · Partial scan' : '')));
  }
  totals.append(period);
  const overview = element('div', 'skill-activity-overview');
  overview.append(showTreemap(report, ui), showTimeline(report));
  target.append(totals, overview, showLogs(report, ui));
}
