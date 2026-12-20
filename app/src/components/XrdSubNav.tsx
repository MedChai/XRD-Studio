/** XRD 工作区子导航栏：对齐电化学工作区顶栏样式，提供「单谱分析 | 叠加对比」一键切换。 */

import { useMemo } from "react";
import { Layers, LineChart } from "lucide-react";
import { Button } from "./controls";
import { cn } from "./cn";
import { useAnalysisStore, useProjectStore, useSelectionStore } from "../stores";
import { useXrdCompareStore } from "../features/compare/xrdCompareStore";
import { showXrdCompareWorkspace, showXrdSingleWorkspace } from "../features/echem/open";
import { t } from "../i18n";

export function XrdSubNav() {
  const xrdCompareActive = useSelectionStore((s) => s.xrdCompareActive);
  const loadedDatasetId = useAnalysisStore((s) => s.loadedDatasetId);
  const samples = useProjectStore((s) => s.samples);
  const compareCount = useXrdCompareStore((s) => s.items.length);

  const currentLabel = useMemo(() => {
    if (loadedDatasetId == null) return null;
    for (const sample of samples) {
      const ds = sample.datasets.find((d) => d.id === loadedDatasetId);
      if (ds) return ds.name === sample.name ? sample.name : `${sample.name} · ${ds.name}`;
      for (const batch of sample.batches) {
        const bds = batch.datasets.find((d) => d.id === loadedDatasetId);
        if (bds) return `${sample.name} · ${bds.name}`;
      }
    }
    return null;
  }, [samples, loadedDatasetId]);

  return (
    <div className="flex min-w-0 shrink-0 items-center gap-2 border-b border-[var(--divider)] bg-[var(--bg-sidebar)] px-3 py-1.5">
      <div className="flex min-w-0 flex-1 items-center gap-2 text-[12px] text-[var(--text-secondary)]">
        <span className="shrink-0 font-semibold text-[var(--text-primary)]">{t.workspace.xrd}</span>
        {xrdCompareActive ? (
          <span className="truncate">
            {compareCount > 0 ? `已选 ${compareCount} 条对比曲线` : "多谱叠加 / 堆叠对比"}
          </span>
        ) : currentLabel ? (
          <span className="truncate" title={currentLabel}>
            {currentLabel}
          </span>
        ) : null}
      </div>
      <nav aria-label="XRD 视图切换" className="flex shrink-0 items-center gap-2">
        <Button
          kind={!xrdCompareActive ? "primary" : "secondary"}
          aria-pressed={!xrdCompareActive}
          onClick={showXrdSingleWorkspace}
        >
          <LineChart size={14} />
          {t.workspace.xrdSingle}
        </Button>
        <Button
          kind={xrdCompareActive ? "primary" : "secondary"}
          aria-pressed={xrdCompareActive}
          onClick={showXrdCompareWorkspace}
        >
          <Layers size={14} />
          {t.workspace.xrdCompare}
          {compareCount > 0 && (
            <span
              className={cn(
                "rounded-full px-1.5 text-[11px] leading-4 tabular-nums",
                xrdCompareActive
                  ? "bg-white/20 text-white"
                  : "bg-[var(--selected)] text-[var(--accent)]",
              )}
            >
              {compareCount}
            </span>
          )}
        </Button>
      </nav>
    </div>
  );
}
