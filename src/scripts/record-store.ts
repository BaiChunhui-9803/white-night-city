import type { CityPlace } from '../data/world';
import type { CityRecord } from '../data/interiors';

type BuildingPayload = CityPlace & Partial<Pick<CityRecord, 'floors' | 'layout'>>;
export interface RecordResult { record: BuildingPayload; source: 'network' | 'memory' | 'session'; }
interface Entry { storedAt: number; record: BuildingPayload; }
interface StoreOptions { fetcher?: typeof fetch; storage?: Storage | null; now?: () => number; ttl?: number; live?: boolean; }

function isRecord(value: unknown, id: string): value is CityPlace {
  if (!value || typeof value !== 'object') return false;
  const item = value as Record<string, unknown>;
  return item.id === id && ['name', 'number', 'category', 'english', 'summary', 'introduction', 'accent'].every((key) => typeof item[key] === 'string')
    && ['research', 'personal', 'neutral'].includes(String(item.district)) && Array.isArray(item.cards)
    && item.cards.every((card) => card && typeof card === 'object' && ['label', 'title', 'text'].every((key) => typeof card[key] === 'string')
      && (card.tags === undefined || Array.isArray(card.tags) && card.tags.every((tag: unknown) => typeof tag === 'string'))
      && (card.href === undefined || typeof card.href === 'string') && (card.linkText === undefined || typeof card.linkText === 'string'));
}

export class RecordStore {
  private version: string;
  private fetcher: typeof fetch;
  private storage: Storage | null;
  private now: () => number;
  private ttl: number;
  private live: boolean;
  private memory = new Map<string, Entry>();
  private pending = new Map<string, Promise<RecordResult>>();
  private generations = new Map<string, number>();

  constructor(version: string, options: StoreOptions = {}) {
    this.version = version;
    this.fetcher = options.fetcher ?? globalThis.fetch.bind(globalThis);
    this.storage = options.storage ?? null;
    this.now = options.now ?? Date.now;
    this.ttl = options.ttl ?? 5 * 60 * 1000;
    this.live = options.live ?? false;
  }
  private key(id: string) { return `wnc:record:${this.version}:${id}`; }
  private fresh(entry: Entry | undefined, id: string): entry is Entry {
    return !!entry && Number.isFinite(entry.storedAt) && entry.storedAt <= this.now() && this.now() - entry.storedAt < this.ttl && isRecord(entry.record, id);
  }
  private cached(id: string): RecordResult | null {
    const memory = this.memory.get(id);
    if (this.fresh(memory, id)) return { record: memory.record, source: 'memory' };
    try {
      const raw = this.storage?.getItem(this.key(id));
      const session = raw ? JSON.parse(raw) as Entry : undefined;
      if (this.fresh(session, id)) { this.memory.set(id, session); return { record: session.record, source: 'session' }; }
    } catch { /* Storage can be disabled or contain an interrupted write. */ }
    return null;
  }
  load(id: string, refresh = false): Promise<RecordResult> {
    if (!refresh) {
      const cached = this.cached(id);
      if (cached) return Promise.resolve(cached);
      const pending = this.pending.get(id);
      if (pending) return pending;
    }
    const generation = (this.generations.get(id) ?? 0) + 1;
    const requestedVersion = this.version;
    this.generations.set(id, generation);
    const request: Promise<RecordResult> = this.fetcher(`/records/${encodeURIComponent(id)}.json?v=${encodeURIComponent(this.version)}`, {
      cache: refresh ? 'reload' : 'default', signal: AbortSignal.timeout(12000),
    }).then(async (response) => {
      if (!response.ok) throw new Error(`Room unavailable (${response.status}).`);
      const payload = await response.json();
      if (payload.version !== this.version) {
        if (this.live && this.version === requestedVersion && this.generations.get(id) === generation
          && typeof payload.version === 'string' && /^[a-f0-9]{12}$/.test(payload.version) && isRecord(payload.record, id)) {
          this.version = payload.version;
          this.memory.clear();
        } else {
          throw new Error('The building contents have changed. Reload the city to see the latest entries.');
        }
      }
      if (!isRecord(payload.record, id)) throw new Error('The building record is incomplete.');
      // A slow prefetch must not replace the result of a newer explicit refresh.
      if (this.generations.get(id) === generation) {
        const entry = { record: payload.record, storedAt: this.now() };
        this.memory.set(id, entry);
        try { this.storage?.setItem(this.key(id), JSON.stringify(entry)); } catch {}
      }
      return { record: payload.record, source: 'network' as const };
    }).finally(() => { if (this.pending.get(id) === request) this.pending.delete(id); });
    this.pending.set(id, request);
    return request;
  }
  prefetch(id: string) { void this.load(id).catch(() => {}); }
}
