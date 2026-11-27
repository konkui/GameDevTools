/**
 * 动画素材库：IndexedDB 持久化，跨会话保留。
 * 条目为完整项目快照（帧 blob + 参数），可载回编辑器继续修改。
 */
import { create } from 'zustand';
import { listLibrary, removeLibrary, saveLibrary } from './repository';
import type { LibraryItem, StoredProject } from './types';
import { decodeStoredFrames } from './store';

interface LibraryState {
  items: LibraryItem[];
  loaded: boolean;
  refresh: () => Promise<void>;
  save: (project: StoredProject, tags: string[]) => Promise<string>;
  remove: (id: string) => Promise<void>;
}

export const useLibraryStore = create<LibraryState>()((set, get) => ({
  items: [],
  loaded: false,

  refresh: async () => {
    const items = await listLibrary();
    set({ items, loaded: true });
  },

  save: async (project, tags) => {
    const id = await saveLibrary(project, tags);
    await get().refresh();
    return id;
  },

  remove: async (id) => {
    await removeLibrary(id);
    await get().refresh();
  },
}));

/** 便捷方法：库条目解码为运行时帧 */
export { decodeStoredFrames };
