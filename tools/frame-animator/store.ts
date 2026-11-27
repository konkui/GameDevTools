/**
 * 帧动画生成器状态：帧列表、播放状态、项目设置。
 * 结构性修改会置 dirty，由工具会话创建的持久化控制器自动保存。
 */
import { create } from 'zustand';
import { fileToBitmap, stripExt } from '@gdk/browser-kit/image/load';
import { assertCurrentRevision, loadCurrentProject, normalizeProject } from './repository';
import {
  DEFAULT_FRAME_MS,
  type FrameItem,
  type LoopMode,
  type NewFrameInput,
  type StoredFrame,
  type StoredProject,
} from './types';

let frameSeq = 0;
const newFrameId = () => `f_${Date.now().toString(36)}_${frameSeq++}`;

export function frameFromStored(sf: StoredFrame, bitmap: ImageBitmap): FrameItem {
  return {
    id: newFrameId(),
    name: sf.name,
    bitmap,
    blob: sf.blob,
    blobUrl: URL.createObjectURL(sf.blob),
    width: bitmap.width,
    height: bitmap.height,
    durationMs: sf.durationMs,
    anchorX: sf.anchorX,
    anchorY: sf.anchorY,
  };
}

export function disposeFrames(frames: FrameItem[]): void {
  for (const frame of frames) {
    URL.revokeObjectURL(frame.blobUrl);
    frame.bitmap.close();
  }
}

export async function decodeStoredFrames(frames: StoredFrame[]): Promise<FrameItem[]> {
  const results = await Promise.allSettled(
    frames.map(async (sf) => frameFromStored(sf, await fileToBitmap(sf.blob))),
  );
  const decoded = results.flatMap((result) => result.status === 'fulfilled' ? [result.value] : []);
  const failed = results.find((result) => result.status === 'rejected');
  if (failed?.status === 'rejected') {
    disposeFrames(decoded);
    throw failed.reason;
  }
  return decoded;
}

/** 从导入产物创建运行时帧（默认 125ms / 中心锚点） */
function makeFrame(it: NewFrameInput): FrameItem {
  return {
    id: newFrameId(),
    name: it.name,
    bitmap: it.bitmap,
    blob: it.blob,
    blobUrl: URL.createObjectURL(it.blob),
    width: it.bitmap.width,
    height: it.bitmap.height,
    durationMs: DEFAULT_FRAME_MS,
    anchorX: 0.5,
    anchorY: 0.5,
  };
}

let restoreGeneration = 0;
let sheetGeneration = 0;
let projectRevision = 0;
let sessionGeneration = 0;

export function getProjectRevision(): number {
  return projectRevision;
}

interface AnimatorState {
  frames: FrameItem[];
  selectedId: string | null;
  projectName: string;
  loop: LoopMode;
  playing: boolean;
  /** 当前播放/选中的帧下标 */
  playingIndex: number;
  /** 播放速度倍率 */
  speed: number;
  /** 画布缩放倍率 */
  zoom: number;
  onionSkin: boolean;
  /** 舞台坐标轴显示 */
  showAxes: boolean;
  leftTab: 'frames' | 'library';
  dirty: boolean;
  /** 导入的精灵表源图（用于随时重新切割） */
  sheetBitmap: ImageBitmap | null;
  sheetBlob: Blob | null;

  addBitmaps: (items: NewFrameInput[]) => void;
  replaceAllFrames: (items: NewFrameInput[]) => void;
  replaceFrameAt: (id: string, items: NewFrameInput[]) => void;
  setSheetSource: (blob: Blob | null) => Promise<void>;
  importFiles: (files: File[]) => Promise<void>;
  removeFrame: (id: string) => void;
  moveFrame: (from: number, to: number) => void;
  selectFrame: (id: string | null) => void;
  updateFrame: (
    id: string,
    patch: Partial<Pick<FrameItem, 'durationMs' | 'anchorX' | 'anchorY' | 'name'>>,
  ) => void;
  applyDurationToAll: (ms: number) => void;
  applyAnchorToAll: (x: number, y: number) => void;
  setLoop: (loop: LoopMode) => void;
  setPlaying: (playing: boolean) => void;
  setPlayingIndex: (index: number) => void;
  stepFrame: (delta: number) => void;
  setSpeed: (speed: number) => void;
  setZoom: (zoom: number) => void;
  toggleOnion: () => void;
  toggleAxes: () => void;
  setLeftTab: (tab: 'frames' | 'library') => void;
  setProjectName: (name: string) => void;
  clearAll: () => void;
  restore: (project: StoredProject, persisted?: boolean) => Promise<void>;
  serialize: () => StoredProject;
}

