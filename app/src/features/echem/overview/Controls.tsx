import { useState } from "react";
import * as Popover from "@radix-ui/react-popover";
import { ChevronDown } from "lucide-react";
import { cn } from "../../../components/cn";
import { Button } from "../../../components/controls";
import { t } from "../../../i18n";
import type { CexOverviewSummary, OverviewRow } from "./model";
import { useOverviewStore } from "./store";

const text = t.ecOverview;

export const menuRow = "flex items-center justify-between gap-3 py-1";
export const menuInput = "cex-input h-7 w-40 min-w-0 text-[12px] tabular-nums";

export function OverviewMenu({ label, badge, align = "start", disabled, children, open, onOpenChange, wide }: {
  label: React.ReactNode;
  badge?: number | boolean;
  align?: "start" | "end";
  disabled?: boolean;
  children: React.ReactNode;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  wide?: boolean;
}) {
  return (
    <Popover.Root open={open} onOpenChange={onOpenChange}>
      <Popover.Trigger asChild>
        <Button disabled={disabled} className={cn(
          "shrink-0 gap-1 whitespace-nowrap px-2 text-[12px] data-[state=open]:border-[var(--accent)]",
          badge && "border-[var(--accent)] bg-[var(--selected)] text-[var(--accent)]",
        )}>
          {label}
          {!!badge && (typeof badge === "number"
            ? <span className="rounded-full bg-[var(--accent)] px-1.5 text-[10px] text-white">{badge}</span>
            : <span className="size-1.5 rounded-full bg-[var(--accent)]" />)}
          <ChevronDown size={12} />
        </Button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content sideOffset={5} collisionPadding={10} align={align}
          className={cn("z-50 max-h-[var(--radix-popover-content-available-height)] max-w-[calc(100vw-20px)] divide-y divide-[var(--divider)] overflow-auto overscroll-contain rounded-[var(--radius-panel)] border border-[var(--divider)] bg-[var(--bg-panel)] px-3 py-1 text-[12px] text-[var(--text-primary)] shadow-[var(--shadow-dialog)]",
            wide ? "w-[380px]" : "w-[316px]")}>
          {children}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

export function MenuSection({ title, children }: { title: string; children: React.ReactNode }) {
  return <section className="py-2">
    <h3 className="mb-1 text-[11px] font-semibold text-[var(--text-secondary)]">{title}</h3>
    {children}
  </section>;
}

export function RateSelect({ side, counts, total }: {
  side: "chart" | "table";
  counts: ReadonlyMap<string, number>;
  total: number;
}) {
  const value = useOverviewStore((s) => side === "table" ? s.tableRate : s.chartRate);
  const setRate = useOverviewStore((s) => s.setRate);
  const sync = useOverviewStore((s) => s.syncRates);
  const toggle = useOverviewStore((s) => s.toggleSync);
  const table = side === "table";
  return (
    <MenuSection title={table ? text.filterRate : text.chartRateGroup}>
      {!table && <label className={menuRow} title={text.syncTip}>
        {text.chartRate}
        <select className={menuInput} value={sync ? "sync" : "independent"} onChange={toggle}>
          <option value="sync">{text.followTable}</option>
          <option value="independent">{text.independent}</option>
        </select>
      </label>}
      <label className={menuRow} title={text.rateTip}>
        {text.rateLevel}
        <select aria-label={table ? text.tableRate : text.chartRate}
          className={menuInput} value={value}
          onChange={(event) => setRate(side, event.target.value)}>
          <option value="">{text.allRates} ({total})</option>
          {value && !counts.has(value) && <option value={value}>{value} (0)</option>}
          {[...counts].map(([key, count]) => <option key={key} value={key}>{key} ({count})</option>)}
        </select>
      </label>
      {table && <label className={menuRow} title={text.syncTip}>
        {text.syncChart}
        <input type="checkbox" checked={sync} onChange={toggle} />
      </label>}
    </MenuSection>
  );
}

export function CycleEditor({ row, summary }: { row: OverviewRow; summary: CexOverviewSummary }) {
  const [open, setOpen] = useState(false);
  const adjust = useOverviewStore((s) => s.adjustBase);
  const globalBase = useOverviewStore((s) => s.options.baseCycle);
  const override = useOverviewStore((s) => s.options.baseCycleOverrides[row.relativePath]);
  const apply = (cycle: number | null) => {
    setOpen(false);
    void adjust(row, cycle);
  };
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <button type="button" title={`${text.edit} · ${summary.baseReason}`}
          aria-label={`${text.edit} · ${row.fileName}`}
          className="rounded bg-[var(--selected)] px-1.5 text-[11px] font-semibold text-[var(--accent)] hover:underline">
          C{summary.baseCycle ?? "?"}{override != null && "*"}
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content align="start" sideOffset={5} collisionPadding={8}
          onClick={(event) => event.stopPropagation()} onDoubleClick={(event) => event.stopPropagation()}
          className="z-50 max-h-[var(--radix-popover-content-available-height)] w-[316px] max-w-[92vw] overflow-auto rounded-lg border border-[var(--divider)] bg-[var(--bg-panel)] p-3 text-[12px] shadow-[var(--shadow-dialog)]">
          <p className="truncate font-medium">{row.fileName}</p>
          <p className="my-1 text-[11px] text-[var(--text-secondary)]">{summary.baseReason}</p>
          <form className="flex items-center gap-1.5" onSubmit={(event) => {
            event.preventDefault();
            apply(Number(new FormData(event.currentTarget).get("cycle")));
          }}>
            <label>{text.base} <input type="number" name="cycle" className="cex-input h-6 w-16" required
              min={1} max={summary.totalCycles} step={1} defaultValue={summary.baseCycle ?? 1} /></label>
            <Button kind="primary" type="submit">{text.apply}</Button>
            <Button type="button" kind="ghost" disabled={override == null} onClick={() => apply(null)}>
              {globalBase == null ? text.reset : text.followGlobal}
            </Button>
          </form>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
