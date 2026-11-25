import type { AgentProvider } from './agents.ts';
import type { ExperimentArchive, ExperimentBoard, ExperimentGroup, ExperimentJob, ExperimentRequest, ExperimentServer } from './experiment-console.ts';

export type ExperimentRecord = { key: string } & (
  { kind: 'request'; request: ExperimentRequest }
  | { kind: 'job'; job: ExperimentJob; server: ExperimentServer; request?: ExperimentRequest }
  | { kind: 'archive'; job: ExperimentArchive; server: ExperimentServer; request?: ExperimentRequest }
);

export type ExperimentRecordTab = 'queue' | 'archive';
export const requestRecordKey = (id: string) => 'request:' + id;
const serverRecordKey = (server: string, provider: string, id: string) => ['run', server, provider, id].join(':');
const receiptKey = (server: string | null, id: string) => (server ?? '') + '/' + id;

export function experimentRecords(board: ExperimentBoard, tab: ExperimentRecordTab): ExperimentRecord[] {
  const requests = new Map(board.requests.filter(({ target }) => target).map((item) => [receiptKey(item.target, item.spec.id), item]));
  const observed = new Set<string>();
  const record = (server: ExperimentServer, job: ExperimentJob | ExperimentArchive) => {
    const receipt = receiptKey(server.id, job.id);
    observed.add(receipt);
    const request = requests.get(receipt);
    return { server, request, key: request ? requestRecordKey(job.id) : serverRecordKey(server.id, job.provider, job.id) };
  };
  const records: ExperimentRecord[] = [];
  for (const server of board.servers) {
    const snapshot = server.snapshot;
    if (!snapshot) continue;
    for (const job of snapshot.jobs) {
      const metadata = record(server, job);
      if (tab === 'queue' && !job.archived) records.push({ ...metadata, kind: 'job', job });
    }
    for (const job of snapshot.archives) {
      const metadata = record(server, job);
      if (tab === 'archive') records.push({ ...metadata, kind: 'archive', job });
    }
  }
  if (tab === 'queue') {
    for (const request of board.requests) {
      if (!observed.has(receiptKey(request.target, request.spec.id))) records.push({ kind: 'request', request, key: requestRecordKey(request.spec.id) });
    }
  }
  return records;
}

export function experimentRecordRange(record: ExperimentRecord) {
  if (record.kind === 'request') return { start: record.request.created, end: record.request.updated };
  const { job, request } = record;
  const times = [...Object.values(job.times), ...(job.phases ?? []).flatMap(({ from, to }) => [from, to])];
  const stamps = times.map((value) => Date.parse(value ?? '')).filter(Number.isFinite);
  if (request) stamps.push(request.created);
  return { start: stamps.length ? Math.min(...stamps) : null, end: stamps.length ? Math.max(...stamps) : null };
}

export function experimentRecordProject(record: ExperimentRecord) {
  return record.kind === 'request' ? record.request.project : record.job.project;
}

interface GroupIdentity {
  key: string;
  title: string;
  kind: 'saved' | 'conversation' | 'ungrouped';
  conversationId?: string;
  conversationProvider?: AgentProvider;
  group?: ExperimentGroup;
}

export interface ExperimentRecordGroup extends GroupIdentity {
  start: number | null;
  end: number | null;
  records: ExperimentRecord[];
}

function fallbackGroup(board: ExperimentBoard, record: ExperimentRecord): GroupIdentity {
  const reference = board.codexReferences?.[record.key];
  if (!reference) return { key: 'ungrouped', title: '待关联 Agent 会话', kind: 'ungrouped' };
  return { key: 'conversation:' + reference.conversationId, title: reference.title,
    kind: 'conversation', conversationId: reference.conversationId, conversationProvider: reference.provider ?? 'codex' };
}

export function groupExperimentRecords(board: ExperimentBoard, records: ExperimentRecord[], includeEmpty = false) {
  const saved = new Map(board.groups.map((group) => [group.id, { key: 'group:' + group.id, title: group.conversationTitle || group.title,
    kind: 'saved', conversationId: group.conversationId ?? undefined, conversationProvider: group.conversationProvider, group }] as const));
  const groups = new Map<string, ExperimentRecordGroup>();
  function collect(identity: GroupIdentity) {
    const existing = groups.get(identity.key);
    if (existing) return existing;
    const group = { ...identity, start: null, end: null, records: [] };
    groups.set(identity.key, group);
    return group;
  }
  if (includeEmpty) for (const group of saved.values()) collect(group);
  const ranges = new Map(records.map((record) => [record, experimentRecordRange(record)]));
  for (const record of records) {
    const group = collect(saved.get(board.groupMembership[record.key]) ?? fallbackGroup(board, record));
    const { start, end } = ranges.get(record)!;
    if (start !== null) group.start = group.start === null ? start : Math.min(group.start, start);
    if (end !== null) group.end = group.end === null ? end : Math.max(group.end, end);
    group.records.push(record);
  }
  for (const group of groups.values()) {
    group.records.sort((a, b) => (ranges.get(a)?.start ?? Infinity) - (ranges.get(b)?.start ?? Infinity));
  }
  return [...groups.values()].sort((a, b) => (b.end ?? b.group?.created ?? 0) - (a.end ?? a.group?.created ?? 0) || a.title.localeCompare(b.title));
}
