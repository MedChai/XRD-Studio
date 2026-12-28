/** 状态栏(§15):光标读数、点数、保存状态。
 *
 *  电化学工作区只标出当前数据类型，谱图状态随 XRD 工作区显示。
 *
 *  光标 x 存的是**显示坐标**(与图上轴一致),读数格式与图表 tooltip
 *  共用 formatAxisReadout —— 两处显示不同读数会让人怀疑哪个是真的。
 */

import { useAnalysisStore, usePlotStore, useSelectionStore } from "../stores";
import { useXrdCompareStore } from "../features/compare/xrdCompareStore";
import { useHubStore } from "../features/hub/store";
import { HUB_COPY } from "../features/hub/copy";
import { formatAxisReadout, type XDisplay } from "../services/coords";
import { t } from "../i18n";

export function StatusBar() {
  const curve = useAnalysisStore((s) => s.curve);
  const status = useAnalysisStore((s) => s.status);
  const editError = useAnalysisStore((s) => s.editError);
  const peaksDirty = useAnalysisStore((s) => s.peaksDirty);
  const crosshair = usePlotStore((s) => s.crosshair);
  const cursor = usePlotStore((s) => s.cursor);
  const xView = usePlotStore((s) => s.xView);
  const activeWorkspace = useSelectionStore((s) => s.activeWorkspace);
  const cexActive = useSelectionStore((s) => s.cexActive);
  const xrdCompareActive = useSelectionStore((s) => s.xrdCompareActive);
  const ecDocKind = useSelectionStore((s) => s.ecDocKind);
  const compareCount = useXrdCompareStore((s) => s.items.length);
  const compareMode = useXrdCompareStore((s) => s.mode);
  const hubViewTab = useHubStore((s) => s.viewTab);
  const hubSelectedCount = useHubStore((s) => s.selectedItemKeys?.length ?? 0);
  const hubLatestUndo = useHubStore((s) => (s.undoStack && s.undoStack.length > 0 ? s.undoStack[s.undoStack.length - 1] : null));
  const feedbackVisible = useHubStore(s => s.viewTab === "inbox" ? !!s.dockFeedback : !!s.undoBanner);
  const undoLatest = useHubStore((s) => s.undoLatest);
  const view: XDisplay = curve && curve.xAxisType === "generic" ? "generic" : xView;

  const footerClass =
    "blur-surface flex h-[var(--statusbar-h)] min-h-[var(--statusbar-h)] min-w-0 shrink-0 items-center gap-3 overflow-hidden border-t border-[var(--divider)] bg-[var(--bg-sidebar)] px-3 text-[11px] leading-none text-[var(--text-secondary)]";

  if (activeWorkspace === "hub") {
    return (
      <footer
        className={footerClass}
        style={{ height: "var(--statusbar-h)" }}
      >
        <span className="tabular shrink-0 whitespace-nowrap">
          {hubViewTab === "inbox" && hubSelectedCount > 0
            ? `已选 ${hubSelectedCount} 份`
            : hubViewTab === "overview"
              ? `${HUB_COPY.title} · 性能总览`
              : `${HUB_COPY.title} · 就绪`}
        </span>
        <span className="min-w-2 flex-1" />
        {hubLatestUndo && !feedbackVisible && (
          <div className="flex min-w-0 items-center gap-2">
            <span
              className="min-w-0 truncate text-[var(--text-tertiary)]"
              title={`最近：${hubLatestUndo.message}`}
            >
              最近：{hubLatestUndo.message}
            </span>
            <button
              type="button"
              onClick={() => void undoLatest()}
              className="shrink-0 whitespace-nowrap font-medium text-[var(--accent)] hover:underline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--accent)]"
            >
              撤销
            </button>
          </div>
        )}
      </footer>
    );
  }

  if (cexActive) {
    return (
      <footer
        className={footerClass}
        style={{ height: "var(--statusbar-h)" }}
      >
        <span className="shrink-0 whitespace-nowrap">
          电化学数据 · {ecDocKind === "chi" ? "辰华 CV / EIS" : ecDocKind === "overview" ? "性能总览" : "蓝电 CEX"}
        </span>
        <span className="min-w-2 flex-1" />
      </footer>
    );
  }

  if (xrdCompareActive) {
    return (
      <footer
        className={footerClass}
        style={{ height: "var(--statusbar-h)" }}
      >
        <span className="shrink-0 whitespace-nowrap">
          {t.workspace.xrd} · {t.workspace.xrdCompare} · {compareMode === "stacked" ? "堆叠" : "叠加"}
        </span>
        <span className="min-w-2 flex-1" />
        <span className="tabular shrink-0 whitespace-nowrap">已选 {compareCount} 条曲线</span>
      </footer>
    );
  }

  return (
    <footer
      className={footerClass}
      style={{ height: "var(--statusbar-h)" }}
    >
      {crosshair && cursor ? (
        <>
          <span className="tabular shrink-0 whitespace-nowrap">{formatAxisReadout(cursor.x, view)}</span>
          <span className="tabular shrink-0 whitespace-nowrap">I {Math.max(0, Math.round(cursor.y)).toLocaleString()}</span>
        </>
      ) : (
        <span className="shrink-0 whitespace-nowrap">—</span>
      )}
      <span className="min-w-2 flex-1" />
      {curve && (
        <span className="tabular shrink-0 whitespace-nowrap">
          {curve.downsampled
            ? t.status.pointsDisplay(
                curve.pointCount.toLocaleString(),
                (curve.sourcePointCount ?? curve.pointCount).toLocaleString(),
              )
            : t.status.points(curve.pointCount.toLocaleString())}
        </span>
      )}
      {/* 参数改过但还没固化时给出提示 —— 否则用户点完「检测峰」看不出有没有生效 */}
      {curve && peaksDirty && status === "idle" && (
        <span className="shrink-0 whitespace-nowrap text-[var(--warning)]">{t.status.peaksDirty}</span>
      )}
      {editError ? (
        <div className="flex min-w-0 items-center gap-2">
          <span role="alert" title={editError} className="min-w-0 truncate text-[var(--warning)]">
            未保存 · {editError}
          </span>
          <button type="button" className="shrink-0 whitespace-nowrap underline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--accent)]"
            onClick={() => void useAnalysisStore.getState().discardFailedEdit()}>
            放弃草稿并重新载入
          </button>
        </div>
      ) : (
        <span
          className={
            "shrink-0 whitespace-nowrap " +
            (status === "idle" ? "text-[var(--success)]" : "text-[var(--warning)]")
          }
        >
          {status === "idle"
            ? t.status.saved
            : status === "committing"
              ? t.status.saving
              : status === "unsaved" ? t.status.unsaved : t.status.computing}
        </span>
      )}
    </footer>
  );
}
