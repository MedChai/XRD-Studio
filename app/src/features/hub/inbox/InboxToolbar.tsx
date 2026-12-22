import * as Popover from "@radix-ui/react-popover";
import { ChevronDown, Folder, ListChecks, RefreshCw, Search, X } from "lucide-react";
import { useRef, type ReactNode } from "react";
import { CapsuleButton, CapsuleDivider, CapsuleIsland, CapsuleSegment } from "../../../components/CapsuleIsland";
import { FloatingCapsuleDock } from "../../../components/FloatingCapsuleDock";
import { formatScopeDetailList, formatScopeLabel, hasExplicitMultiScope } from "../../echem/overview/scopeTree";
import type { HubInboxState } from "../../../types/hub";
import { HUB_COPY, hubText as t } from "../copy";
import { useHubStore } from "../store";
import { OverviewFloatPopover, type OverviewProps } from "./OverviewFloatPopover";

function Choice<T extends string>({ label, value, labels, change }: {
  label: string; value: T; labels: Record<T, string>; change: (value: T) => void;
}) {
  return <Popover.Root>
    <Popover.Trigger asChild><CapsuleButton title={label}>{labels[value]}<ChevronDown size={12}/></CapsuleButton></Popover.Trigger>
    <Popover.Portal><Popover.Content sideOffset={8} collisionPadding={10} className="capsule-popover hub-choices">
      {(Object.keys(labels) as T[]).map(key => <Popover.Close key={key} asChild>
        <button className="hub-action" aria-pressed={key === value} onClick={() => { if (key !== value) change(key); }}>{labels[key]}</button>
      </Popover.Close>)}
    </Popover.Content></Popover.Portal>
  </Popover.Root>;
}