export const useAnimatorStore = create<AnimatorState>()((set, get) => ({
  frames: [],
  selectedId: null,
  projectName: '未命名动画',
  loop: 'loop',
  playing: false,
  playingIndex: 0,
  speed: 1,
  zoom: 3,
  onionSkin: false,
  showAxes: true,
  leftTab: 'frames',
  dirty: false,
  sheetBitmap: null,
  sheetBlob: null,

  addBitmaps: (items) =>
    set((s) => {
      const added = items.map(makeFrame);
      const frames = [...s.frames, ...added];
      return {
        frames,
        dirty: true,
        selectedId: s.selectedId ?? added[0]?.id ?? null,
      };
    }),

  replaceAllFrames: (items) =>
    set((s) => {
      disposeFrames(s.frames);
      const frames = items.map(makeFrame);
      return {
        frames,
        dirty: true,
        selectedId: frames[0]?.id ?? null,
        playingIndex: 0,
      };
    }),

  replaceFrameAt: (id, items) =>
    set((s) => {
      const idx = s.frames.findIndex((f) => f.id === id);
      if (idx < 0 || items.length === 0) return s;
      disposeFrames([s.frames[idx]]);
      const pieces = items.map(makeFrame);
      const frames = [...s.frames.slice(0, idx), ...pieces, ...s.frames.slice(idx + 1)];
      return {
        frames,
        dirty: true,
        selectedId: pieces[0].id,
        playingIndex: idx,
      };
    }),

  setSheetSource: async (blob) => {
    const generation = ++sheetGeneration;
    const bitmap = blob ? await fileToBitmap(blob) : null;
    if (generation !== sheetGeneration) {
      bitmap?.close();
      return;
    }
    get().sheetBitmap?.close();
    set({ sheetBitmap: bitmap, sheetBlob: blob, dirty: true });
  },

  importFiles: async (files) => {
    const generation = sessionGeneration;
    const images = files.filter((f) => f.type.startsWith('image/'));
    const decoded = await decodeStoredFrames(images.map((file) => ({
      name: stripExt(file.name), blob: file, durationMs: DEFAULT_FRAME_MS, anchorX: 0.5, anchorY: 0.5,
    })));
    if (generation !== sessionGeneration) {
      disposeFrames(decoded);
      return;
    }
    if (decoded.length) set((s) => ({
      frames: [...s.frames, ...decoded], dirty: true,
      selectedId: s.selectedId ?? decoded[0].id,
    }));
  },

  removeFrame: (id) =>
    set((s) => {
      const idx = s.frames.findIndex((f) => f.id === id);
      if (idx < 0) return s;
      const target = s.frames[idx];
      disposeFrames([target]);
      const frames = s.frames.filter((f) => f.id !== id);
      return {
        frames,
        dirty: true,
        selectedId: s.selectedId === id ? (frames[Math.min(idx, frames.length - 1)]?.id ?? null) : s.selectedId,
        playingIndex: Math.min(s.playingIndex, Math.max(0, frames.length - 1)),
      };
    }),

  moveFrame: (from, to) =>
    set((s) => {
      if (from === to || from < 0 || to < 0 || from >= s.frames.length || to >= s.frames.length)
        return s;
      const frames = [...s.frames];
      const [moved] = frames.splice(from, 1);
      frames.splice(to, 0, moved);
      return { frames, dirty: true, playingIndex: to };
    }),

  selectFrame: (id) =>
    set((s) => {
      const idx = s.frames.findIndex((f) => f.id === id);
      return { selectedId: id, playingIndex: idx >= 0 ? idx : s.playingIndex };
    }),

  updateFrame: (id, patch) =>
    set((s) => ({
      frames: s.frames.map((f) => (f.id === id ? { ...f, ...patch } : f)),
      dirty: true,
    })),

  applyDurationToAll: (ms) =>
    set((s) => ({ frames: s.frames.map((f) => ({ ...f, durationMs: ms })), dirty: true })),

  applyAnchorToAll: (x, y) =>
    set((s) => ({
      frames: s.frames.map((f) => ({ ...f, anchorX: x, anchorY: y })),
      dirty: true,
    })),

  setLoop: (loop) => set({ loop, dirty: true }),
  setPlaying: (playing) => set({ playing }),
  setPlayingIndex: (index) => set({ playingIndex: index }),

  stepFrame: (delta) =>
    set((s) => {
      const n = s.frames.length;
      if (!n) return s;
      return { playing: false, playingIndex: (s.playingIndex + delta + n) % n };
    }),

  setSpeed: (speed) => set({ speed }),
  setZoom: (zoom) => set({ zoom }),
  toggleOnion: () => set((s) => ({ onionSkin: !s.onionSkin })),
  toggleAxes: () => set((s) => ({ showAxes: !s.showAxes })),
  setLeftTab: (leftTab) => set({ leftTab }),
  setProjectName: (projectName) => set({ projectName, dirty: true }),

  clearAll: () =>
    set((s) => {
      restoreGeneration++;
      sheetGeneration++;
      sessionGeneration++;
      disposeFrames(s.frames);
      s.sheetBitmap?.close();
      return {
        sheetBitmap: null,
        sheetBlob: null,
        frames: [],
        selectedId: null,
        playing: false,
        playingIndex: 0,
        projectName: '未命名动画',
        loop: 'loop',
        dirty: true,
      };
    }),

  restore: async (input, persisted = false) => {
    const project = normalizeProject(input);
    const generation = ++restoreGeneration;
    const revision = projectRevision;
    const frames = await decodeStoredFrames(project.frames);
    let sheetBitmap: ImageBitmap | null = null;
    try {
      sheetBitmap = project.sheet ? await fileToBitmap(project.sheet) : null;
    } catch (error) {
      disposeFrames(frames);
      throw error;
    }
    if (generation !== restoreGeneration || revision !== projectRevision) {
      disposeFrames(frames);
      sheetBitmap?.close();
      throw new Error('项目已发生变化，本次载入已取消，请重试');
    }
    sheetGeneration++;
    sessionGeneration++;
    disposeFrames(get().frames);
    get().sheetBitmap?.close();
    set({
      frames,
      projectName: project.name,
      loop: project.loop,
      selectedId: frames[0]?.id ?? null,
      playing: false,
      playingIndex: 0,
      dirty: !persisted,
      sheetBitmap,
      sheetBlob: project.sheet ?? null,
    });
  },

  serialize: () => {
    const s = get();
    return {
      schemaVersion: 1,
      name: s.projectName,
      loop: s.loop,
      frames: s.frames.map((f) => ({
        name: f.name,
        blob: f.blob,
        durationMs: f.durationMs,
        anchorX: f.anchorX,
        anchorY: f.anchorY,
      })),
      sheet: s.sheetBlob ?? undefined,
    };
  },
}));

useAnimatorStore.subscribe((state, previous) => {
  if (state.frames !== previous.frames || state.projectName !== previous.projectName
    || state.loop !== previous.loop || state.sheetBlob !== previous.sheetBlob) projectRevision++;
});

export async function loadPersistedProject(): Promise<void> {
  if (useAnimatorStore.getState().dirty) {
    await assertCurrentRevision();
    return;
  }
  const revision = projectRevision;
  const project = await loadCurrentProject();
  if (project && revision === projectRevision) await useAnimatorStore.getState().restore(project, true);
}

export function disposeAnimatorSession(): void {
  restoreGeneration++;
  sheetGeneration++;
  sessionGeneration++;
  const state = useAnimatorStore.getState();
  if (state.dirty) {
    state.setPlaying(false);
    return;
  }
  disposeFrames(state.frames);
  state.sheetBitmap?.close();
  useAnimatorStore.setState({
    frames: [], sheetBitmap: null, sheetBlob: null, selectedId: null,
    projectName: '未命名动画', loop: 'loop', playing: false, playingIndex: 0,
    leftTab: 'frames', dirty: false,
  });
}
