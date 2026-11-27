import { createDatabase } from '@gdk/browser-kit/db';
import type { LibraryItem, StoredFrame, StoredProject } from './types';

export const database = createDatabase({ name: 'gdk:frame-animator', version: 1, stores: ['project', 'library', 'meta'] });
let migration: Promise<void> | undefined;

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object') throw new Error('项目数据格式不正确');
  return value as Record<string, unknown>;
}

export function normalizeProject(value: unknown): StoredProject {
  const project = object(value);
  if (project.schemaVersion !== undefined && project.schemaVersion !== 1) throw new Error('不支持的项目版本');
  if (typeof project.name !== 'string' || !['loop', 'once', 'pingpong'].includes(project.loop as string)
    || !Array.isArray(project.frames) || project.frames.length > 10000) throw new Error('项目字段不正确');
  const frames: StoredFrame[] = project.frames.map((value: unknown) => {
    const frame = object(value);
    if (typeof frame.name !== 'string' || !(frame.blob instanceof Blob) || !frame.blob.size
      || typeof frame.durationMs !== 'number' || !Number.isFinite(frame.durationMs) || frame.durationMs <= 0
      || typeof frame.anchorX !== 'number' || !(frame.anchorX >= 0 && frame.anchorX <= 1)
      || typeof frame.anchorY !== 'number' || !(frame.anchorY >= 0 && frame.anchorY <= 1)) throw new Error('帧数据不正确');
    return { name: frame.name, blob: frame.blob, durationMs: frame.durationMs, anchorX: frame.anchorX, anchorY: frame.anchorY };
  });
  if (project.sheet !== undefined && !(project.sheet instanceof Blob)) throw new Error('源精灵表不正确');
  return { schemaVersion: 1, name: project.name, loop: project.loop as StoredProject['loop'], frames, sheet: project.sheet as Blob | undefined };
}

function normalizeLibrary(value: unknown): LibraryItem {
  const item = object(value);
  if (typeof item.id !== 'string' || !item.id || !Array.isArray(item.tags)
    || !item.tags.every((tag) => typeof tag === 'string') || typeof item.updatedAt !== 'number'
    || !Number.isFinite(item.updatedAt)) throw new Error('素材库数据不正确');
  return { ...normalizeProject(value), id: item.id, tags: item.tags as string[], updatedAt: item.updatedAt };
}

async function readLegacy(): Promise<{ project?: unknown; library: unknown[] }> {
  const db = await new Promise<IDBDatabase | undefined>((resolve, reject) => {
    const request = indexedDB.open('gamedevkit');
    let missing = false;
    request.onupgradeneeded = () => { missing = true; request.transaction!.abort(); };
    request.onerror = () => missing ? resolve(undefined) : reject(request.error);
    request.onblocked = () => reject(new Error('旧数据库被占用，请关闭其他旧版页面后重试'));
    request.onsuccess = () => resolve(request.result);
  });
  if (!db) return { library: [] };
  try {
    const stores = ['project', 'animLib'].filter((name) => db.objectStoreNames.contains(name));
    if (!stores.length) return { library: [] };
    return await new Promise((resolve, reject) => {
      const result: { project?: unknown; library: unknown[] } = { library: [] };
      const tx = db.transaction(stores, 'readonly');
      if (stores.includes('project')) {
        const request = tx.objectStore('project').get('frame-animator:current');
        request.onsuccess = () => { result.project = request.result; };
      }
      if (stores.includes('animLib')) {
        const request = tx.objectStore('animLib').getAll();
        request.onsuccess = () => { result.library = request.result; };
      }
      tx.oncomplete = () => resolve(result);
      tx.onabort = tx.onerror = () => reject(tx.error ?? new Error('旧项目读取失败'));
    });
  } finally { db.close(); }
}

export function migrateLegacyData(): Promise<void> {
  migration ??= (async () => {
    if (await database.get('meta', 'legacy-migrated')) return;
    const legacy = await readLegacy();
    const project = legacy.project === undefined ? undefined : normalizeProject(legacy.project);
    const library = legacy.library.map(normalizeLibrary);
    await database.transaction(['project', 'library', 'meta'], 'readwrite', (tx) => {
      const marker = tx.objectStore('meta').get('legacy-migrated');
      marker.onsuccess = () => {
        if (marker.result) return;
        if (project) {
          const store = tx.objectStore('project');
          const current = store.get('current');
          current.onsuccess = () => { if (current.result === undefined) store.put(project, 'current'); };
        }
        for (const item of library) {
          const store = tx.objectStore('library');
          const existing = store.get(item.id);
          existing.onsuccess = () => { if (existing.result === undefined) store.put(item, item.id); };
        }
        tx.objectStore('meta').put({ migratedAt: Date.now(), source: 'gamedevkit' }, 'legacy-migrated');
      };
    });
  })().catch((error: unknown) => { migration = undefined; throw error; });
  return migration;
}

let expectedRevision: number | undefined;
const conflictMessage = '其他页面已保存新版本，未覆盖该数据。请先下载恢复草稿，再刷新页面加载最新项目。';

export async function assertCurrentRevision(): Promise<void> {
  const current = await database.get<number>('meta', 'current-revision') ?? 0;
  if (expectedRevision !== undefined && current !== expectedRevision) throw new Error(conflictMessage);
}

export async function loadCurrentProject(): Promise<StoredProject | undefined> {
  await migrateLegacyData();
  let value: unknown;
  let revision = 0;
  await database.transaction(['project', 'meta'], 'readonly', (tx) => {
    const project = tx.objectStore('project').get('current');
    project.onsuccess = () => { value = project.result; };
    const version = tx.objectStore('meta').get('current-revision');
    version.onsuccess = () => { revision = version.result ?? 0; };
  });
  const project = value === undefined ? undefined : normalizeProject(value);
  expectedRevision = revision;
  return project;
}

export async function saveCurrentProject(input: StoredProject): Promise<void> {
  await migrateLegacyData();
  const project = normalizeProject(input);
  let revision = 0;
  let failure: unknown;
  try {
    await database.transaction(['project', 'meta'], 'readwrite', (tx) => {
      const version = tx.objectStore('meta').get('current-revision');
      version.onsuccess = () => {
        try {
          const current = version.result ?? 0;
          if (expectedRevision !== undefined && current !== expectedRevision) throw new Error(conflictMessage);
          revision = current + 1;
          tx.objectStore('project').put(project, 'current');
          tx.objectStore('meta').put(revision, 'current-revision');
        } catch (error) {
          failure = error;
          tx.abort();
        }
      };
    });
  } catch (error) { throw failure ?? error; }
  expectedRevision = revision;
}

export async function listLibrary(): Promise<LibraryItem[]> {
  await migrateLegacyData();
  return (await database.getAll('library')).map(normalizeLibrary).sort((a, b) => b.updatedAt - a.updatedAt);
}

export async function saveLibrary(project: StoredProject, tags: string[]): Promise<string> {
  await migrateLegacyData();
  const id = crypto.randomUUID();
  await database.put('library', id, normalizeLibrary({ ...project, id, tags, updatedAt: Date.now() }));
  return id;
}

export async function removeLibrary(id: string): Promise<void> {
  await migrateLegacyData();
  await database.delete('library', id);
}

export function closeRepository(): void {
  database.close();
  migration = undefined;
  expectedRevision = undefined;
}
