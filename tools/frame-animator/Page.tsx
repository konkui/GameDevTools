/**
 * 帧动画生成器页面：组装工具栏、左侧（帧列表/素材库）、预览舞台、属性面板、时间轴。
 * 切割对话框支持三种场景：导入精灵表、重新切割源图、切割选中帧（原位替换）。
 */
import { useEffect, useRef, useState } from 'react';
import { ToolShell, Button } from '@gdk/ui';
import type { ToolProps } from '@gdk/tool-contracts';
import { ToolHostProvider, useToolHost } from '@gdk/tool-contracts/react';
import { fileToBitmap } from '@gdk/browser-kit/image/load';
import { downloadBlob } from '@gdk/browser-kit/download';
import { useAnimatorStore } from './store';
import { useAnimatorSession, type AnimatorSession } from './session';
import { encodeProjectFile, decodeProjectFile } from './projectFile';
import type { FrameItem, NewFrameInput } from './types';
import { FramesPanel } from './components/FramesPanel';
import { LibraryPanel } from './components/LibraryPanel';
import { Stage } from './components/Stage';
import { PropsPanel } from './components/PropsPanel';
import { Timeline } from './components/Timeline';
import { ImportSheetDialog } from './components/ImportSheetDialog';
import { ImportVideoDialog } from './components/ImportVideoDialog';
import { SaveLibraryDialog } from './components/SaveLibraryDialog';
import './style.css';

interface SheetDialogState {
  bitmap: ImageBitmap;
  blobUrl: string;
  /** 是否由对话框负责释放 blobUrl（frame 自有的不能释放） */
  ownsUrl: boolean;
  ownsBitmap?: boolean;
  source?: Blob;
  kind: 'import' | 'reslice' | 'subdivide';
  frameId?: string;
  frameName?: string;
}

export default function FrameAnimatorPage({ host }: ToolProps = {}) {
  const session = useAnimatorSession(host);
  return (
    <ToolHostProvider host={host}>
      {session.phase === 'ready' ? <AnimatorEditor session={session} /> : (
        <ToolShell title="帧动画生成器" onBack={host?.onBack} className="frame-animator">
          <div className="tool-placeholder" role="status">
            <div>{session.phase === 'error' ? session.error : '正在恢复项目；若已在其他标签页编辑，请先离开该工具以释放编辑锁。'}</div>
            {session.phase === 'error' && <>
              <Button onClick={session.retry}>重新加载</Button>
              {useAnimatorStore.getState().dirty && <Button onClick={() => {
                const project = useAnimatorStore.getState().serialize();
                void encodeProjectFile(project).then((blob) => downloadBlob(blob, `${project.name}-恢复草稿.gdk-animation`))
                  .catch((error: unknown) => window.alert(error instanceof Error ? error.message : String(error)));
              }}>下载恢复草稿</Button>}
            </>}
          </div>
        </ToolShell>
      )}
    </ToolHostProvider>
  );
}

