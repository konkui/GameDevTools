import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPersistence } from '../tools/frame-animator/persistence';
import { disposeAnimatorSession, useAnimatorStore } from '../tools/frame-animator/store';
import type { StoredProject } from '../tools/frame-animator/types';

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('createImageBitmap', vi.fn(async () => ({ width: 2, height: 2, close: vi.fn() })));
});
afterEach(() => {
  useAnimatorStore.setState({ dirty: false });
  disposeAnimatorSession();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('工具自动保存', () => {
  it('播放和选中状态不推迟业务数据保存', async () => {
    const save = vi.fn(async (_project: StoredProject) => undefined);
    const persistence = createPersistence(vi.fn(), save);
    useAnimatorStore.getState().setProjectName('播放中的项目');
    for (let index = 0; index < 10; index++) {
      useAnimatorStore.getState().setPlayingIndex(index);
      await vi.advanceTimersByTimeAsync(100);
    }
    expect(save).toHaveBeenCalledTimes(1);
    expect(useAnimatorStore.getState().dirty).toBe(false);
    persistence.stop();
  });

  it('旧写入完成不能清除新修改，并且写入始终串行', async () => {
    let release!: () => void;
    const firstWrite = new Promise<void>((resolve) => { release = resolve; });
    const saved: string[] = [];
    const save = vi.fn(async (project: StoredProject) => {
      saved.push(project.name);
      if (saved.length === 1) await firstWrite;
    });
    const persistence = createPersistence(vi.fn(), save);
    useAnimatorStore.getState().setProjectName('第一版');
    const flushed = persistence.flush();
    useAnimatorStore.getState().setProjectName('第二版');
    expect(save).toHaveBeenCalledTimes(1);
    expect(useAnimatorStore.getState().dirty).toBe(true);
    release();
    await flushed;
    expect(saved).toEqual(['第一版', '第二版']);
    expect(useAnimatorStore.getState().dirty).toBe(false);
    persistence.stop();
  });

  it('失败保持脏状态，显式重试后才显示已保存', async () => {
    const notify = vi.fn();
    const save = vi.fn().mockRejectedValueOnce(new Error('磁盘配额不足')).mockResolvedValue(undefined);
    const persistence = createPersistence(notify, save);
    useAnimatorStore.getState().setProjectName('失败后重试');
    await expect(persistence.flush()).rejects.toThrow('磁盘配额不足');
    expect(useAnimatorStore.getState().dirty).toBe(true);
    expect(notify).toHaveBeenLastCalledWith({ status: 'error', error: '磁盘配额不足' });
    await persistence.flush();
    expect(useAnimatorStore.getState().dirty).toBe(false);
    persistence.stop();
  });

  it('快速离开可以立即flush，不依赖防抖等待', async () => {
    const save = vi.fn(async () => undefined);
    const persistence = createPersistence(vi.fn(), save);
    useAnimatorStore.getState().setProjectName('立即离开');
    persistence.stop();
    await persistence.flush();
    expect(save).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(4000);
    expect(save).toHaveBeenCalledTimes(1);
  });

  it('载入素材成为新的当前项目，空项目也可恢复', async () => {
    const empty: StoredProject = { schemaVersion: 1, name: '空项目', loop: 'once', frames: [] };
    await useAnimatorStore.getState().restore(empty);
    expect(useAnimatorStore.getState().dirty).toBe(true);
    expect(useAnimatorStore.getState().serialize()).toMatchObject(empty);
    await useAnimatorStore.getState().restore(empty, true);
    expect(useAnimatorStore.getState().dirty).toBe(false);
  });

  it('迟到的解码不能覆盖新编辑，并释放生成的位图', async () => {
    let release!: (bitmap: ImageBitmap) => void;
    const close = vi.fn();
    vi.stubGlobal('createImageBitmap', () => new Promise<ImageBitmap>((resolve) => { release = resolve; }));
    const restore = useAnimatorStore.getState().restore({
      schemaVersion: 1, name: '旧项目', loop: 'loop',
      frames: [{ name: 'f', blob: new Blob(['png'], { type: 'image/png' }), durationMs: 125, anchorX: 0.5, anchorY: 1 }],
    });
    useAnimatorStore.getState().setProjectName('新编辑');
    release({ width: 2, height: 2, close } as unknown as ImageBitmap);
    await expect(restore).rejects.toThrow('已发生变化');
    expect(useAnimatorStore.getState().projectName).toBe('新编辑');
    expect(close).toHaveBeenCalledOnce();
  });
});
