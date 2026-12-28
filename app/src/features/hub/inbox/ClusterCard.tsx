import { memo, useRef, type DragEvent } from "react";
import { LocalLocations } from "../LocalLocations";
import { HUB_COPY, hubText as t } from "../copy";
import { HUB_DRAG_MIME, serializeHubDrag, useHubStore } from "../store";
import { dragKeys, fullPath, type Pack } from "./model";

export interface CardProps {
  pack: Pack;
  rootId?: number | null;
  selected?: Set<string>;
  selectedCount?: number;
  isPending?: boolean;
  index: number;
  onToggle: (p: Pack, shift: boolean) => void;
  onDetails: (p: Pack) => void;
}

export const ClusterCard = memo(function ClusterCard({
  pack: p, rootId,
  selected,
  selectedCount,
  isPending = false,
  index,
  onToggle,
  onDetails,
}: CardProps) {
  const n = selectedCount ?? (selected ? p.keys.filter(k => selected.has(k)).length : 0);
  const mixed = n > 0 && n < p.keys.length;
  const xrd = "datasetId" in p.items[0];
  const pending = p.items[0].state === "pending";
  const control = useRef<HTMLDivElement>(null);
  const paths = p.items.map(fullPath).join("\n");
  const title = `${p.label}\n${paths}`;
  const label = [...p.label];
  const suffix = label.length > 16 ? label.splice(-10).join("") : "";
  const issues = p.counts.dead + p.counts.no_discharge;
  const warnings = [p.conflict && t.conflict, issues && `${t.issue} ${issues}`, p.counts.old && `${t.old} ${p.counts.old}`].filter(Boolean);

  function drag(e: DragEvent) {
    const selectedList = selected ? [...selected] : useHubStore.getState().selectedItemKeys;
    const itemKeys = dragKeys(p, selectedList);
    e.dataTransfer.setData(HUB_DRAG_MIME, serializeHubDrag({ pool: xrd ? "xrd" : "ec", itemKeys }));
    e.dataTransfer.effectAllowed = "linkMove";
    const ghost = document.createElement("div");
    ghost.className = "hub-ghost";
    ghost.textContent = t.count(itemKeys.length);
    document.body.append(ghost);
    e.dataTransfer.setDragImage(ghost, 12, 12);
    requestAnimationFrame(() => ghost.remove());
  }

  return <div className="hub-card-wrap"><div className="hub-card" ref={control} data-card={index} data-pending={isPending || undefined} role="checkbox" tabIndex={0}
    title={title} aria-label={p.label} aria-description={paths} aria-checked={mixed ? "mixed" : n > 0} aria-busy={isPending || undefined} draggable={pending && !isPending} onDragStart={drag}
    onClick={e => { control.current?.focus(); onToggle(p, e.shiftKey); }}>
    <div className="hub-line">
      <input className="hub-checkbox" type="checkbox" aria-hidden tabIndex={-1} readOnly checked={n > 0 && !mixed} ref={el => { if (el) el.indeterminate = mixed; }} />
      {!xrd && <span className="w-5 shrink-0" aria-hidden />}
      <strong className="flex min-w-0 flex-1 text-[13px]"><span className="truncate">{label.join("")}</span>
        {suffix && <span className="shrink-0">{suffix}</span>}
      </strong>
      {!xrd && p.newCount > 0 && (
        <span className="hub-card-new-badge shrink-0" data-pack-new-badge="true" title={`本包有 ${p.newCount} 份新加入的文件`}>
          {HUB_COPY.inbox.newBadge(p.newCount)}
        </span>
      )}
      <span className="hub-card-tip" aria-hidden>{title}</span>
      <span className="hub-muted tabular shrink-0">{mixed ? t.selected(n, p.keys.length) : t.count(p.keys.length)}</span>
    </div>
    <div className="hub-line" title={p.tags.join(" · ")}>
      {p.tags.slice(0, 2).map((tag,i) => <span key={i} className="hub-tag">{tag}</span>)}
      {p.tags.length > 2 && <span className="hub-muted">+{p.tags.length - 2}</span>}
    </div>
    <div className="hub-line hub-muted text-[11.5px]">
      {"datasetId" in p.items[0] ? (p.items[0].pointCount == null ? "XRD" : HUB_COPY.xrd.points(p.items[0].pointCount)) : `${t.valid} ${p.counts.valid}`}
      <span className="hub-warn truncate" title={p.conflict || warnings.join(" · ")}>{warnings.slice(0, 2).join(" · ")}</span>
      <button className="hub-action ml-auto" onClick={e => { e.stopPropagation(); control.current?.focus(); onDetails(p); }}>{t.details}</button>
    </div>
  </div>
    {rootId && p.items[0] && "fileId" in p.items[0] && !isPending && <LocalLocations compact action="folder" fallback={p.items[0].path}
      target={{ rootId, fileId: p.items[0].fileId, expectedDigest: p.items[0].digest }}/>}
  </div>;
});
