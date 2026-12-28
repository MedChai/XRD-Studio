import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { hubEcLink, hubEcUnlink, hubEcUpdate, hubXrdLink, hubXrdUnlink, hubXrdUpdate } from "../../../services/hubApi";
import { useUiStore } from "../../../stores";
import type { HubEcLink, HubSchemeSampleRef, HubXrdLink } from "../../../types/hub";
import { HUB_COPY, hubText as t } from "../copy";
import { useHubStore } from "../store";

type Link = HubEcLink | HubXrdLink;
type Action = { text: string; restore: () => Promise<boolean> };
const Context = createContext<{
  unlink: (link: Link) => Promise<void>;
  removeRef: (ref: HubSchemeSampleRef, name: string) => Promise<void>;
} | null>(null);
export const useArchiveUndo = () => useContext(Context)!;

// Archive removals return only `removed`. Keep these separate from engine-issued inbox undo batches.
async function restoreLink(link: Link, rootId: number | null) {
  const s = useHubStore.getState();
  const { sampleId, isPrimary, note } = link;
  if ("datasetId" in link) {
    if (s.xrdLinks.some(l => l.sampleId === sampleId && (l.datasetId === link.datasetId || (isPrimary && l.isPrimary))) ||
        s.ignores.some(i => i.datasetId === link.datasetId)) return false;
    const res = await hubXrdLink({ sampleId, datasetIds: [link.datasetId], role: link.role, setPrimary: isPrimary, skipExisting: true });
    if (!res.ok || !res.data.links.length) return false;
    return !note || (await hubXrdUpdate({ id: res.data.links[0].id, note })).ok;
  }
  if (s.rootId !== rootId || s.ecLinks.some(l => l.digest === link.digest || l.currentDigest === link.digest) ||
      s.ignores.some(i => i.digest === link.digest)) return false;
  const res = await hubEcLink({ sampleId, rootId, items: [{ digest: link.digest, kind: link.kind, role: link.role,
    lastRootKey: link.lastRootKey, relativePath: link.lastRelPath, fileName: link.lastFileName, size: link.lastSize, mtimeNs: link.lastMtimeNs, summary: link.summary }] });
  return res.ok && ((!isPrimary && !note) || (await hubEcUpdate({ rootId, digest: link.digest, isPrimary, note })).ok);
}

export function ArchiveUndoProvider({ children }: { children: ReactNode }) {
  const [actions, setActions] = useState<Action[]>([]);
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const last = actions[actions.length - 1];
  useEffect(() => {
    if (!last || busy) return;
    const timer = window.setTimeout(() => setActions([]), 8000);
    return () => window.clearTimeout(timer);
  }, [last, busy]);
  async function run(fn: () => Promise<void>) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    try { await fn(); } finally { lock.current = false; setBusy(false); }
  }
  function push(text: string, restore: Action["restore"]) {
    setActions(a => [...a, { text, restore }].slice(-20));
  }
  const unlink = (l: Link) => run(async () => {
    const s = useHubStore.getState();
    const res = "datasetId" in l ? await hubXrdUnlink({ sampleId: l.sampleId, datasetId: l.datasetId }) : await hubEcUnlink({ digest: l.digest });
    if (!res.ok || !res.data.removed) return useUiStore.getState().showToast("error", res.ok ? t.changed : res.error);
    await s.syncAfterMutation();
    push(t.unlinked("datasetId" in l ? l.datasetName : l.lastFileName), () => restoreLink(l, s.rootId));
  });
  const removeRef = (ref: HubSchemeSampleRef, name: string) => run(async () => {
    const { schemeId, sampleId, refLabel } = ref;
    const s = useHubStore.getState();
    if (await s.setRef({ schemeId, sampleId, active: false })) push(t.unreferenced(name), async () => {
      if (useHubStore.getState().refs.some(r => r.schemeId === schemeId && r.sampleId === sampleId)) return false;
      return s.setRef({ schemeId, sampleId, active: true, refLabel });
    });
  });
  function undo() {
    void run(async () => {
      const ok = await last.restore();
      await useHubStore.getState().syncAfterMutation();
      setActions(a => a.filter(x => x !== last));
      useUiStore.getState().showToast(ok ? "success" : "error", ok ? t.restored : t.changed);
    });
  }
  return <Context.Provider value={{ unlink, removeRef }}>
    {children}
    {last && <div className="hub-line hub-popup absolute bottom-16 left-1/2 max-w-lg -translate-x-1/2" role="status">
      <span className="truncate">{last.text}</span>
      <button disabled={busy} className="hub-action text-[var(--accent)]" onClick={undo}>{HUB_COPY.inbox.undo}</button>
      <button disabled={busy} className="hub-action" onClick={() => setActions([])}>{t.close}</button>
    </div>}
  </Context.Provider>;
}
