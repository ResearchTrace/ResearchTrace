import { exclusiveFiles } from './project-actions';
import { createInitialState, type AppState } from '../types';
import { migrateWorkspaceState, CURRENT_PROJECT_SCHEMA, CURRENT_WORKSPACE_SCHEMA } from './migration';

const STATE_KEY = 'researchtrace.state.v1';
export const PROJECT_STORE = 'workspace-state';
const PROJECT_STATE_ID = 'active-workspace-v1';
export const FILE_DB_NAME = 'researchtrace.local-files.v2';
export const FILE_STORE = 'pdf-and-text';
export const DB_VERSION = 3;

interface UnknownRecord {
  [key: string]: unknown;
}

function isRecord(value: unknown): value is UnknownRecord {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function isStateRecord(value: unknown): value is UnknownRecord & { projects: unknown[] } {
  return isRecord(value) && Array.isArray(value.projects);
}

function unwrapStateRecord(value: unknown): unknown {
  if (isStateRecord(value)) return value;
  if (isRecord(value) && isStateRecord(value.state)) return value.state;
  return undefined;
}

function storageState(state: AppState): AppState {
  const workspaceVersion = typeof state.schemaVersion === 'number' && Number.isFinite(state.schemaVersion)
    ? Math.max(CURRENT_WORKSPACE_SCHEMA, state.schemaVersion)
    : CURRENT_WORKSPACE_SCHEMA;
  const projects = Array.isArray(state.projects)
    ? state.projects.map((project) => ({
      ...project,
      schemaVersion: typeof project.schemaVersion === 'number' && Number.isFinite(project.schemaVersion)
        ? Math.max(CURRENT_PROJECT_SCHEMA, project.schemaVersion)
        : CURRENT_PROJECT_SCHEMA,
    }))
    : state.projects;
  // This is only a version stamp. It deliberately does not call a content migration.
  return { ...state, schemaVersion: workspaceVersion, projects };
}

function putWithKey(store: IDBObjectStore, value: object, key: IDBValidKey): void {
  if (store.keyPath === null) {
    store.put(value, key);
    return;
  }
  if (typeof store.keyPath === 'string') {
    store.put({ ...value, [store.keyPath]: key });
    return;
  }
  // An array key path is not used by the current schema. Let IndexedDB validate
  // the record using its existing key path rather than deleting or reshaping it.
  store.put(value);
}

function readStoreValue(db: IDBDatabase, storeName: string, key: IDBValidKey): Promise<unknown> {
  return new Promise((resolve, reject) => {
    try {
      const tx = db.transaction(storeName, 'readonly');
      const request = tx.objectStore(storeName).get(key);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error ?? new Error('读取本地课题失败。'));
      tx.onerror = () => reject(tx.error ?? new Error('读取本地课题失败。'));
      tx.onabort = () => reject(tx.error ?? new Error('读取本地课题已取消。'));
    } catch (error) {
      reject(error);
    }
  });
}

function readAllStoreValues(db: IDBDatabase, storeName: string): Promise<unknown[]> {
  return new Promise((resolve, reject) => {
    try {
      const tx = db.transaction(storeName, 'readonly');
      const request = tx.objectStore(storeName).getAll();
      request.onsuccess = () => resolve(Array.isArray(request.result) ? request.result : []);
      request.onerror = () => reject(request.error ?? new Error('读取旧课题记录失败。'));
      tx.onerror = () => reject(tx.error ?? new Error('读取旧课题记录失败。'));
      tx.onabort = () => reject(tx.error ?? new Error('读取旧课题记录已取消。'));
    } catch (error) {
      reject(error);
    }
  });
}

async function readPersistedState(db: IDBDatabase): Promise<unknown> {
  let directError: unknown;
  try {
    const direct = unwrapStateRecord(await readStoreValue(db, PROJECT_STORE, PROJECT_STATE_ID));
    if (direct !== undefined) return direct;
  } catch (error) {
    directError = error;
  }

  try {
    const values = await readAllStoreValues(db, PROJECT_STORE);
    for (const value of values) {
      const candidate = unwrapStateRecord(value);
      if (candidate !== undefined) return candidate;
    }
  } catch (error) {
    if (directError !== undefined) throw directError;
    throw error;
  }
  return undefined;
}

