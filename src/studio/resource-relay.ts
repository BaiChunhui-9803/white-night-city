import type { RelayCapture, RelayDraft, RelayResource } from '../data/resource-relay';

const changeKey = 'wnight-resource-relay-change';
let connection: Promise<IDBDatabase> | undefined;

function database() {
  return connection ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('white-night-resource-relay', 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore('resources', { keyPath: 'id' });
      request.result.createObjectStore('drafts');
    };
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => { db.close(); connection = undefined; };
      resolve(db);
    };
    request.onerror = () => reject(request.error);
  }).catch((error) => { connection = undefined; throw error; });
}

async function request<T>(store: 'resources' | 'drafts', mode: IDBTransactionMode, use: (table: IDBObjectStore) => IDBRequest<T>) {
  const db = await database();
  return new Promise<T>((resolve, reject) => {
    const transaction = db.transaction(store, mode);
    const operation = use(transaction.objectStore(store));
    transaction.oncomplete = () => resolve(operation.result);
    transaction.onabort = () => reject(transaction.error ?? new Error('The resource tray could not be saved.'));
  });
}

function announce(kind: 'resources' | 'draft') {
  window.dispatchEvent(new CustomEvent(changeKey, { detail: kind }));
  try { localStorage.setItem(changeKey, kind + ':' + crypto.randomUUID()); } catch {}
}

export function watchRelay(kind: 'resources' | 'draft', listener: () => void, signal: AbortSignal) {
  window.addEventListener(changeKey, (event) => { if ((event as CustomEvent).detail === kind) listener(); }, { signal });
  window.addEventListener('storage', (event) => {
    if (event.key === changeKey && event.newValue?.startsWith(kind + ':')) listener();
  }, { signal });
}

export async function relayResources() {
  const items = await request('resources', 'readonly', (table) => table.getAll()) as RelayResource[];
  return items.sort((a, b) => b.capturedAt - a.capturedAt || a.id.localeCompare(b.id));
}

export function relayResourceCount() {
  return request('resources', 'readonly', (table) => table.count());
}

export async function addRelayResource(capture: RelayCapture) {
  if (!capture.sections.length) throw new Error('There is no content to transfer.');
  const resource: RelayResource = { ...capture, id: crypto.randomUUID(), capturedAt: Date.now() };
  await request('resources', 'readwrite', (table) => table.add(resource));
  announce('resources');
  return resource;
}

export async function removeRelayResource(id: string) {
  await request('resources', 'readwrite', (table) => table.delete(id));
  announce('resources');
}

export async function clearRelayResources() {
  await request('resources', 'readwrite', (table) => table.clear());
  announce('resources');
}

export async function restoreRelayResources(items: RelayResource[]) {
  if (!items.length) return;
  const db = await database();
  await new Promise<void>((resolve, reject) => {
    const transaction = db.transaction('resources', 'readwrite');
    const table = transaction.objectStore('resources');
    for (const item of items) table.put(item);
    transaction.oncomplete = () => resolve();
    transaction.onabort = () => reject(transaction.error ?? new Error('The resource tray could not be restored.'));
  });
  announce('resources');
}

const defaultDraft = (): RelayDraft => ({ title: 'White Night City report', items: [], updatedAt: 0 });

export async function readRelayDraft() {
  const draft = await request('drafts', 'readonly', (table) => table.get('active')) as RelayDraft | undefined;
  return draft ?? defaultDraft();
}

export async function updateRelayDraft(edit: (draft: RelayDraft) => void) {
  const db = await database();
  const saved = await new Promise<RelayDraft>((resolve, reject) => {
    const transaction = db.transaction('drafts', 'readwrite');
    const table = transaction.objectStore('drafts');
    const read = table.get('active');
    let draft: RelayDraft;
    read.onsuccess = () => {
      draft = read.result ?? defaultDraft();
      try { edit(draft); }
      catch (error) { reject(error); transaction.abort(); return; }
      draft.updatedAt = Date.now();
      table.put(draft, 'active');
    };
    transaction.oncomplete = () => resolve(draft);
    transaction.onabort = () => reject(transaction.error ?? new Error('The report draft could not be saved.'));
  });
  announce('draft');
  return saved;
}

export async function addRelayToReport(id: string) {
  const resource = await request('resources', 'readonly', (table) => table.get(id)) as RelayResource | undefined;
  if (!resource) throw new Error('This resource is no longer in the tray.');
  return updateRelayDraft((draft) => {
    if (!draft.items.some((item) => item.id === id)) draft.items.push(resource);
  });
}
