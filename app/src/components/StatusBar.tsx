/** 状态栏(§15):光标读数、点数、保存状态。
 *
 *  电化学工作区只标出当前数据类型，谱图状态随 XRD 工作区显示。
 *
 *  光标 x 存的是**显示坐标**(与图上轴一致),读数格式与图表 tooltip
 *  共用 formatAxisReadout —— 两处显示不同读数会让人怀疑哪个是真的。
 */

import { useAnalysisStore, usePlotStore, useSelectionStore } from "../stores";
import { useXrdCompareStore } from "../features/compare/xrdCompareStore";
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
  const cexActive = useSelectionStore((s) => s.cexActive);
  const xrdCompareActive = useSelectionStore((s) => s.xrdCompareActive);
  const ecDocKind = useSelectionStore((s) => s.ecDocKind);
  const compareCount = useXrdCompareStore((s) => s.items.length);
  const compareMode = useXrdCompareStore((s) => s.mode);
  const view: XDisplay = curve && curve.xAxisType === "generic" ? "generic" : xView;

  if (cexActive) {
    return (
      <footer
        className="blur-surface flex shrink-0 items-center gap-4 border-t border-[var(--divider)] bg-[var(--bg-sidebar)] px-3 text-[11px] text-[var(--text-secondary)]"
        style={{ height: "var(--statusbar-h)" }}
      >
        <span>电化学数据 · {ecDocKind === "chi" ? "辰华 CV / EIS" : ecDocKind === "overview" ? "性能总览" : "蓝电 CEX"}</span>
        <span className="flex-1" />
      </footer>
    );
  }

  if (xrdCompareActive) {
    return (
      <footer
        className="blur-surface flex shrink-0 items-center gap-4 border-t border-[var(--divider)] bg-[var(--bg-sidebar)] px-3 text-[11px] text-[var(--text-secondary)]"
        style={{ height: "var(--statusbar-h)" }}
      >
        <span>
          {t.workspace.xrd} · {t.workspace.xrdCompare} · {compareMode === "stacked" ? "堆叠" : "叠加"}
        </span>
        <span className="flex-1" />
        <span className="tabular">已选 {compareCount} 条曲线</span>
      </footer>
    );
  }

  return (
    <footer
      className="blur-surface flex shrink-0 items-center gap-4 border-t border-[var(--divider)] bg-[var(--bg-sidebar)] px-3 text-[11px] text-[var(--text-secondary)]"
      style={{ height: "var(--statusbar-h)" }}
    >
      {crosshair && cursor ? (
        <>
          <span className="tabular">{formatAxisReadout(cursor.x, view)}</span>
          <span className="tabular">I {Math.max(0, Math.round(cursor.y)).toLocaleString()}</span>
        </>
      ) : (
        <span>—</span>
      )}
      <span className="flex-1" />
      {curve && (
        <span className="tabular">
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
        <span className="text-[var(--warning)]">{t.status.peaksDirty}</span>
      )}
      {editError ? (
        <>
          <span role="alert" title={editError} className="truncate text-[var(--warning)]">
            未保存 · {editError}
          </span>
          <button type="button" className="shrink-0 underline"
            onClick={() => void useAnalysisStore.getState().discardFailedEdit()}>
            放弃草稿并重新载入
          </button>
        </>
      ) : (
        <span className={status === "idle" ? "text-[var(--success)]" : "text-[var(--warning)]"}>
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
