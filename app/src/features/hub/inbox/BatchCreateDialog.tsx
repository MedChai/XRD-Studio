import { useState } from "react";
import { Button } from "../../../components/controls";
import { HUB_COPY, hubText as t } from "../copy";
import { useHubStore } from "../store";
import { CreateAndLinkDialog, defaultScheme, HubDialog, rememberSample } from "./CreateAndLinkDialog";
import { failedRows, selectionChanged, validateRows, type DraftRow, type Pack } from "./model";

export function BatchCreateDialog({ packs, close, visibleSelection }: { packs: Pack[]; close: () => void; visibleSelection: string[] }) {
  const [mode, setMode] = useState<"choose" | "merge" | "batch">("choose");
  const schemes = useHubStore(s => s.schemes);
  const samples = useHubStore(s => s.samples);
  const busy = useHubStore(s => s.submitting);
  const [retry, setRetry] = useState(false);
  const [newScheme, setNewScheme] = useState("");
  const [rows, setRows] = useState<DraftRow[]>(() => packs.map(pack => ({ pack, checked: true, name: pack.title, schemeId: defaultScheme() })));
  const errors = validateRows(rows, samples, newScheme);
  const checked = rows.filter(r => r.checked);
  const changed = !busy && selectionChanged(checked.map(r => r.pack), visibleSelection);
  const valid = !changed && checked.length > 0 && !errors.some(Boolean);
  function edit(index: number, values: Partial<DraftRow>) {
    setRows(prev => prev.map((r,i) => i === index ? { ...r, error: undefined, ...values } : r));
  }
  async function submit() {
    if (!valid || busy) return;
    const s = useHubStore.getState();
    const result = await s.batchCreateAndLinkGroups(checked.map(r => ({ clientKey: r.pack.key, pool: s.inboxPool,
      schemeId: r.schemeId, newSchemeName: newScheme.trim(), sampleName: r.name.trim(), itemKeys: r.pack.keys })));
    if (!result) return;
    for (const r of result.results) if (r.ok && r.sample) rememberSample(r.sample);
    const failed = failedRows(rows, result);
    if (!failed.length) return close();
    const created = useHubStore.getState().schemes.find(sc => sc.name === newScheme.trim());
    setRows(failed.map(r => ({ ...r, schemeId: r.schemeId ?? created?.id ?? null })));
    setRetry(true);
  }
  if (mode === "merge") return <CreateAndLinkDialog packs={packs} close={close} visibleSelection={visibleSelection}/>;
  if (mode === "choose") return <HubDialog title={t.multi} close={close} busy={busy}>
    <div className="hub-form">
      <p>{t.totals(packs.length, packs.flatMap(p => p.keys).length)}</p>
      <Button onClick={() => setMode("merge")}>{t.merge}</Button>
      <Button onClick={() => setMode("batch")}>{t.batch}</Button>
      <Button kind="ghost" onClick={close}>{HUB_COPY.sample.cancel}</Button>
    </div>
  </HubDialog>;
  return <HubDialog wide title={t.preview} close={close} busy={busy}>
    <fieldset className="hub-form" disabled={busy}>
      {!schemes.length && <label>{t.firstScheme}
        <input className="hub-input" value={newScheme} onChange={e => setNewScheme(e.target.value)} />
      </label>}
      <div className="max-h-[52vh] overflow-y-auto">
        {rows.map((r,i) => <div key={r.pack.key} className="border-b border-[var(--divider)] py-2">
          <div className="hub-line">
            <input type="checkbox" aria-label={r.pack.label} checked={r.checked} onChange={e => edit(i, { checked: e.target.checked })} />
            <span className="w-32 truncate" title={r.pack.label}>{r.pack.label}</span>
            <input className="hub-input flex-1" aria-label={HUB_COPY.sample.nameLabel} value={r.name} onChange={e => edit(i, { name: e.target.value })} />
            {schemes.length > 0 && <select aria-label={HUB_COPY.scheme.section} className="hub-input w-36" value={r.schemeId ?? ""} onChange={e => edit(i, { schemeId: Number(e.target.value) })}>
              {schemes.map(sc => <option key={sc.id} value={sc.id}>{sc.name}</option>)}
            </select>}
            <span>{t.taking(r.pack.keys.length)} · {t.valid} {r.pack.counts.valid}</span>
          </div>
          <div className="hub-line hub-warn pl-5">
            {r.pack.conflict && <span title={r.pack.conflict}>{t.conflict}</span>}
            {!r.pack.counts.valid && <span>{t.onlyIssues}</span>}
            {errors[i] || r.error}
          </div>
        </div>)}
      </div>
      {changed && <p role="alert" className="hub-warn">{t.selectionChanged}</p>}
      <div className="hub-line justify-end">
        {!retry && <Button onClick={() => setMode("choose")}>{t.backStep}</Button>}
        <Button onClick={close}>{HUB_COPY.sample.cancel}</Button>
        <Button kind="primary" disabled={!valid || busy} onClick={() => void submit()}>{retry ? t.retryFailed : t.confirm} ({checked.length})</Button>
      </div>
    </fieldset>
  </HubDialog>;
}