function hasRunningWorkflow(value: unknown): boolean {
  if (!isStateRecord(value)) return false;
  return value.projects.some((project) => isRecord(project) && isRecord(project.workflow) && project.workflow.status === 'running');
}

function shouldPersistReadMigration(value: unknown): boolean {
  if (!isStateRecord(value)) return false;
  if (value.schemaVersion !== CURRENT_WORKSPACE_SCHEMA || hasRunningWorkflow(value)) return true;
  return value.projects.some((project) => isRecord(project) && project.schemaVersion !== CURRENT_PROJECT_SCHEMA);
}

function localStorageValue(): Storage | undefined {
  try {
    return typeof globalThis !== 'undefined' && globalThis.localStorage ? globalThis.localStorage : undefined;
  } catch {
    return undefined;
  }
}

export function loadState(): AppState {
  try {
    const storage = localStorageValue();
    const saved = storage?.getItem(STATE_KEY);
    return saved ? migrateWorkspaceState(JSON.parse(saved), true) : createInitialState();
  } catch {
    return createInitialState();
  }
}

export async function openFileDb(): Promise<IDBDatabase> {
  const factory = typeof globalThis !== 'undefined' ? globalThis.indexedDB : undefined;
  if (!factory) throw new Error('当前浏览器不支持本地 IndexedDB。');
  return new Promise((resolve, reject) => {
    const request = factory.open(FILE_DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      // Keep the v3 database name and both long-lived stores. Older databases
      // may have either store already; create only the missing one.
      if (!db.objectStoreNames.contains(FILE_STORE)) db.createObjectStore(FILE_STORE, { keyPath: 'paperId' });
      if (!db.objectStoreNames.contains(PROJECT_STORE)) db.createObjectStore(PROJECT_STORE);
    };
    request.onblocked = () => reject(new Error('IndexedDB 升级被其他旧页面阻塞；请关闭旧标签后刷新。'));
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => db.close();
      resolve(db);
    };
    request.onerror = () => reject(request.error ?? new Error('无法打开本地文件库。'));
  });
}

export async function saveState(state: AppState, removed?: AppState['projects'][number]): Promise<void> {
  const db = await openFileDb();
  const stored = storageState(state);
  try {
    await new Promise<void>((resolve, reject) => {
      try {
        const tx = db.transaction(removed ? [PROJECT_STORE, FILE_STORE] : PROJECT_STORE, 'readwrite');
        try {
          putWithKey(tx.objectStore(PROJECT_STORE), stored, PROJECT_STATE_ID);
          if (removed) {
            const files = tx.objectStore(FILE_STORE);
            for (const id of exclusiveFiles(state, removed)) files.delete(id);
          }
        } catch (error) { tx.abort(); throw error; }
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error ?? new Error('保存本地课题失败。'));
        tx.onabort = () => reject(tx.error ?? new Error('本地课题写入已取消。'));
      } catch (error) {
        reject(error);
      }
    });
  } finally {
    db.close();
  }
}

let saveQueue: Promise<void> = Promise.resolve();
export function queueSave(state: AppState, removed?: AppState['projects'][number]): Promise<void> {
  const current = saveQueue.then(() => saveState(state, removed));
  saveQueue = current.catch(() => undefined);
  return current;
}

export async function loadPersistedState(): Promise<AppState> {
  let db: IDBDatabase | undefined;
  try {
    db = await openFileDb();
    const stored = db.objectStoreNames.contains(PROJECT_STORE) ? await readPersistedState(db) : undefined;
    db.close();
    db = undefined;
    if (stored && isStateRecord(stored)) {
      const migrated = migrateWorkspaceState(stored, true);
      // Do not replace a malformed/empty legacy record with the initial project.
      // A valid record is written through saveState, which does no content migration.
      if (shouldPersistReadMigration(stored) && stored.projects.length > 0) await saveState(migrated);
      try { localStorageValue()?.removeItem(STATE_KEY); } catch { /* ignore */ }
      return migrated;
    }
    const legacy = loadState();
    await saveState(legacy);
    try { localStorageValue()?.removeItem(STATE_KEY); } catch { /* ignore */ }
    return legacy;
  } catch (error) {
    db?.close();
    throw error;
  }
}

export interface StoredPdf {
  paperId: string;
  fileName: string;
  blob: Blob;
  fileHash?: string;
  pages: Array<{ page: number; text: string }>;
  savedAt: string;
}

