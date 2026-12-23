import { useState } from "react";
import { ChevronDown, ChevronUp, RefreshCw, Sparkles } from "lucide-react";
import { t } from "../../../i18n";
import { HUB_COPY } from "../copy";
import type { WatchUnreadSummaryResponse } from "../../echem/folderWatch";
import { ScopePickerPopover } from "../../echem/overview/ScopePickerPopover";
import type { OverviewTarget } from "../../echem/overview/model";
import type { PerformanceCard } from "./buildSamplePerformance";

const p = t.archivePerformance;
const MAX_VISIBLE_CARDS = 3;

export interface ArchivePerformanceStripProps {
  cards: PerformanceCard[];
  loading: boolean;
  failed: boolean;
  onRetry?: () => void;
  scopeTarget: OverviewTarget | null;
  rootName: string;
  hasScopedFilter: boolean;
  onApplyScope: (next: OverviewTarget) => void;
  onClearScope?: () => void;
  unreadSummary: WatchUnreadSummaryResponse | null;
  onOpenNewData?: () => void;
  onSelectCard: (card: PerformanceCard) => void;
}

export function ArchivePerformanceStrip({
  cards,
  loading,
  failed,
  onRetry,
  scopeTarget,
  rootName,
  hasScopedFilter,
  onApplyScope,
  onClearScope,
  unreadSummary,
  onOpenNewData,
  onSelectCard,
}: ArchivePerformanceStripProps) {
  const [expanded, setExpanded] = useState(false);

  // 只有 XRD 且无电化学卡片、无加载失败时，不渲染空卡片占位。
  if (cards.length === 0 && !loading && !failed) {
    return null;
  }

  const visibleCards = expanded ? cards : cards.slice(0, MAX_VISIBLE_CARDS);
  const hiddenCount = Math.max(0, cards.length - MAX_VISIBLE_CARDS);
  const unreadTotal = unreadSummary?.total ?? 0;

  return (
    <section
      className="hub-perf-strip"
      data-archive-performance-strip="true"
      aria-label={p.title}
    >
      <div className="hub-perf-header">
        <div className="hub-perf-title-group">
          <h3 className="hub-perf-title">{p.title}</h3>
          {loading && (
            <span className="hub-perf-status" role="status">
              <RefreshCw size={11} className="animate-spin" />
              {p.pending}
            </span>
          )}
          {!loading && failed && (
            <span className="hub-perf-status hub-warn">
              {p.failed}
              {onRetry && (
                <button type="button" className="hub-perf-link" onClick={onRetry}>
                  {p.retry}
                </button>
              )}
            </span>
          )}
        </div>

        <div className="hub-perf-controls">
          {unreadTotal > 0 && (
            <button
              type="button"
              className="hub-perf-unread"
              data-archive-unread-pill="true"
              title={`当前范围内有 ${unreadTotal} 份未确认的新数据或更新（新加入 ${unreadSummary?.newCount ?? 0}，有更新 ${unreadSummary?.updatedCount ?? 0}）`}
              onClick={onOpenNewData}
            >
              <Sparkles size={11} />
              <span>{p.unread(unreadTotal)}</span>
            </button>
          )}
          {scopeTarget && (
            <div className="flex shrink-0 items-center gap-1.5" data-hub-archive-scope="true">
              <span className="hidden text-[11px] text-[var(--text-tertiary)] sm:inline" title={p.scope}>
                {p.scope}
              </span>
              <ScopePickerPopover
                compact
                align="end"
                target={scopeTarget}
                rootName={rootName}
                tooltipPrefix={`当前共享文件夹范围（${p.scope}）`}
                onApply={onApplyScope}
                onClear={hasScopedFilter ? onClearScope : undefined}
              />
            </div>
          )}
        </div>
      </div>

      {visibleCards.length > 0 && (
        <div className="hub-perf-grid">
          {visibleCards.map((card) => (
            <button
              key={card.role}
              type="button"
              className="hub-perf-card"
              data-archive-perf-card={card.role}
              onClick={() => onSelectCard(card)}
              title={`${HUB_COPY.ec.groups[card.role]} · ${card.condition}\n${card.lines.join("\n")}`}
            >
              <div className="hub-perf-card-top">
                <span className="hub-perf-card-role">{HUB_COPY.ec.groups[card.role]}</span>
                {card.updated && (
                  <span className="hub-perf-badge" data-perf-updated-badge="true">
                    {p.updated}
                  </span>
                )}
                {card.repLabel && (
                  <span className="hub-perf-rep" title={card.repLabel}>
                    {card.repLabel}
                  </span>
                )}
              </div>
              <div className="hub-perf-line tabular-nums">{card.lines[0] || p.noResult}</div>
              <div className="hub-perf-line hub-perf-line-secondary tabular-nums">{card.lines[1] || ""}</div>
              <div className="hub-perf-condition">{card.condition}</div>
            </button>
          ))}
        </div>
      )}

      {hiddenCount > 0 && (
        <div className="mt-1.5 flex justify-end">
          <button
            type="button"
            className="hub-action hub-muted text-[11px]"
            aria-expanded={expanded}
            onClick={() => setExpanded((v) => !v)}
          >
            {expanded ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
            {expanded ? p.less : p.more(hiddenCount)}
          </button>
        </div>
      )}
    </section>
  );
}
