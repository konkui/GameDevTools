/**
 * 素材库面板：库卡片实时播放动画预览，
 * 一键复制精灵条参考图 / 文字描述（用于给 AI 看想要的效果）。
 */
import { useEffect, useRef, useState } from 'react';
import { Icon, PanelHead } from '@gdk/ui';
import { copyImageToClipboard, copyTextToClipboard, downloadBlob } from '@gdk/browser-kit/download';
import { useLibraryStore } from '../library';
import { decodeStoredFrames, disposeFrames, useAnimatorStore } from '../store';
import { buildDescription, makeStripBlob } from '../logic/exporter';
import { LOOP_LABELS, type FrameItem, type LibraryItem } from '../types';

/** 库卡片：解码帧并用小画布循环播放 */
function LibraryCard({ item }: { item: LibraryItem }) {
  const dirty = useAnimatorStore((s) => s.dirty);
  const framesCount = useAnimatorStore((s) => s.frames.length);
  const remove = useLibraryStore((s) => s.remove);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const framesRef = useRef<FrameItem[]>([]);
  const [copied, setCopied] = useState<'img' | 'text' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const mountedRef = useRef(false);
  const flashTimerRef = useRef<ReturnType<typeof setTimeout>>();

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      clearTimeout(flashTimerRef.current);
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    setError(null);
    decodeStoredFrames(item.frames).then((frames) => {
      if (cancelled) disposeFrames(frames);
      else framesRef.current = frames;
    }).catch((e) => {
      if (!cancelled) setError(e instanceof Error ? e.message : String(e));
    });
    return () => {
      cancelled = true;
      disposeFrames(framesRef.current);
      framesRef.current = [];
    };
  }, [item]);

  // 播放循环
  useEffect(() => {
    let raf = 0;
    let last = performance.now();
    let acc = 0;
    let idx = 0;
    const tick = (t: number) => {
      const dt = t - last;
      last = t;
      const frames = framesRef.current;
      const canvas = canvasRef.current;
      if (frames.length && canvas) {
        idx %= frames.length;
        acc += dt;
        let guard = 0;
        while (acc >= frames[idx].durationMs && guard++ < 100) {
          acc -= frames[idx].durationMs;
          idx = (idx + 1) % frames.length;
        }
        const ctx = canvas.getContext('2d')!;
        const cw = canvas.width;
        const ch = canvas.height;
        ctx.clearRect(0, 0, cw, ch);
        const f = frames[idx];
        const scale = Math.min(cw / f.width, ch / f.height, 4);
        const w = Math.max(1, Math.round(f.width * scale));
        const h = Math.max(1, Math.round(f.height * scale));
        ctx.imageSmoothingEnabled = false;
        ctx.drawImage(f.bitmap, (cw - w) / 2, (ch - h) / 2, w, h);
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, []);

  const flash = (kind: 'img' | 'text') => {
    if (!mountedRef.current) return;
    clearTimeout(flashTimerRef.current);
    setCopied(kind);
    flashTimerRef.current = setTimeout(() => setCopied(null), 1200);
  };

  const onCopyImage = async () => {
    let frames: FrameItem[] = [];
    setError(null);
    try {
      frames = await decodeStoredFrames(item.frames);
      const blob = await makeStripBlob(frames);
      const ok = await copyImageToClipboard(blob);
      if (!ok) downloadBlob(blob, `${item.name}-strip.png`);
      flash('img');
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      disposeFrames(frames);
    }
  };

  const onCopyText = async () => {
    let temporaryFrames: FrameItem[] = [];
    setError(null);
    try {
      const frames = framesRef.current.length
        ? framesRef.current
        : (temporaryFrames = await decodeStoredFrames(item.frames));
      const ok = await copyTextToClipboard(
        buildDescription(
          item.name,
          item.loop,
          frames.map((f) => ({ width: f.width, height: f.height, durationMs: f.durationMs })),
          item.tags,
        ),
      );
      if (!ok) throw new Error('复制失败，请检查浏览器剪贴板权限后重试');
      flash('text');
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      disposeFrames(temporaryFrames);
    }
  };

  const onLoad = async () => {
    if (dirty && framesCount > 0 && !window.confirm('载入库动画将替换当前未保存的修改，继续？')) return;
    setError(null);
    try {
      await useAnimatorStore.getState().restore(item);
      useAnimatorStore.getState().setLeftTab('frames');
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const onRemove = async () => {
    if (!window.confirm(`删除「${item.name}」？`)) return;
    setError(null);
    try {
      await remove(item.id);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  return (
    <div className="lib-card">
      <div className="lib-thumb checkerboard">
        <canvas ref={canvasRef} width={76} height={76} />
      </div>
      <div className="lib-info">
        <div className="lib-name" title={item.name}>{item.name}</div>
        <div className="lib-meta">
          {item.frames.length} 帧 · {LOOP_LABELS[item.loop]}
        </div>
        {item.tags.length > 0 && <div className="lib-tags">{item.tags.join(' · ')}</div>}
        {error && <div role="alert" style={{ color: 'var(--red)', fontSize: 11 }}>{error}</div>}
      </div>
      <div className="lib-actions">
        <button className="icon-btn" title="载入编辑器" onClick={onLoad}>
          <Icon name="upload" size={13} style={{ transform: 'rotate(180deg)' }} />
        </button>
        <button className="icon-btn" title="复制精灵条参考图（粘贴给 AI）" onClick={onCopyImage}>
          <Icon name={copied === 'img' ? 'check' : 'copy'} size={13} />
        </button>
        <button className="icon-btn" title="复制文字描述（粘贴给 AI）" onClick={onCopyText}>
          <Icon name={copied === 'text' ? 'check' : 'library'} size={13} />
        </button>
        <button
          className="icon-btn danger"
          title="从库中删除"
          onClick={onRemove}
        >
          <Icon name="trash" size={13} />
        </button>
      </div>
    </div>
  );
}

export function LibraryPanel() {
  const items = useLibraryStore((s) => s.items);
  const loaded = useLibraryStore((s) => s.loaded);
  const refresh = useLibraryStore((s) => s.refresh);
  const [error, setError] = useState<string | null>(null);
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setError(null);
    if (!loaded) {
      void refresh().catch((e) => {
        if (!cancelled) setError(e instanceof Error ? e.message : String(e));
      });
    }
    return () => { cancelled = true; };
  }, [loaded, refresh, retry]);

  return (
    <>
      <PanelHead title="素材库" extra={`${items.length} 个`} />
      <div className="fa-frame-list">
        {error && (
          <div role="alert" style={{ padding: 12, color: 'var(--red)', fontSize: 12 }}>
            {error}
            <button className="btn" style={{ marginTop: 8 }} onClick={() => setRetry((value) => value + 1)}>重试</button>
          </div>
        )}
        {items.map((item) => (
          <LibraryCard key={item.id} item={item} />
        ))}
        {loaded && items.length === 0 && (
          <div style={{ padding: 20, color: 'var(--text-faint)', fontSize: 12.5, textAlign: 'center', lineHeight: 1.8 }}>
            库还是空的<br />做好动画后点工具栏「保存到库」
          </div>
        )}
      </div>
    </>
  );
}
