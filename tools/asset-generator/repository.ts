import { createDatabase, type Database } from '@gdk/browser-kit/db';
import { normalizeProject, type ArtProject } from './types';

const DATABASE_NAME = 'gdk:asset-generator';
const PROJECT_STORE = 'project';
const CURRENT_KEY = 'current';

interface StoredProject {
  project: ArtProject;
  revision: number;
}

export interface ArtRepository {
  load(): Promise<StoredProject | undefined>;
  save(project: ArtProject, expectedRevision: number): Promise<number>;
  close(): void;
}

export function createArtRepository(): ArtRepository {
  const db: Database = createDatabase({ name: DATABASE_NAME, version: 1, stores: [PROJECT_STORE] });
  return {
    async load() {
      const record = await db.get<StoredProject>(PROJECT_STORE, CURRENT_KEY);
      if (!record) return undefined;
      if (!Number.isSafeInteger(record.revision) || record.revision < 0) throw new Error('美术项目持久化修订号无效。');
      return { project: normalizeProject(record.project), revision: record.revision };
    },
    async save(project, expectedRevision) {
      const normalized = normalizeProject(project);
      if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0) throw new Error('保存基准修订号无效。');
      const result = await db.transaction<{ revision: number; conflict: boolean }>(PROJECT_STORE, 'readwrite', (tx, setResult) => {
        const store = tx.objectStore(PROJECT_STORE);
        const reading = store.get(CURRENT_KEY);
        reading.onsuccess = () => {
          const current = reading.result as StoredProject | undefined;
          const revision = current?.revision ?? 0;
          if (revision !== expectedRevision) {
            setResult({ revision, conflict: true });
            return;
          }
          const nextRevision = revision + 1;
          const writing = store.put({ project: normalized, revision: nextRevision } satisfies StoredProject, CURRENT_KEY);
          writing.onsuccess = () => setResult({ revision: nextRevision, conflict: false });
        };
      });
      if (result.conflict) throw new Error('项目已在另一个页面更新，请刷新后再保存。');
      return result.revision;
    },
    close: () => db.close(),
  };
}
