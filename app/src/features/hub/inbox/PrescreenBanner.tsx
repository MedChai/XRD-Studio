import { useState } from "react";
import * as Popover from "@radix-ui/react-popover";
import { TriangleAlert } from "lucide-react";
import { HUB_COPY, hubText as t } from "../copy";
import { useHubStore } from "../store";
import { explicitKeys, fullPath, type Bucket, type InboxCategory, type Item, type pendingLedger } from "./model";

type Issue = Exclude<Bucket, "valid">;
const labels = { all: t.pendingAll, valid: t.validMain, dead: t.dead, no_discharge: t.no_discharge, old: t.oldVersion, conflict: t.conflict };

function CheckFiles({ reason, files, activate, visible, busy }: {
  reason: Issue; files: Item[]; activate: () => void; visible: string[]; busy: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const ignore = useHubStore(s => s.ignoreExplicitItemKeys);
  const all = () => new Set(files.map(i => i.itemKey));
  // Opening review also shows this category in the grid. Recheck against both
  // the current ledger and the visible keys after refresh, even while open.
  const keys = open ? explicitKeys(files.map(i => i.itemKey).filter(k => checked.has(k)), visible) : [];
  return <Popover.Root open={open} onOpenChange={v => {
    if (v) { activate(); setChecked(all()); }
    setOpen(v);
  }}>
    <Popover.Trigger className="hub-review" disabled={busy || !files.length} aria-label={`${labels[reason]} · ${t.review}`}>{t.review}</Popover.Trigger>
    <Popover.Portal><Popover.Content side="right" align="center" sideOffset={10} collisionPadding={12} className="hub-popup hub-review-list w-[410px]">
      <strong>{labels[reason]} · {t.count(files.length)}</strong>
      <p className="hub-muted mt-1">{HUB_COPY.inbox.prescreen.subtitle}</p>
      <div className="my-2 max-h-[42vh] overflow-auto">
        {files.map(i => <label key={i.itemKey} className="hub-line py-1" title={fullPath(i)}>
          <input type="checkbox" checked={checked.has(i.itemKey)} onChange={e => {
            const next = new Set(checked);
            if (e.target.checked) next.add(i.itemKey); else next.delete(i.itemKey);
            setChecked(next);
          }}/><span className="truncate" dir="rtl"><bdi>{fullPath(i)}</bdi></span>
        </label>)}
      </div>
      <div className="hub-line">
        <button className="hub-action" onClick={() => setChecked(all())}>{t.selectAll}</button>
        <button className="hub-action" onClick={() => setChecked(new Set())}>{t.clear}</button>
        <button className="hub-chip ml-auto" disabled={!keys.length || busy} onClick={async () => {
          if (await ignore(keys, labels[reason])) setOpen(false);
        }}>{HUB_COPY.inbox.prescreen.ignoreNow(keys.length)}</button>
      </div>
    </Popover.Content></Popover.Portal>
  </Popover.Root>;
}

export function PrescreenBanner({ ledger, category, onCategory, visible, busy }: {
  ledger: ReturnType<typeof pendingLedger>; category: InboxCategory; onCategory: (v: InboxCategory) => void;
  visible: string[]; busy: boolean;
}) {
  return <div className="hub-ledger tabular">
    {(["all", "valid", "no_discharge", "dead", "old", "conflict"] as const).map(key => {
      const count = key === "all" ? ledger.total : key === "conflict" ? ledger.conflict : ledger.files[key].length;
      const review = key === "no_discharge" || key === "dead" || key === "old";
      return <div key={key} data-category={key} className="hub-line">
        <button className="hub-line" aria-pressed={category === key} onClick={() => onCategory(key)}
          title={key === "conflict" ? t.conflictNote : undefined}>
          {key === "conflict" ? <TriangleAlert size={13}/> : key !== "all" && <i className="hub-dot"/>}
          {labels[key]}<b className="ml-auto">{count}</b>
        </button>
        {review && <CheckFiles reason={key} activate={() => onCategory(key)} files={ledger.files[key]} visible={visible} busy={busy}/>}
      </div>;
    })}
  </div>;
}
