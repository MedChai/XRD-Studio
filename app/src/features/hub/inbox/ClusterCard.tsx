import { useRef, type DragEvent } from "react";
import { HUB_COPY, hubText as t } from "../copy";
import { HUB_DRAG_MIME, serializeHubDrag } from "../store";
import { dragKeys, fullPath, type Pack } from "./model";

export interface CardProps {
  pack: Pack;
  selected: Set<string>;
  index: number;
  onToggle: (p: Pack, shift: boolean) => void;
  onDetails: (p: Pack) => void;
}

export function ClusterCard({ pack: p, selected, index, onToggle, onDetails }: CardProps) {
  const n = p.keys.filter(k => selected.has(k)).length;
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
    const itemKeys = dragKeys(p, [...selected]);
    e.dataTransfer.setData(HUB_DRAG_MIME, serializeHubDrag({ pool: xrd ? "xrd" : "ec", itemKeys }));
    e.dataTransfer.effectAllowed = "linkMove";
    const ghost = document.createElement("div");
    ghost.className = "hub-ghost";
    ghost.textContent = t.count(itemKeys.length);
    document.body.append(ghost);
    e.dataTransfer.setDragImage(ghost, 12, 12);
    requestAnimationFrame(() => ghost.remove());
  }

  return <div className="hub-card" ref={control} data-card={index} role="checkbox" tabIndex={0}
    title={title} aria-label={p.label} aria-description={paths} aria-checked={mixed ? "mixed" : n > 0} draggable={pending} onDragStart={drag}
    onClick={e => { control.current?.focus(); onToggle(p, e.shiftKey); }}>
    <div className="hub-line">
      <input type="checkbox" aria-hidden tabIndex={-1} readOnly checked={n > 0 && !mixed} ref={el => { if (el) el.indeterminate = mixed; }} />
      <strong className="flex min-w-0 flex-1 text-[13px]"><span className="truncate">{label.join("")}</span>
        {suffix && <span className="shrink-0">{suffix}</span>}
      </strong>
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
  </div>;
}
