import { saveCurrentProject } from './repository';
import { getProjectRevision, useAnimatorStore } from './store';
import type { StoredProject } from './types';

export type SaveState = { status: 'saved' | 'pending' | 'saving' | 'error'; error?: string };

export function createPersistence(
  notify: (state: SaveState) => void,
  save: (project: StoredProject) => Promise<void> = saveCurrentProject,
) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let maxTimer: ReturnType<typeof setTimeout> | undefined;
  let running: Promise<void> | undefined;
  let stopped = false;
  let observedRevision = getProjectRevision();

  const clearTimers = () => {
    clearTimeout(timer);
    clearTimeout(maxTimer);
    timer = undefined;
    maxTimer = undefined;
  };

  const flush = (): Promise<void> => {
    clearTimers();
    if (running) return running;
    running = (async () => {
      try {
        while (useAnimatorStore.getState().dirty) {
          const revision = getProjectRevision();
          const project = useAnimatorStore.getState().serialize();
          notify({ status: 'saving' });
          await save(project);
          if (revision === getProjectRevision()) useAnimatorStore.setState({ dirty: false });
        }
        notify({ status: 'saved' });
      } catch (error) {
        notify({ status: 'error', error: error instanceof Error ? error.message : String(error) });
        throw error;
      }
    })().finally(() => { running = undefined; });
    return running;
  };

  const schedule = () => {
    if (stopped) return;
    notify({ status: 'pending' });
    clearTimeout(timer);
    const attempt = () => { void flush().catch(() => undefined); };
    timer = setTimeout(attempt, 600);
    maxTimer ??= setTimeout(attempt, 3000);
  };

  const unsubscribe = useAnimatorStore.subscribe((state) => {
    const revision = getProjectRevision();
    if (revision === observedRevision) return;
    observedRevision = revision;
    if (state.dirty) schedule();
  });
  if (useAnimatorStore.getState().dirty) schedule();

  return {
    flush,
    stop() {
      stopped = true;
      clearTimers();
      unsubscribe();
    },
  };
}
