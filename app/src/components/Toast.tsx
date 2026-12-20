/** Toast(§68):成功 ✓ / 失败人话,永不显示 traceback；
 *  LoadingToast: 顶部居中醒目加载浮层，独立于底部成败提示，互不顶掉。 */

import { useEffect, useState } from "react";
import { AlertCircle, CheckCircle2, Loader2, X } from "lucide-react";
import { useUiStore } from "../stores";
import { useLoadingToastStore, type LoadingToastTask } from "../stores/loadingToast";

export function Toast() {
  const toast = useUiStore((s) => s.toast);
  const dismiss = useUiStore((s) => s.dismissToast);
  if (!toast) return null;

  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-12 z-50 flex justify-center">
      <div
        className={
          "pointer-events-auto tr flex max-w-[480px] items-center gap-2 rounded-full border px-4 py-2 text-[13px] shadow-[var(--shadow-dialog)] backdrop-blur-2xl " +
          (toast.kind === "success"
            ? "border-[var(--divider)] bg-[var(--bg-elevated)] text-[var(--text-primary)]"
            : "border-[color-mix(in_srgb,var(--danger)_30%,transparent)] bg-[color-mix(in_srgb,var(--danger)_10%,var(--bg-elevated))] text-[var(--text-primary)]")
        }
        style={{ animation: "toast-in 180ms cubic-bezier(.2,.8,.2,1)" }}
      >
        {toast.kind === "success" ? (
          <CheckCircle2 size={15} className="shrink-0 text-[var(--success)]" />
        ) : (
          <AlertCircle size={15} className="shrink-0 text-[var(--danger)]" />
        )}
        <span>{toast.text}</span>
        <button
          className="tr ml-1 text-[var(--text-tertiary)] hover:text-[var(--text-primary)]"
          onClick={dismiss}
        >
          <X size={13} />
        </button>
      </div>
      <style>{`@keyframes toast-in{from{opacity:0;transform:translateY(6px)}to{opacity:1;transform:translateY(0)}}`}</style>
    </div>
  );
}

export function LoadingToast() {
  const tasks = useLoadingToastStore((s) => s.tasks);
  const visible = useLoadingToastStore((s) => s.visible);
  const [rendered, setRendered] = useState(false);
  const [snapshot, setSnapshot] = useState<{ primary: LoadingToastTask; extra: number } | null>(null);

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
      className={
        "pointer-events-none fixed inset-x-0 top-14 z-50 flex justify-center px-4 transition-all duration-150 ease-out " +
        (active ? "translate-y-0 opacity-100" : "-translate-y-1.5 opacity-0")
      }
    >
      <div className="relative flex min-w-[300px] max-w-[min(92vw,540px)] items-center gap-3 overflow-hidden rounded-[var(--radius-card)] border border-[color-mix(in_srgb,var(--accent)_42%,var(--divider))] bg-[var(--bg-elevated)] px-5 py-3 shadow-[0_14px_38px_rgba(0,0,0,0.2)] backdrop-blur-2xl">
        <Loader2 size={18} className="shrink-0 animate-spin text-[var(--accent)]" />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <span className="truncate text-[15px] font-semibold leading-snug text-[var(--text-primary)]">
              {primary.title}
            </span>
            {extra > 0 && (
              <span className="shrink-0 rounded-full bg-[color-mix(in_srgb,var(--accent)_14%,transparent)] px-2 py-0.5 text-[11px] font-medium tabular-nums text-[var(--accent)]">
                +{extra} 项
              </span>
            )}
          </div>
          {primary.subtitle && (
            <div className="mt-0.5 truncate text-[12px] text-[var(--text-secondary)]" title={primary.subtitle}>
              {primary.subtitle}
            </div>
          )}
        </div>
        <div
          aria-hidden="true"
          className="absolute inset-x-0 bottom-0 h-[2.5px] overflow-hidden bg-[color-mix(in_srgb,var(--accent)_14%,transparent)]"
        >
          <div className="loading-toast-bar h-full w-1/3 rounded-full bg-[var(--accent)]" />
        </div>
      </div>
      <style>{`
        @keyframes loading-toast-slide {
          0% { transform: translateX(-110%); }
          100% { transform: translateX(360%); }
        }
        .loading-toast-bar {
          animation: loading-toast-slide 1.15s cubic-bezier(.4,0,.2,1) infinite;
        }
      `}</style>
    </div>
  );
}
