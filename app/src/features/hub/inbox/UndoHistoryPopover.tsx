import * as Popover from "@radix-ui/react-popover";
import { RotateCcw } from "lucide-react";
import { useState } from "react";
import { HUB_COPY, hubText as t } from "../copy";
import { useHubStore } from "../store";

export function UndoHistoryPopover({ compact = false }: { compact?: boolean }) {
  const stack = useHubStore(s => s.undoStack);
  const busy = useHubStore(s => s.submitting || s.inboxLoading);
  const [open, setOpen] = useState(false);
  const { undoEntry, undoLatest } = useHubStore.getState();
  return <div className="hub-line shrink-0">
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger className="hub-action" title={t.history}><RotateCcw size={14}/>{!compact && t.history}</Popover.Trigger>
      <Popover.Portal><Popover.Content side="top" align="end" sideOffset={8} className="capsule-popover hub-history w-[390px]">
        {!!stack.length && <button className="hub-action" disabled={busy} onClick={() => void undoLatest()}>{t.undoLatest}</button>}
        {!stack.length && <p className="hub-muted">{t.noHistory}</p>}
        {[...stack].reverse().map(entry => <div key={entry.id} className="border-b border-[var(--divider)] py-2 last:border-0">
          <div className="hub-line">
            <time className="hub-muted">{new Date(entry.timestamp).toLocaleTimeString()}</time>
            <span className="flex-1 break-all">{entry.message}</span>
            <button className="hub-chip" disabled={busy} onClick={() => void undoEntry(entry.id)}>{entry.failed?.length ? t.retry : HUB_COPY.inbox.undo}</button>
          </div>
          {entry.failed?.map(f => <p className="text-[var(--danger)]" key={f.index}>{t.failedUndo} #{f.index + 1} · {f.reason}</p>)}
        </div>)}
      </Popover.Content></Popover.Portal>
    </Popover.Root>
  </div>;
}
