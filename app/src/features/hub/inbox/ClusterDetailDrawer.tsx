import { LocalLocations, LocationMenu } from "../LocalLocations";
import { Copy, X } from "lucide-react";
import { useUiStore } from "../../../stores";
import { jumpToEcFile } from "../../echem/open";
import { t as i18n } from "../../../i18n";
import type { HubInboxEcItem, InboxReturn } from "../../../types/hub";
import { HUB_COPY, hubText as t } from "../copy";
import { useHubStore } from "../store";
import { useArchiveUndo } from "./archiveUndo";
import { bucket, folder, fullPath, program, type Pack } from "./model";
import { XrdInboxList } from "./XrdInboxList";

export function CopyPath({ path }: { path: string }) {
  async function copy() {
    try {
      await navigator.clipboard.writeText(path);
      useUiStore.getState().showToast("success", t.copied);
    } catch { useUiStore.getState().showToast("error", t.copyFailed); }
  }
  return <button title={`${t.copy}\n${path}`} className="hub-action" onClick={() => void copy()}><Copy size={13} /></button>;
}

const capacity = (v?: number | null) => v == null ? "—" : `${v.toFixed(1)} mAh/g`;
function EcDetails({ item, origin }: { item: HubInboxEcItem; origin: () => InboxReturn }) {
  const inbox = useHubStore(s => s.inbox);
  const links = useHubStore(s => s.ecLinks);
  const samples = useHubStore(s => s.samples);
  const { unlink } = useArchiveUndo();
  const link = links.find(l => l.digest === item.digest || l.currentDigest === item.digest);
  const keeper = item.snapshotKeeperDigest && inbox?.ecItems.find(i => i.digest === item.snapshotKeeperDigest);
  const s = item.summary;
  return <>
    <div className="hub-line hub-muted flex-wrap">
      <button className="hub-action" onClick={() => void jumpToEcFile({ path: item.path, kind: item.kind, inbox: origin() })}>{i18n.archivePerformance.curveShort}</button>
      {s?.channel && <span>{t.channel(s.channel)}</span>}
      <span>{program(item)} {s?.plannedRateLabel}</span><span>{s?.voltageWindow || s?.measuredVoltageWindow}</span>
    </div>
    {item.kind === "cex" && <div className="hub-drawer-metrics grid grid-cols-[2fr_2fr_1fr] tabular">
      <span>{t.firstDis}<br/>{capacity(s?.firstSqDischarge)}</span>
      <span>{t.lastDis}<br/>{capacity(s?.endSqDischarge)}</span>
      <span>{t.cycles}<br/>{s?.totalCycles ?? "—"}</span>
    </div>}
    {item.snapshotRole === "keeper" && (
      <div className="hub-positive">
        {item.snapshotReasons.length ? item.snapshotReasons.join(" · ") : HUB_COPY.ec.snapshotKeeper}
      </div>
    )}
    {(Boolean(s?.healthFlag && s.healthFlag !== "ok") || Boolean(s?.healthReasons?.length) || item.snapshotRole === "duplicate" || (item.snapshotRole !== "keeper" && item.snapshotReasons.length > 0)) && (
      <div className="hub-warn break-all">
        {s?.healthFlag && s.healthFlag !== "ok" && HUB_COPY.ec.health[s.healthFlag]} {s?.healthReasons?.join(" · ")}
        {item.snapshotRole === "duplicate" && <p>{HUB_COPY.ec.snapshotDup} {keeper && `${t.keeper} · ${keeper.fileName}`}</p>}
        {item.snapshotRole !== "keeper" && item.snapshotReasons.join(" · ")}
      </div>
    )}
    {item.dupFileCount > 1 && <details><summary>{HUB_COPY.ec.dupCopies(item.dupFileCount)}</summary>
      {item.dupPaths.map(path => <div key={path} className="hub-line"><span className="select-text break-all">{path}</span><CopyPath path={path}/></div>)}
    </details>}
    {item.state === "linked" && link && <div className="hub-line">
      {HUB_COPY.inbox.cluster.linkedTo(samples.find(x => x.id === link.sampleId)?.name ?? `#${link.sampleId}`)}
      <button className="hub-action" onClick={() => void unlink(link)}>{HUB_COPY.ec.unlink}</button>
    </div>}
  </>;
}

