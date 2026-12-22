/** Toast(§68):成功 ✓ / 失败人话,永不显示 traceback；
 *  LoadingToast: 贴顶栏居中的精致毛玻璃加载胶囊，独立于成败提示，互不顶掉。
 *  提供轻量全站提示去重/抑制注册表，供局部灵动岛接管原地反馈时避免双弹重叠。 */

import { useEffect, useState, useSyncExternalStore } from "react";
import { AlertCircle, CheckCircle2, Loader2, X } from "lucide-react";
import { useUiStore } from "../stores";
import { useLoadingToastStore, type LoadingToastTask } from "../stores/loadingToast";
import { cn } from "./cn";

export type ToastKind = "success" | "error";

export interface GlobalToastPayload {
  kind: ToastKind;
  text: string;
}

export interface ToastSuppressionRule {
  /** 仅抑制指定的提示类型；默认仅抑制 success，避免静默吞掉意外错误。 */
  kinds?: readonly ToastKind[];
  /** 可选文本匹配器：仅当返回 true 时抑制对应提示。 */
  matchText?: (text: string) => boolean;
}

interface NormalizedSuppressionRule {
  kinds: readonly ToastKind[];
  matchText?: (text: string) => boolean;
}

const DEFAULT_SUPPRESSED_KINDS: readonly ToastKind[] = ["success"];
const suppressionRules = new Map<string, NormalizedSuppressionRule>();
const suppressionListeners = new Set<() => void>();
let suppressionVersion = 0;

function emitSuppressionChange() {
  suppressionVersion++;
  for (const listener of suppressionListeners) listener();
}

function subscribeSuppressions(listener: () => void) {
  suppressionListeners.add(listener);
  return () => {
    suppressionListeners.delete(listener);
  };
}

function getSuppressionVersion() {
  return suppressionVersion;
}

/** 清除指定来源的全站提示抑制规则。 */
export function clearGlobalToastSuppression(source: string): void {
  if (suppressionRules.delete(source)) {
    emitSuppressionChange();
  }
}

/** 注册或更新全站提示抑制来源；返回清理函数，可直接用于 useEffect。 */
export function suppressGlobalToast(
  source: string,
  activeOrRule: boolean | ToastSuppressionRule = true,
): () => void {
  if (!activeOrRule) {
    clearGlobalToastSuppression(source);
    return () => {};
  }

  const rule: NormalizedSuppressionRule =
    activeOrRule === true
      ? { kinds: DEFAULT_SUPPRESSED_KINDS }
      : {
          kinds:
            activeOrRule.kinds && activeOrRule.kinds.length > 0
              ? activeOrRule.kinds
              : DEFAULT_SUPPRESSED_KINDS,
          matchText: activeOrRule.matchText,
        };

  suppressionRules.set(source, rule);
  emitSuppressionChange();

  return () => {
    if (suppressionRules.get(source) === rule) {
      suppressionRules.delete(source);
      emitSuppressionChange();
    }
  };
}

/** 判断当前全站 Toast 是否被任一已注册来源抑制。 */
export function isGlobalToastSuppressed(toast?: GlobalToastPayload): boolean {
  if (suppressionRules.size === 0) return false;
  if (!toast) return true;
  for (const rule of suppressionRules.values()) {
    if (!rule.kinds.includes(toast.kind)) continue;
    if (rule.matchText && !rule.matchText(toast.text)) continue;
    return true;
  }
  return false;
}

/** 纯判断辅助：结合 silent、来源与当前抑制规则决定是否展示全站兜底 Toast。 */
export function shouldRenderGlobalToast(
  toast: GlobalToastPayload | null | undefined,
  opts?: { source?: string; silent?: boolean },
): boolean {
  if (!toast) return false;
  if (opts?.silent) return false;
  if (opts?.source && suppressionRules.has(opts.source)) {
    const rule = suppressionRules.get(opts.source);
    if (
      rule &&
      rule.kinds.includes(toast.kind) &&
      (!rule.matchText || rule.matchText(toast.text))
    ) {
      return false;
    }
  }
  return !isGlobalToastSuppressed(toast);
}

/** 供局部浮空岛组件声明式抑制重叠的全站提示，卸载时自动释放。 */
export function useGlobalToastSuppression(
  source: string,
  activeOrRule: boolean | ToastSuppressionRule = true,
): void {
  const active = Boolean(activeOrRule);
  const kindsKey =
    typeof activeOrRule === "object" && activeOrRule !== null && activeOrRule.kinds
      ? activeOrRule.kinds.join(",")
      : "success";
  const matchText =
    typeof activeOrRule === "object" && activeOrRule !== null
      ? activeOrRule.matchText
      : undefined;

  useEffect(() => {
    if (!active) {
      clearGlobalToastSuppression(source);
      return;
    }
    const kinds = kindsKey.split(",").filter((k): k is ToastKind => k === "success" || k === "error");
    return suppressGlobalToast(source, { kinds, matchText });
  }, [source, active, kindsKey, matchText]);
}

