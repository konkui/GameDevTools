import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { IDBFactory } from 'fake-indexeddb';
import { createDatabase } from '../packages/browser-kit/src/db';
import { closeRepository, database, listLibrary, loadCurrentProject, migrateLegacyData, normalizeProject, saveCurrentProject } from '../tools/frame-animator/repository';
import { encodeProjectFile, decodeProjectFile } from '../tools/frame-animator/projectFile';
import type { StoredProject } from '../tools/frame-animator/types';

beforeEach(() => { closeRepository(); globalThis.indexedDB = new IDBFactory(); });
afterEach(() => closeRepository());

function project(name = '示例'): StoredProject {
  return { schemaVersion: 1, name, loop: 'pingpong', frames: [
    { name: 'f', blob: new Blob(['frame'], { type: 'image/png' }), durationMs: 90, anchorX: 0.5, anchorY: 1 },
  ], sheet: new Blob(['source'], { type: 'image/webp' }) };
}

async function legacy() {
  const db = createDatabase({ name: 'gamedevkit', version: 1, stores: ['project', 'animLib'] });
  const { schemaVersion: _, ...old } = project('旧项目');
  await db.put('project', 'frame-animator:current', old);
  await db.put('animLib', 'legacy-id', { ...old, id: 'legacy-id', tags: ['test'], updatedAt: 100 });
  return db;
}

describe('私有仓储与非破坏迁移', () => {
  it('复制旧项目和素材库，保留源库并且重入不覆盖新修改', async () => {
    const old = await legacy();
    expect((await loadCurrentProject())?.name).toBe('旧项目');
    expect((await listLibrary()).map((item) => item.id)).toEqual(['legacy-id']);
    await saveCurrentProject(project('新修改'));
    closeRepository();
    await migrateLegacyData();
    expect((await loadCurrentProject())?.name).toBe('新修改');
    expect(await old.get('project', 'frame-animator:current')).toBeDefined();
    old.close();
  });
  it('首次迁移也不能覆盖已经存在的新项目', async () => {
    const old = await legacy();
    await database.put('project', 'current', project('独立新项目'));
    await migrateLegacyData();
    expect((await loadCurrentProject())?.name).toBe('独立新项目');
    old.close();
  });
  it('无旧库不制造空旧库，空项目可恢复', async () => {
    await saveCurrentProject({ schemaVersion: 1, name: '空', loop: 'loop', frames: [] });
    expect((await loadCurrentProject())?.frames).toEqual([]);
    expect((await indexedDB.databases()).some((db) => db.name === 'gamedevkit')).toBe(false);
  });
  it('非法旧数据迁移失败后可修正重试，失败不标记完成', async () => {
    const old = await legacy();
    await old.put('project', 'frame-animator:current', { schemaVersion: 999 });
    await expect(migrateLegacyData()).rejects.toThrow('版本');
    expect(await database.get('meta', 'legacy-migrated')).toBeUndefined();
    await old.put('project', 'frame-animator:current', project('修正数据'));
    await migrateLegacyData();
    expect((await loadCurrentProject())?.name).toBe('修正数据');
    old.close();
  });
  it('另一会话保存后，旧草稿不得覆盖其新版本', async () => {
    await saveCurrentProject(project('草稿基准'));
    await database.transaction(['project', 'meta'], 'readwrite', (tx) => {
      tx.objectStore('project').put(project('其他标签页的新版本'), 'current');
      tx.objectStore('meta').put(2, 'current-revision');
    });
    await expect(saveCurrentProject(project('迟到的旧草稿'))).rejects.toThrow('其他页面已保存新版本');
    expect((await database.get<StoredProject>('project', 'current'))?.name).toBe('其他标签页的新版本');
  });
  it('事务abort不误报成功，也不留下部分写入', async () => {
    await expect(database.transaction('project', 'readwrite', (tx) => {
      const request = tx.objectStore('project').put(project(), 'aborted');
      request.onsuccess = () => tx.abort();
    })).rejects.toThrow();
    expect(await database.get('project', 'aborted')).toBeUndefined();
  });
});

describe('完整项目文件', () => {
  it('保留顺序、时长、锚点、MIME、源图和原始内容', async () => {
    const restored = await decodeProjectFile(await encodeProjectFile(project()));
    expect(restored).toMatchObject({ schemaVersion: 1, name: '示例', loop: 'pingpong', frames: [{ durationMs: 90, anchorY: 1 }] });
    expect(restored.frames[0].blob.type).toBe('image/png');
    expect(await restored.frames[0].blob.text()).toBe('frame');
    expect(restored.sheet?.type).toBe('image/webp');
    expect(await restored.sheet?.text()).toBe('source');
  });
  it('拒绝未知版本、无效锚点和伪装的引擎导出', async () => {
    expect(() => normalizeProject({ ...project(), schemaVersion: 2 })).toThrow('版本');
    expect(() => normalizeProject({ ...project(), frames: [{ ...project().frames[0], anchorY: 2 }] })).toThrow();
    await expect(decodeProjectFile(new Blob(['{"meta":{"version":1}}']))).rejects.toThrow();
    await expect(decodeProjectFile(new Blob([JSON.stringify({ format: 'gdk-animation', version: 2, project: {} })]))).rejects.toThrow();
  });
});
