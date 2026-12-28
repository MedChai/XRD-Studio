import * as Popover from "@radix-ui/react-popover";
import { useState } from "react";
import { CapsuleButton } from "../../components/CapsuleIsland";
import { t } from "../../i18n";
import { useUiStore } from "../../stores";
import type { HubLinkConflict } from "../../types/hub";
import { assignmentBatch, type AssignFile } from "./reassignment";
import { useHubStore } from "./store";

const text = t.hubActions;
export function ReassignFiles({ files, rootId, onDone, label = text.reassign, tone }: {
  files: readonly AssignFile[]; rootId: number | null; onDone?: () => void; label?: string; tone?: "dark";
}) {
  const samples = useHubStore(s => s.samples);
  const schemes = useHubStore(s => s.schemes);
  const busy = useHubStore(s => s.submitting);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [review, setReview] = useState<{ sampleId: number; conflicts: HubLinkConflict[]; signature: string }>();
  const signature = JSON.stringify([rootId, files.map(f => [f.fileId, f.digest])]);
  const name = (id: number) => {
    const sample = samples.find(s => s.id === id);
    return `${schemes.find(s => s.id === sample?.schemeId)?.name ?? "—"} / ${sample?.name ?? id}`;
  };
  const current = review?.signature === signature ? review : undefined;
  async function assign(sampleId: number, decision: "check" | "skip" | "confirm") {
    if (!rootId || busy || (decision !== "check" && !current)) return;
    const request = assignmentBatch(files, rootId, sampleId, current?.conflicts ?? [], decision);
    const result = request.fileIds.length ? await useHubStore.getState().linkEcByFileIds(request, files.length - request.fileIds.length) : undefined;
    if (result === null) return;
    if (result?.conflicts.length) {
      setReview({ sampleId, signature, conflicts: result.conflicts });
      return;
    }
    if (!result || !result.linked && !result.reassigned) useUiStore.getState().showToast("success", text.skipped(files.length));
    setOpen(false);
    onDone?.();
  }
  return <Popover.Root open={open} onOpenChange={v => { setOpen(v); setReview(undefined); setQuery(""); }}>
    {tone === "dark" ? (
      <Popover.Trigger asChild>
        <CapsuleButton tone="dark" disabled={busy || !rootId || !files.length}>{label}</CapsuleButton>
      </Popover.Trigger>
    ) : (
      <Popover.Trigger className="hub-action" disabled={busy || !rootId || !files.length}>{label}</Popover.Trigger>
    )}
    <Popover.Portal><Popover.Content sideOffset={6} collisionPadding={10} className="hub-popup flex w-80 flex-col gap-2" data-reassign="true">
      {current ? <>
        <strong>{text.reassign} · {name(current.sampleId)}</strong><span>{text.conflicts}</span>
        <ul className="max-h-48 overflow-y-auto">{current.conflicts.map(c => <li className="break-all py-1" key={c.digest}>
          {c.fileName}<div className="hub-muted">{name(c.currentSampleId)}</div>
        </li>)}</ul>
        <div className="hub-line justify-end">
          <Popover.Close className="hub-action">{t.hubCopy.sample.cancel}</Popover.Close>
          <button className="hub-action" disabled={busy} onClick={() => void assign(current.sampleId, "skip")}>{text.skip}</button>
          <button className="hub-action text-[var(--accent)]" disabled={busy} onClick={() => void assign(current.sampleId, "confirm")}>{text.confirm}</button>
        </div>
      </> : <>
        <input className="hub-input" placeholder={t.slimOverview.newData.searchSamplePlaceholder} value={query} onChange={e => setQuery(e.target.value)}/>
        <div className="flex max-h-52 flex-col overflow-y-auto">{samples.filter(s => name(s.id).toLowerCase().includes(query.trim().toLowerCase())).map(s =>
          <button key={s.id} className="hub-action justify-start" disabled={busy} onClick={() => void assign(s.id, "check")}>{name(s.id)}</button>)}</div>
      </>}
    </Popover.Content></Popover.Portal>
  </Popover.Root>;
}