export interface ToastProps {
  source?: string;
  silent?: boolean;
}

export function Toast({ source, silent = false }: ToastProps = {}) {
  const toast = useUiStore((s) => s.toast);
  const dismiss = useUiStore((s) => s.dismissToast);
  useSyncExternalStore(subscribeSuppressions, getSuppressionVersion, getSuppressionVersion);

  if (!shouldRenderGlobalToast(toast, { source, silent }) || !toast) return null;

  return (
    <div
      data-global-toast="true"
      className="pointer-events-none fixed inset-x-0 bottom-[var(--toast-bottom,calc(var(--statusbar-h)+56px))] z-50 flex justify-center px-4"
    >
      <div
        role={toast.kind === "error" ? "alert" : "status"}
        aria-live={toast.kind === "error" ? "assertive" : "polite"}
        className={cn(
          "capsule-glass capsule-dock-enter-bottom pointer-events-auto flex max-w-[min(92vw,480px)] items-center gap-2 rounded-full px-4 py-2 text-[13px] text-[var(--text-primary)]",
          toast.kind === "error" &&
            "border-[color-mix(in_srgb,var(--danger)_34%,var(--capsule-border))] bg-[color-mix(in_srgb,var(--danger)_10%,var(--capsule-bg))]",
        )}
      >
        {toast.kind === "success" ? (
          <CheckCircle2 size={15} className="shrink-0 text-[var(--success)]" />
        ) : (
          <AlertCircle size={15} className="shrink-0 text-[var(--danger)]" />
        )}
        <span className="min-w-0 truncate">{toast.text}</span>
        <button
          type="button"
          aria-label="关闭提示"
          className="capsule-transition ml-1 inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[var(--text-tertiary)] hover:bg-[var(--hover)] hover:text-[var(--text-primary)] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--accent)]"
          onClick={dismiss}
        >
          <X size={13} />
        </button>
      </div>
    </div>
  );
}

export function LoadingToast() {
  const tasks = useLoadingToastStore((s) => s.tasks);
  const visible = useLoadingToastStore((s) => s.visible);
  const [rendered, setRendered] = useState(false);
  const [snapshot, setSnapshot] = useState<{ primary: LoadingToastTask; extra: number } | null>(
    null,
  );

  useEffect(() => {
    if (visible && tasks.length > 0) {
      setSnapshot({ primary: tasks[tasks.length - 1], extra: tasks.length - 1 });
      setRendered(true);
      return;
    }
    if (!visible && rendered) {
      const timer = window.setTimeout(() => {
        setRendered(false);
        setSnapshot(null);
      }, 150);
      return () => window.clearTimeout(timer);
    }
  }, [visible, tasks, rendered]);

  if (!rendered || !snapshot) return null;
  const active = visible && tasks.length > 0;
  const primary = active ? tasks[tasks.length - 1] : snapshot.primary;
  const extra = active ? tasks.length - 1 : snapshot.extra;

  return (
    <div
      role="status"
      aria-live="polite"
      data-loading-toast="true"
      className={cn(
        "capsule-transition pointer-events-none fixed inset-x-0 top-[58px] z-50 flex justify-center px-4",
        active ? "translate-y-0 opacity-100" : "-translate-y-1.5 opacity-0",
      )}
    >
      <div className="capsule-glass relative inline-flex min-w-[240px] max-w-[min(88vw,460px)] items-center gap-2.5 overflow-hidden rounded-full border-[color-mix(in_srgb,var(--accent)_32%,var(--capsule-border))] px-4 py-2">
        <Loader2 size={15} className="shrink-0 animate-spin text-[var(--accent)]" />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <span className="truncate text-[13px] font-semibold leading-tight text-[var(--text-primary)]">
              {primary.title}
            </span>
            {extra > 0 && (
              <span className="shrink-0 rounded-full bg-[color-mix(in_srgb,var(--accent)_14%,transparent)] px-1.5 py-0.5 text-[10.5px] font-medium tabular-nums text-[var(--accent)]">
                +{extra} 项
              </span>
            )}
          </div>
          {primary.subtitle && (
            <div
              className="mt-0.5 truncate text-[11px] leading-tight text-[var(--text-secondary)]"
              title={primary.subtitle}
            >
              {primary.subtitle}
            </div>
          )}
        </div>
        <div
          aria-hidden="true"
          className="absolute inset-x-3 bottom-0 h-[2px] overflow-hidden rounded-full bg-[color-mix(in_srgb,var(--accent)_14%,transparent)]"
        >
          <div className="loading-toast-bar h-full w-1/3 rounded-full bg-[var(--accent)]" />
        </div>
      </div>
    </div>
  );
}