interface Props extends OverviewProps {
  navigation: ReactNode;
  query: string;
  changeQuery: (value: string) => void;
}
export function InboxToolbar({ navigation, query, changeQuery, ...overview }: Props) {
  const pool = useHubStore(s => s.inboxPool);
  const state = useHubStore(s => s.inboxState);
  const view = useHubStore(s => s.inboxViewMode);
  const counts = useHubStore(s => s.inbox?.counts);
  const loading = useHubStore(s => s.inboxLoading || s.loading);
  const inboxScopeKey = useHubStore(s => s.inboxScopeKey);
  const inboxScopeKeys = useHubStore(s => s.inboxScopeKeys);
  const inboxDirectKeys = useHubStore(s => s.inboxDirectKeys);
  const { setInboxViewMode, setInboxPool, setInboxState, selectAllVisible, invertVisibleSelection, clearSelection, clearInboxScope, loadInbox } = useHubStore.getState();
  const ec = pool === "ec";
  const hasScopedFilter = ec && (Boolean(inboxScopeKey) || hasExplicitMultiScope({ scopeKeys: inboxScopeKeys, directKeys: inboxDirectKeys }));
  const scopedLabel = hasScopedFilter
    ? formatScopeLabel({ scopeKey: inboxScopeKey, scopeName: "", scopeKeys: inboxScopeKeys, directKeys: inboxDirectKeys })
    : "";
  const scopedTitle = hasScopedFilter
    ? `当前限定范围：\n${formatScopeDetailList({ scopeKey: inboxScopeKey, scopeName: "", scopeKeys: inboxScopeKeys, directKeys: inboxDirectKeys }).join("\n")}`
    : "";
  const search = useRef<HTMLInputElement>(null);
  const placeholder = ec ? HUB_COPY.inbox.searchPlaceholder : t.xrdSearch;
  const actions = <>
    <CapsuleButton title={t.chooseAll} disabled={overview.busy} onClick={() => selectAllVisible(overview.visible)}>{t.selectAll}</CapsuleButton>
    <CapsuleButton disabled={overview.busy} onClick={() => invertVisibleSelection(overview.visible)}>{t.invert}</CapsuleButton>
    <CapsuleButton onClick={clearSelection}>{t.clear}</CapsuleButton>
  </>;
  return <FloatingCapsuleDock position="top" align="between" offsetPx={10} innerClassName="hub-toolbar">
    <div className="hub-pills">
      {navigation}
      <OverviewFloatPopover {...overview}/>
      <CapsuleIsland size="sm" className="hub-pill hub-pool tabular">
        <Choice label={t.pool} value={pool} labels={{ ec: t.ecPool, xrd: t.xrdPool }} change={setInboxPool}/>
        <CapsuleDivider/>
        <Choice<Exclude<HubInboxState, "excluded">> label={t.status} value={state === "excluded" ? "pending" : state} labels={{
          pending: `${HUB_COPY.inbox.states.pending} ${(ec ? counts?.ecPending : counts?.xrdPending) ?? 0}`,
          ignored: `${t.ignored} ${(ec ? counts?.ecIgnored : counts?.xrdIgnored) ?? 0}`,
          linked: `${HUB_COPY.inbox.states.linked} ${(ec ? counts?.ecLinked : counts?.xrdLinked) ?? 0}`,
        }} change={setInboxState}/>
      </CapsuleIsland>
      {hasScopedFilter && (
        <CapsuleIsland size="sm" className="hub-pill gap-1 pl-2.5 pr-1 text-[11px]" data-hub-scope-chip="true" title={scopedTitle}>
          <Folder size={12} className="shrink-0 text-[var(--accent)]" />
          <span className="max-w-[180px] truncate">限定范围：{scopedLabel}</span>
          <CapsuleButton circle className="h-5 w-5" title="清除目录范围限定，查看整个总文件夹" aria-label="清除限定范围" onClick={() => clearInboxScope()}>
            <X size={11} />
          </CapsuleButton>
        </CapsuleIsland>
      )}
    </div>
    <div className="hub-pills hub-tools">
      {ec && <CapsuleIsland size="sm" className="hub-pill hub-view"><CapsuleSegment>
        <CapsuleButton active={view === "cluster"} onClick={() => setInboxViewMode("cluster")}>{t.group}</CapsuleButton>
        <CapsuleButton active={view === "file"} onClick={() => setInboxViewMode("file")}>{t.file}</CapsuleButton>
      </CapsuleSegment></CapsuleIsland>}
      <CapsuleIsland size="sm" className="hub-pill hub-search" data-searching={!!query} onClick={() => search.current?.focus()}>
        <Search size={15} className="shrink-0"/>
        <input ref={search} type="search" value={query} placeholder={placeholder} aria-label={placeholder}
          onChange={e => changeQuery(e.target.value)} onKeyDown={e => {
            if (e.key !== "Escape" || e.nativeEvent.isComposing) return;
            e.preventDefault(); e.stopPropagation();
            if (query) changeQuery(""); else e.currentTarget.blur();
          }}/>
        {query && <button aria-label={t.clearSearch} onClick={() => changeQuery("")}><X size={13}/></button>}
      </CapsuleIsland>
      <CapsuleIsland size="sm" className="hub-pill hub-selection">
        <div className="hub-selection-inline">{actions}<CapsuleDivider/></div>
        <Popover.Root>
          <Popover.Trigger asChild><CapsuleButton circle className="hub-selection-menu" title={t.selection}><ListChecks size={16}/></CapsuleButton></Popover.Trigger>
          <Popover.Portal><Popover.Content align="end" sideOffset={8} className="capsule-popover hub-choices">
            {actions}
            {ec && <div className="hub-compact-view"><button className="hub-action" aria-pressed={view === "cluster"} onClick={() => setInboxViewMode("cluster")}>{t.group}</button>
              <button className="hub-action" aria-pressed={view === "file"} onClick={() => setInboxViewMode("file")}>{t.file}</button></div>}
          </Popover.Content></Popover.Portal>
        </Popover.Root>
        <CapsuleButton circle title={t.refresh} disabled={loading} onClick={() => void loadInbox()}>
          <RefreshCw size={14} className={loading ? "animate-spin" : ""}/>
        </CapsuleButton>
      </CapsuleIsland>
    </div>
  </FloatingCapsuleDock>;
}