function AnimatorEditor({ session }: { session: AnimatorSession }) {
  const host = useToolHost();
  const projectName = useAnimatorStore((s) => s.projectName);
  const framesCount = useAnimatorStore((s) => s.frames.length);
  const leftTab = useAnimatorStore((s) => s.leftTab);
  const setLeftTab = useAnimatorStore((s) => s.setLeftTab);
  const importFiles = useAnimatorStore((s) => s.importFiles);
  const sheetBitmap = useAnimatorStore((s) => s.sheetBitmap);
  const sheetBlob = useAnimatorStore((s) => s.sheetBlob);
  const setSheetSource = useAnimatorStore((s) => s.setSheetSource);
  const addBitmaps = useAnimatorStore((s) => s.addBitmaps);
  const replaceAllFrames = useAnimatorStore((s) => s.replaceAllFrames);
  const replaceFrameAt = useAnimatorStore((s) => s.replaceFrameAt);

  const sequenceInputRef = useRef<HTMLInputElement>(null);
  const sheetInputRef = useRef<HTMLInputElement>(null);
  const videoInputRef = useRef<HTMLInputElement>(null);
  const [dialog, setDialog] = useState<SheetDialogState | null>(null);
  const [videoFile, setVideoFile] = useState<File | null>(null);
  const [showSaveLib, setShowSaveLib] = useState(false);
  /** 点"重新切割"但无源图时，引导选文件后进入 reslice 模式 */
  const reslicePendingRef = useRef(false);

  const projectInputRef = useRef<HTMLInputElement>(null);
  const [operationError, setOperationError] = useState('');
  const [busy, setBusy] = useState(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  useEffect(() => () => {
    if (dialog?.ownsUrl) URL.revokeObjectURL(dialog.blobUrl);
    if (dialog?.ownsBitmap) dialog.bitmap.close();
  }, [dialog]);

  const run = (operation: () => Promise<void>) => {
    setBusy(true);
    setOperationError('');
    void session.track(operation()).catch((error: unknown) => {
      if (mounted.current) setOperationError(error instanceof Error ? error.message : String(error));
    }).finally(() => { if (mounted.current) setBusy(false); });
  };

  const openProject = async (file: File) => {
    const project = await decodeProjectFile(file);
    if (!mounted.current) return;
    if (!window.confirm('打开项目将替换当前编辑内容，是否继续？')) return;
    await useAnimatorStore.getState().restore(project);
    setLeftTab('frames');
  };

  const saveProjectFile = async () => {
    const project = useAnimatorStore.getState().serialize();
    const blob = await encodeProjectFile(project);
    downloadBlob(blob, `${project.name}.gdk-animation`);
  };

  // 快捷键：空格播放/暂停，左右方向键逐帧
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (t.tagName === 'INPUT' || t.tagName === 'SELECT' || t.tagName === 'TEXTAREA') return;
      const s = useAnimatorStore.getState();
      if (e.code === 'Space') {
        e.preventDefault();
        if (s.frames.length) s.setPlaying(!s.playing);
      } else if (e.code === 'ArrowLeft') {
        s.stepFrame(-1);
      } else if (e.code === 'ArrowRight') {
        s.stepFrame(1);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const onPickSequence = () => sequenceInputRef.current?.click();
  const onPickSheet = () => sheetInputRef.current?.click();

  const closeDialog = () => setDialog(null);

  const onSheetFile = async (file: File) => {
    const bitmap = await fileToBitmap(file);
    if (!mounted.current) {
      bitmap.close();
      return;
    }
    const kind = reslicePendingRef.current ? 'reslice' : 'import';
    reslicePendingRef.current = false;
    setDialog({ bitmap, blobUrl: URL.createObjectURL(file), ownsUrl: true, ownsBitmap: true, source: file, kind });
  };

  const onReslice = () => {
    if (sheetBitmap && sheetBlob) {
      setDialog({
        bitmap: sheetBitmap,
        blobUrl: URL.createObjectURL(sheetBlob),
        ownsUrl: true,
        kind: 'reslice',
      });
    } else {
      // 无源图：引导用户选精灵表，选完直接进入重新切割模式
      reslicePendingRef.current = true;
      sheetInputRef.current?.click();
    }
  };

  const onSliceFrame = (frame: FrameItem) => {
    setDialog({
      bitmap: frame.bitmap,
      blobUrl: frame.blobUrl,
      ownsUrl: false,
      kind: 'subdivide',
      frameId: frame.id,
      frameName: frame.name,
    });
  };

  const handleImport = (items: NewFrameInput[], replace: boolean) => {
    if (!dialog || !mounted.current) {
      items.forEach((item) => item.bitmap.close());
      return;
    }
    run(async () => {
      try {
        if (dialog.source) await setSheetSource(dialog.source);
      } catch (error) {
        items.forEach((item) => item.bitmap.close());
        throw error;
      }
      if (dialog.kind === 'subdivide' && dialog.frameId) {
        replaceFrameAt(dialog.frameId, items);
      } else if (replace) {
        replaceAllFrames(items);
      } else {
        addBitmaps(items);
      }
      setLeftTab('frames');
    });
  };

  const handleVideoImport = (items: NewFrameInput[], replace: boolean) => {
    if (!mounted.current) {
      items.forEach((item) => item.bitmap.close());
      return;
    }
    if (replace) replaceAllFrames(items);
    else addBitmaps(items);
    setLeftTab('frames');
  };

  /** 拖入文件：视频走抽帧对话框，图片走序列帧导入 */
  const onDropFiles = (files: File[]) => {
    const video = files.find((f) => f.type.startsWith('video/'));
    if (video) setVideoFile(video);
    const images = files.filter((f) => f.type.startsWith('image/'));
    if (images.length) run(() => importFiles(images));
  };

  return (
    <ToolShell
      className="frame-animator"
      onBack={host.onBack}
      title="帧动画生成器"
      file={`${projectName}.gdk-animation`}
      actions={
        <>
          <Button
            variant="ghost"
            title={session.saveState.error ?? '当前项目保存在此浏览器；迁移到其他设备请下载项目文件'}
            onClick={() => { void session.flush().catch(() => undefined); }}
          >
            {{ saved: '已保存', pending: '待保存', saving: '保存中…', error: '保存失败，重试' }[session.saveState.status]}
          </Button>
          <details className="fa-project-menu">
            <summary className="btn">项目</summary>
            <div className="fa-project-actions">
              <Button onClick={() => projectInputRef.current?.click()}>打开项目文件</Button>
              <Button onClick={() => run(saveProjectFile)}>下载项目文件</Button>
            </div>
          </details>
          <Button icon="upload" onClick={onPickSequence}>导入序列帧</Button>
          <Button icon="sheet" onClick={onPickSheet}>导入精灵表</Button>
          <Button icon="video" onClick={() => videoInputRef.current?.click()} title="导入 AI 生成视频并抽帧（如即梦/可灵的首尾帧视频）">
            导入视频
          </Button>
          <Button
            icon="scissors"
            onClick={onReslice}
            title={sheetBitmap ? '用当前精灵表源图重新切割' : '选择精灵表图片进行切割'}
          >
            重新切割
          </Button>
          <div className="sep" />
          <Button
            icon="save"
            onClick={() => setShowSaveLib(true)}
            disabled={!framesCount}
            title="保存当前动画到素材库"
          >
            保存到库
          </Button>
          <Button
            icon="library"
            active={leftTab === 'library'}
            onClick={() => setLeftTab(leftTab === 'library' ? 'frames' : 'library')}
          >
            素材库
          </Button>
        </>
      }
    >
      <aside className="sidepanel fa-left">
        <div className="fa-tabs">
          <button className={`fa-tab ${leftTab === 'frames' ? 'on' : ''}`} onClick={() => setLeftTab('frames')}>
            帧列表
          </button>
          <button className={`fa-tab ${leftTab === 'library' ? 'on' : ''}`} onClick={() => setLeftTab('library')}>
            素材库
          </button>
        </div>
        {leftTab === 'frames' ? <FramesPanel /> : <LibraryPanel />}
      </aside>

      <div
        className="fa-center"
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          e.preventDefault();
          onDropFiles(Array.from(e.dataTransfer.files));
        }}
      >
        <Stage />
        <Timeline onAdd={onPickSequence} />
      </div>

      <aside className="sidepanel fa-right">
        <PropsPanel onSliceFrame={onSliceFrame} />
      </aside>

      {busy && <div className="modal-mask"><div className="modal-body" role="status">正在处理项目…</div></div>}
      {operationError && (
        <div className="modal-mask">
          <div className="modal" role="alert">
            <div className="modal-body">{operationError}</div>
            <div className="modal-foot"><Button onClick={() => setOperationError('')}>关闭</Button></div>
          </div>
        </div>
      )}
      <input ref={projectInputRef} type="file" accept=".gdk-animation" hidden onChange={(event) => {
        const file = event.target.files?.[0];
        if (file) run(() => openProject(file));
        event.target.value = '';
      }} />
      <input
        ref={sequenceInputRef}
        type="file"
        accept="image/*"
        multiple
        hidden
        onChange={(e) => {
          const files = Array.from(e.target.files ?? []);
          run(() => importFiles(files));
          e.target.value = '';
        }}
      />
      <input
        ref={sheetInputRef}
        type="file"
        accept="image/*"
        hidden
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) run(() => onSheetFile(f));
          e.target.value = '';
        }}
      />
      <input
        ref={videoInputRef}
        type="file"
        accept="video/*"
        hidden
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) setVideoFile(f);
          e.target.value = '';
        }}
      />

      {dialog && (
        <ImportSheetDialog
          bitmap={dialog.bitmap}
          blobUrl={dialog.blobUrl}
          onClose={closeDialog}
          onImport={handleImport}
          title={
            dialog.kind === 'subdivide'
              ? `切割帧「${dialog.frameName}」`
              : dialog.kind === 'reslice'
                ? '重新切割精灵表'
                : '导入精灵表'
          }
          namePrefix={dialog.kind === 'subdivide' ? dialog.frameName : 'sprite'}
          confirmLabel={dialog.kind === 'subdivide' ? '确认切割' : '确认导入'}
          showModeChoice={dialog.kind !== 'subdivide' && framesCount > 0}
          defaultReplace={dialog.kind === 'reslice'}
        />
      )}
      {videoFile && (
        <ImportVideoDialog
          file={videoFile}
          onClose={() => setVideoFile(null)}
          onImport={handleVideoImport}
          showModeChoice={framesCount > 0}
        />
      )}
      {showSaveLib && <SaveLibraryDialog onClose={() => setShowSaveLib(false)} />}
    </ToolShell>
  );
}