function isBlob(value: unknown): value is Blob {
  return typeof Blob !== 'undefined' && value instanceof Blob;
}

function normalizePages(value: unknown): Array<{ page: number; text: string }> {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item, index) => {
    if (typeof item === 'string') return [{ page: index + 1, text: item }];
    if (!isRecord(item)) return [];
    const text = typeof item.text === 'string' ? item.text : typeof item.content === 'string' ? item.content : undefined;
    if (text === undefined) return [];
    const pageValue = item.page ?? item.pageNumber ?? item.number;
    const parsedPage = typeof pageValue === 'number' ? pageValue : typeof pageValue === 'string' && pageValue.trim() ? Number(pageValue) : NaN;
    const page = Number.isInteger(parsedPage) ? parsedPage : index + 1;
    return [{ ...item, page, text } as { page: number; text: string }];
  });
}

/** Normalize only the runtime shape needed by readers; never write this result back automatically. */
export function normalizeStoredPdfRecord(value: unknown, allowMissingBlob = false): StoredPdf | undefined {
  if (!isRecord(value) || typeof value.paperId !== 'string') return undefined;
  const blob = isBlob(value.blob) ? value.blob : undefined;
  if (!blob && !allowMissingBlob) return undefined;
  const next: UnknownRecord = {
    ...value,
    paperId: value.paperId,
    fileName: typeof value.fileName === 'string' ? value.fileName : `${value.paperId}.pdf`,
    pages: normalizePages(value.pages),
    savedAt: typeof value.savedAt === 'string' ? value.savedAt : new Date(0).toISOString(),
  };
  if (blob) next.blob = blob;
  else delete next.blob;
  return next as unknown as StoredPdf;
}

export async function saveStoredPdf(record: StoredPdf): Promise<void> {
  const db = await openFileDb();
  try {
    await new Promise<void>((resolve, reject) => {
      try {
        const tx = db.transaction(FILE_STORE, 'readwrite');
        putWithKey(tx.objectStore(FILE_STORE), record, record.paperId);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error ?? new Error('保存 PDF 失败。'));
        tx.onabort = () => reject(tx.error ?? new Error('PDF 写入中断。'));
      } catch (error) {
        reject(error);
      }
    });
  } finally {
    db.close();
  }
}

export async function getStoredPdf(paperId: string): Promise<StoredPdf | undefined> {
  const db = await openFileDb();
  try {
    const raw = await new Promise<unknown>((resolve, reject) => {
      try {
        const request = db.transaction(FILE_STORE, 'readonly').objectStore(FILE_STORE).get(paperId);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error ?? new Error('读取本地 PDF 失败。'));
      } catch (error) {
        reject(error);
      }
    });
    return normalizeStoredPdfRecord(raw);
  } finally {
    db.close();
  }
}

export async function deleteStoredPdf(paperId: string): Promise<void> {
  const db = await openFileDb();
  try {
    await new Promise<void>((resolve, reject) => {
      try {
        const tx = db.transaction(FILE_STORE, 'readwrite');
        tx.objectStore(FILE_STORE).delete(paperId);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error ?? new Error('移除 PDF 失败。'));
        tx.onabort = () => reject(tx.error ?? new Error('移除 PDF 已中断。'));
      } catch (error) {
        reject(error);
      }
    });
  } finally {
    db.close();
  }
}

export async function writeProjectSnapshot(projectId: string, project: AppState['projects'][number]): Promise<void> {
  const db = await openFileDb();
  try {
    await new Promise<void>((resolve, reject) => {
      try {
        const tx = db.transaction(PROJECT_STORE, 'readwrite');
        const store = tx.objectStore(PROJECT_STORE);
        const request = store.get(PROJECT_STATE_ID);
        request.onerror = () => reject(request.error ?? new Error('读取课题快照失败。'));
        request.onsuccess = () => {
          const previous = unwrapStateRecord(request.result);
          if (!isStateRecord(previous)) {
            tx.abort();
            return;
          }
          const projects = previous.projects.map((item) => isRecord(item) && item.id === projectId ? project : item);
          putWithKey(store, storageState({ ...previous, projects } as AppState), PROJECT_STATE_ID);
        };
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error ?? new Error('保存课题阶段失败。'));
        tx.onabort = () => reject(tx.error ?? new Error('保存课题阶段中断。'));
      } catch (error) {
        reject(error);
      }
    });
  } finally {
    db.close();
  }
}