export function ClusterDetailDrawer({ pack, selected, close, origin }: { origin: (key: string) => InboxReturn; pack: Pack; selected: Set<string>; close: () => void }) {
  const rootId = useHubStore(s => s.inbox?.rootId ?? s.rootId);
  const toggle = useHubStore(s => s.toggleSelectItemKeys);
  const ignore = useHubStore(s => s.ignoreExplicitItemKeys);
  const restore = useHubStore(s => s.restoreByKeys);
  const pendingKeys = useHubStore(s => s.pendingKeys);
  const busy = useHubStore(s => s.inboxLoading && !s.inbox);
  const remaining = pack.items.filter(i => bucket(i) === "valid" && !selected.has(i.itemKey)).map(i => i.itemKey);
  return <aside className="hub-drawer" data-drawer-glass="true" aria-label={pack.title}>
    <div className="hub-drawer-header">
      <div className="hub-line"><strong className="flex-1 truncate text-sm" title={pack.title}>{pack.title}</strong>
        <button type="button" className="hub-drawer-close" title={t.close} aria-label={t.close} onClick={close}><X size={14} /></button>
      </div>
      {[...new Set(pack.items.map(folder))].map(path => <div className="hub-line hub-muted mt-1" key={path}>
        <span className="break-all text-[11.5px]">{path}</span>
        {pack.items.filter(i => folder(i) === path).slice(0, 1).map(i => "fileId" in i && rootId ? <LocalLocations key={i.itemKey}
          compact action="folder" target={{rootId, fileId: i.fileId, expectedDigest: i.digest}} fallback={i.path}/> : null)}
      </div>)}
      {pack.conflict && <p className="hub-warn mt-1">{pack.conflict}</p>}
      <div className="hub-line mt-2">{t.onlyHere}
        <button className="hub-chip" disabled={busy || !remaining.length} onClick={() => toggle(remaining)}>{t.remaining(remaining.length)}</button>
      </div>
    </div>
    <div className="hub-drawer-body">
      {pack.items.map(i => {
        const itemBusy = busy || pendingKeys.includes(i.itemKey);
        return <section key={i.itemKey} className="hub-drawer-item">
        <div className="hub-line">
          <label className="hub-line flex-1" title={fullPath(i)}>
            <input className="hub-checkbox" type="checkbox" checked={selected.has(i.itemKey)} onChange={() => toggle([i.itemKey])} />
            <span dir="rtl" className="truncate font-medium"><bdi>{"fileName" in i ? i.fileName : i.originalFilename}</bdi></span>
            {!("datasetId" in i) && i.state === "pending" && i.changeKind === "new" && (
              <span className="hub-inline-chip hub-inline-chip-new shrink-0" data-drawer-new-chip="true">
                {HUB_COPY.inbox.newlyAdded}
              </span>
            )}
          </label>
          {"datasetId" in i ? <LocationMenu target={{ datasetId: i.datasetId }}/> : <>
            {rootId && <LocalLocations compact action="reveal" target={{rootId, fileId: i.fileId, expectedDigest: i.digest}} fallback={i.path}/>}
            <CopyPath path={i.path}/>
          </>}
          {i.state === "pending" && <button className="hub-action" disabled={itemBusy} onClick={() => void ignore([i.itemKey])}>{HUB_COPY.inbox.cluster.ignore}</button>}
          {i.state === "ignored" && <button className="hub-action" disabled={itemBusy} onClick={() => void restore([i.itemKey])}>{HUB_COPY.inbox.cluster.restore}</button>}
        </div>
        {i.ignoreInfo && <span>{i.ignoreInfo.reason || HUB_COPY.inbox.cluster.ignoreReasons[i.ignoreInfo.reasonCode]}</span>}
        {"datasetId" in i ? <XrdInboxList item={i} origin={() => origin(i.itemKey)}/> : <EcDetails item={i} origin={() => origin(i.itemKey)}/>}
      </section>;
      })}
    </div>
  </aside>;
}
