import { useState } from "react";
import { ChevronDown, ChevronUp, RefreshCw, Sparkles } from "lucide-react";
import { t } from "../../../i18n";
import { HUB_COPY } from "../copy";
import type { PerformanceCard } from "./buildSamplePerformance";

const p = t.archivePerformance;
const MAX_VISIBLE_CARDS = 3;

export interface ArchivePerformanceStripProps {
  cards: PerformanceCard[];
  loading: boolean;
  failed: boolean;
  onRetry?: () => void;
  /** 本样品已归档文件里的新加入 / 已更新数量（不混入未归类新文件） */
  sampleNewCount?: number;
  sampleUpdatedCount?: number;
  onOpenNewData?: () => void;
  onSelectCard: (card: PerformanceCard) => void;
}

export function ArchivePerformanceStrip({
  cards,
  loading,
  failed,
  onRetry,
  sampleNewCount = 0,
  sampleUpdatedCount = 0,
  onOpenNewData,
  onSelectCard,
}: ArchivePerformanceStripProps) {
  const [expanded, setExpanded] = useState(false);

  const visibleCards = expanded ? cards : cards.slice(0, MAX_VISIBLE_CARDS);
  const hiddenCount = Math.max(0, cards.length - MAX_VISIBLE_CARDS);
  // 顶部只提示本样品已归档文件的变化，未归类的新文件留在收件箱与性能总览里处理。
  const linkedNew = sampleNewCount;
  const linkedUpdated = sampleUpdatedCount;
  const hasArchivedChanges = linkedNew + linkedUpdated > 0;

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
          {hasArchivedChanges && (
            <button
              type="button"
              className={`hub-perf-unread${linkedUpdated > 0 && linkedNew === 0 ? " hub-perf-unread-updated" : ""}`}
              data-archive-changes-pill="true"
              title="本样品已归档文件里有新的变化，点击查看变化预览"
              onClick={onOpenNewData}
            >
              <Sparkles size={11} />
              <span>{p.archivedChanges(linkedUpdated, linkedNew)}</span>
            </button>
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
                  <span className="hub-perf-badge hub-perf-badge-updated" data-perf-updated-badge="true">
                    {p.cardUpdated}
                  </span>
                )}
                {card.newlyAdded && (
                  <span className="hub-perf-badge hub-perf-badge-new" data-perf-new-badge="true">
                    {p.newlyAdded}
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

      {!loading && !failed && cards.length === 0 && (
        <p className="hub-muted px-1 py-1 text-[11px]">{p.noResult}</p>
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
