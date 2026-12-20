/** 全局醒目加载浮层状态机（独立于底部成败 Toast）。
 *
 *  设计约束：
 *  - 多任务并发安全：每个任务分配独立 id，完成/失败只移除自身，互不串台；
 *  - 150ms 防闪烁延迟：秒开或切已打开标签完全静默；
 *  - 零 DOM 强依赖：支持在 Node 单测中注入虚拟定时器验证状态流转。
 */

import { create } from "zustand";

export const LOADING_TOAST_DELAY_MS = 150;

export interface LoadingToastTask {
  id: number;
  title: string;
  subtitle?: string;
  startedAt: number;
}

export interface LoadingToastPatch {
  title?: string;
  subtitle?: string;
}

export interface LoadingToastScheduler {
  setTimeout: (cb: () => void, ms: number) => unknown;
  clearTimeout: (handle: unknown) => void;
  now: () => number;
}

const defaultScheduler: LoadingToastScheduler = {
  setTimeout: (cb, ms) => globalThis.setTimeout(cb, ms),
  clearTimeout: (handle) => globalThis.clearTimeout(handle as ReturnType<typeof setTimeout>),
  now: () => Date.now(),
};

export interface LoadingToastState {
  tasks: LoadingToastTask[];
  visible: boolean;
  start: (title: string, subtitle?: string) => number;
  update: (id: number, patch: LoadingToastPatch) => void;
  finish: (id: number) => void;
  clear: () => void;
}

export function createLoadingToastStore(
  scheduler: LoadingToastScheduler = defaultScheduler,
  delayMs = LOADING_TOAST_DELAY_MS,
) {
  let nextId = 1;
  let revealTimer: unknown = null;

  const stopTimer = () => {
    if (revealTimer != null) {
      scheduler.clearTimeout(revealTimer);
      revealTimer = null;
    }
  };

  return create<LoadingToastState>((set, get) => ({
    tasks: [],
    visible: false,

    start: (title, subtitle) => {
      const id = nextId++;
      const task: LoadingToastTask = {
        id,
        title,
        subtitle,
        startedAt: scheduler.now(),
      };
      const wasEmpty = get().tasks.length === 0;
      set((state) => ({ tasks: [...state.tasks, task] }));

      if (wasEmpty && !get().visible && revealTimer == null) {
        revealTimer = scheduler.setTimeout(() => {
          revealTimer = null;
          if (get().tasks.length > 0) {
            set({ visible: true });
          }
        }, delayMs);
      }
      return id;
    },

    update: (id, patch) => {
      set((state) => {
        if (!state.tasks.some((item) => item.id === id)) return state;
        return {
          tasks: state.tasks.map((item) =>
            item.id === id
              ? {
                  ...item,
                  ...(patch.title !== undefined ? { title: patch.title } : {}),
                  ...(patch.subtitle !== undefined ? { subtitle: patch.subtitle } : {}),
                }
              : item,
          ),
        };
      });
    },

    finish: (id) => {
      const remaining = get().tasks.filter((item) => item.id !== id);
      if (remaining.length === 0) {
        stopTimer();
        set({ tasks: [], visible: false });
      } else {
        set({ tasks: remaining });
      }
    },

    clear: () => {
      stopTimer();
      set({ tasks: [], visible: false });
    },
  }));
}

export const useLoadingToastStore = createLoadingToastStore();

export interface LoadingToastHandle {
  id: number;
  update: (patch: LoadingToastPatch) => void;
  finish: () => void;
}

export function beginLoadingToast(title: string, subtitle?: string): LoadingToastHandle {
  const id = useLoadingToastStore.getState().start(title, subtitle);
  let finished = false;
  return {
    id,
    update: (patch) => {
      if (!finished) useLoadingToastStore.getState().update(id, patch);
    },
    finish: () => {
      if (finished) return;
      finished = true;
      useLoadingToastStore.getState().finish(id);
    },
  };
}

export async function withLoadingToast<T>(
  title: string,
  subtitle: string | undefined,
  run: (handle: LoadingToastHandle) => Promise<T>,
): Promise<T> {
  const handle = beginLoadingToast(title, subtitle);
  try {
    return await run(handle);
  } finally {
    handle.finish();
  }
}
