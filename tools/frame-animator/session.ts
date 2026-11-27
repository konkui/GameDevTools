import { useEffect, useRef, useState } from 'react';
import type { ToolHost } from '@gdk/tool-contracts';
import { createPersistence, type SaveState } from './persistence';
import { disposeAnimatorSession, loadPersistedProject, useAnimatorStore } from './store';

export function useAnimatorSession(host?: ToolHost) {
  const [attempt, setAttempt] = useState(0);
  const [phase, setPhase] = useState<'loading' | 'ready' | 'error'>('loading');
  const [error, setError] = useState('');
  const [saveState, setSaveState] = useState<SaveState>({ status: 'saved' });
  const persistence = useRef<ReturnType<typeof createPersistence>>();
  const operations = useRef(new Set<Promise<unknown>>());

  const flush = async () => {
    await Promise.all([...operations.current]);
    await persistence.current?.flush();
  };

  const track = async <T,>(operation: Promise<T>): Promise<T> => {
    operations.current.add(operation);
    try { return await operation; }
    finally { operations.current.delete(operation); }
  };

  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    let release!: () => void;
    const ended = new Promise<void>((resolve) => { release = resolve; });
    setPhase('loading');
    setError('');
    const run = async () => {
      if (!navigator.locks) throw new Error('安全编辑需要 Web Locks，请使用现代浏览器并通过 localhost 或 HTTPS 打开');
      await navigator.locks.request('gdk:frame-animator:editor', { signal: controller.signal }, async () => {
        if (!active) return;
        try {
          await loadPersistedProject();
          if (!active) return;
          const saver = createPersistence((state) => { if (active) setSaveState(state); });
          persistence.current = saver;
          setPhase('ready');
          await ended;
          saver.stop();
          await Promise.allSettled([...operations.current]);
          await saver.flush();
        } finally {
          persistence.current?.stop();
          persistence.current = undefined;
          disposeAnimatorSession();
        }
      });
    };
    void run().catch((reason: unknown) => {
      if (!active) return;
      setError(reason instanceof Error ? reason.message : String(reason));
      setPhase('error');
    });
    const beforeUnload = (event: BeforeUnloadEvent) => {
      if (useAnimatorStore.getState().dirty || operations.current.size) {
        event.preventDefault();
        event.returnValue = '';
      }
    };
    const onHidden = () => {
      if (document.visibilityState === 'hidden') void flush().catch(() => undefined);
    };
    window.addEventListener('beforeunload', beforeUnload);
    document.addEventListener('visibilitychange', onHidden);
    return () => {
      active = false;
      controller.abort();
      release();
      window.removeEventListener('beforeunload', beforeUnload);
      document.removeEventListener('visibilitychange', onHidden);
    };
  }, [attempt]);

  useEffect(() => host?.registerBeforeLeave?.(flush), [host?.registerBeforeLeave]);

  return { phase, error, saveState, flush, track, retry: () => setAttempt((value) => value + 1) };
}

export type AnimatorSession = ReturnType<typeof useAnimatorSession>;
