/** 底部液态玻璃悬浮数据表（主人拍板定案 #3）。
 *
 *  - 默认收起，仅在画布底部浮现一颗精致的液态玻璃胶囊「数据表 ⌃」；
 *  - 点击后以 Liquid Glass 悬浮面板（.ec-glass-sheet）从底部优雅弹出，展示完整 CexDataPane；
 *  - 不挤压主画布、不恢复 49% 硬分屏，支持切换紧凑/加高高度与一键关闭；
 *  - 点击曲线数据点时亦可自动弹出并定位到对应循环/工步/记录行。
 */

import { useEffect } from "react";
import { ChevronUp, Maximize2, Minimize2, Table2, X } from "lucide-react";
import { cn } from "../../components/cn";
import { CexDataPane } from "./cex/CexDataPane";
import { formatValue, unitLabel, type CexDocument, type CexLocation } from "./cex/model";
import { useEcWorkspaceStore } from "./cex/workspaceStore";

export function EcFloatingDataSheet({
  doc,
  first,
  last,
  base,
  focus,
  locate,
  selectCycle,
}: {
  doc: CexDocument;
  first: number;
  last: number;
  base: boolean;
  focus: CexLocation | null;
  locate: (number: number) => void;
  selectCycle: (number: number) => void;
}) {
  const open = useEcWorkspaceStore((s) => s.dataSheetOpen);
  const height = useEcWorkspaceStore((s) => s.dataSheetHeight);
  const setOpen = useEcWorkspaceStore((s) => s.setDataSheetOpen);
  const setHeight = useEcWorkspaceStore((s) => s.setDataSheetHeight);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, setOpen]);

  return (
    <>
      {!open && (
        <div className="pointer-events-none absolute inset-x-0 bottom-2.5 z-20 flex justify-center px-4">
          <button
            type="button"
            aria-label="展开原始循环与工步数据表"
            data-ec-datasheet-trigger="true"
            onClick={() => setOpen(true)}
            className="capsule-glass capsule-transition pointer-events-auto inline-flex h-8 items-center gap-1.5 rounded-full px-3.5 text-[12px] font-medium text-[var(--text-primary)] hover:scale-[1.01]"
          >
            <Table2 size={13} className="text-[var(--accent)]" />
            <span>数据表</span>
            <span className="text-[11px] tabular-nums text-[var(--text-secondary)]">
              {doc.counts.cycles.toLocaleString()} 圈
            </span>
            {focus && (
              <span className="rounded-full bg-[var(--selected)] px-1.5 text-[11px] tabular-nums text-[var(--accent)]">
                记录 #{focus.record.number}
              </span>
            )}
            <ChevronUp size={13} className="text-[var(--text-secondary)]" />
          </button>
        </div>
      )}

      {open && (
        <div
          role="dialog"
          aria-label="蓝电悬浮数据表"
          data-ec-floating-datasheet="true"
          className={cn(
            "ec-glass-sheet capsule-transition absolute inset-x-3 bottom-3 z-30 flex min-h-0 flex-col overflow-hidden",
            height === "tall" ? "h-[66%]" : "h-[44%]",
          )}
        >
          <div className="flex shrink-0 items-center justify-between gap-2 border-b border-[var(--divider)] px-3 py-1.5 text-[12px]">
            <div className="flex min-w-0 items-center gap-2">
              <Table2 size={13} className="shrink-0 text-[var(--accent)]" />
              <span className="truncate font-medium text-[var(--text-primary)]">
                {doc.name} · 原始循环 / 工步数据表
              </span>
              {focus && (
                <span className="hidden truncate rounded-full bg-[var(--selected)] px-2 py-0.5 text-[11px] tabular-nums text-[var(--accent)] sm:inline-flex">
                  记录 #{focus.record.number} · {formatValue(focus.record.voltage, "V")} V ·{" "}
                  {formatValue(focus.record.current, "mA", base)} {unitLabel("mA", base)}
                </span>
              )}
            </div>
            <div className="flex shrink-0 items-center gap-1">
              <button
                type="button"
                title={height === "tall" ? "切换紧凑高度" : "切换加高视野"}
                aria-label={height === "tall" ? "切换紧凑高度" : "切换加高视野"}
                onClick={() => setHeight(height === "tall" ? "compact" : "tall")}
                className="tr flex h-6 w-6 items-center justify-center rounded-[var(--radius-control)] text-[var(--text-secondary)] hover:bg-[var(--hover)] hover:text-[var(--text-primary)]"
              >
                {height === "tall" ? <Minimize2 size={12} /> : <Maximize2 size={12} />}
              </button>
              <button
                type="button"
                title="收起悬浮数据表 (Esc)"
                aria-label="收起悬浮数据表"
                onClick={() => setOpen(false)}
                className="tr flex h-6 w-6 items-center justify-center rounded-[var(--radius-control)] text-[var(--text-secondary)] hover:bg-[var(--hover)] hover:text-[var(--text-primary)]"
              >
                <X size={13} />
              </button>
            </div>
          </div>
          <div className="flex min-h-0 flex-1 flex-col bg-[var(--bg-panel)]/75">
            <CexDataPane
              doc={doc}
              first={first}
              last={last}
              base={base}
              focus={focus}
              locate={locate}
              selectCycle={selectCycle}
            />
          </div>
        </div>
      )}
    </>
  );
}
