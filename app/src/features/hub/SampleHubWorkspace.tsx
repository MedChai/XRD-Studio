import { useEffect } from "react";
import { ArrowLeft, X } from "lucide-react";
import { CapsuleButton, CapsuleIsland, CapsuleSegment } from "../../components/CapsuleIsland";
import { FloatingCapsuleDock } from "../../components/FloatingCapsuleDock";
import { useSelectionStore } from "../../stores";
import { returnFromWorkspace } from "../echem/open";
import { HUB_COPY, hubText as t } from "./copy";
import { ArchiveUndoProvider } from "./inbox/archiveUndo";
import { InboxWorkspace } from "./inbox/InboxWorkspace";
import { SlimOverviewPage } from "./performance/SlimOverviewPage";
import { SampleDetailPane } from "./SampleDetailPane";
import { SchemeSidebar } from "./SchemeSidebar";
import { useHubStore } from "./store";
import "./inbox/hub.css";

function HubNavigation() {
  const tab = useHubStore(s => s.viewTab);
  const pending = useHubStore(s => s.unlinkedCount);
  const origin = useSelectionStore(s => s.workspaceReturnContext);
  const setViewTab = useHubStore(s => s.setViewTab);
  const validEc = pending.validPendingEcCount ?? pending.totalPendingEcCount ?? 0;
  const totalEc = pending.totalPendingEcCount ?? validEc;
  const pendingXrd = pending.pendingXrdCount ?? 0;
  const badgeCount = validEc + pendingXrd;
  const inboxTitle = totalEc > validEc
    ? `待归类有效主版 ${validEc} 份 · XRD ${pendingXrd} 条（含异常/旧版共 ${totalEc} 份电化学文件）`
    : `待归类：电化学 ${validEc} 份 · XRD ${pendingXrd} 条`;
  return <CapsuleIsland size="sm" className="hub-pill hub-nav">
    {origin && origin.fromWorkspace !== "hub" && <CapsuleButton title={`${t.back(origin.label)} (Alt+←)`}
      aria-label={t.back(origin.label)} onClick={returnFromWorkspace}>
      <ArrowLeft size={14}/><span className="hub-wide">{t.returnLabel}</span>
    </CapsuleButton>}
    <CapsuleSegment>
      {(["archive", "overview", "inbox"] as const).map(value => <CapsuleButton key={value} active={tab === value}
        title={value === "inbox" ? inboxTitle : undefined}
        onClick={() => { if (tab !== value) setViewTab(value); }}>
        {HUB_COPY.tabs[value]}{value === "inbox" && tab !== "inbox" && badgeCount > 0 && <span className="hub-count tabular">{badgeCount}</span>}
      </CapsuleButton>)}
    </CapsuleSegment>
  </CapsuleIsland>;
}

export function SampleHubWorkspace() {
  const loaded = useHubStore(s => s.loaded);
  const tab = useHubStore(s => s.viewTab);
  const banner = useHubStore(s => s.undoBanner);
  const busy = useHubStore(s => s.submitting);
  const { loadHub, undoEntry, dismissUndo } = useHubStore.getState();
  useEffect(() => { if (!loaded) void loadHub(); }, [loaded, loadHub]);
  return <div className="hub-shell relative flex min-h-0 flex-1 flex-col bg-[var(--bg-app)]">
    <ArchiveUndoProvider>
      {tab === "archive" ? <div className="hub-archive flex min-h-0 flex-1">
        <FloatingCapsuleDock position="top" align="left" offsetPx={10}><HubNavigation/></FloatingCapsuleDock>
        <SchemeSidebar/><SampleDetailPane/>
      </div> : tab === "overview" ? <SlimOverviewPage navigation={<HubNavigation/>}/> : <InboxWorkspace navigation={<HubNavigation/>}/>}
    </ArchiveUndoProvider>
    {tab === "archive" && banner && <div className="hub-popup hub-line absolute bottom-16 left-1/2 max-w-md -translate-x-1/2" role="status">
      <span className="truncate" title={banner.message}>{banner.message}</span>
      <button className="hub-action text-[var(--accent)]" disabled={busy} onClick={() => void undoEntry(banner.id)}>{HUB_COPY.inbox.undo}</button>
      <button className="hub-action" title={t.close} onClick={dismissUndo}><X size={12}/></button>
    </div>}
  </div>;
}
