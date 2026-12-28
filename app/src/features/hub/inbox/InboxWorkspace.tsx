import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent, type ReactNode } from "react";
import { t as i18n } from "../../../i18n/zh";
import { Button } from "../../../components/controls";
import { useSelectionStore, useUiStore } from "../../../stores";
import type { HubInboxState } from "../../../types/hub";
import { showEcWorkspace } from "../../echem/open";
import { HUB_COPY, hubText as t } from "../copy";
import { resolveInboxShortcut, useHubStore, type HubState } from "../store";
import { ClusterCard } from "./ClusterCard";
import { ClusterDetailDrawer } from "./ClusterDetailDrawer";
import { canSort, explicitKeys, filterPacks, inboxPacks, selectedPacks, singleFiles, type InboxCategory, type Pack, type TestType } from "./model";
import { InboxToolbar } from "./InboxToolbar";
import { SampleTray } from "./SampleTray";

const copy = HUB_COPY.inbox;
function removed(n: number) {
  if (n) useUiStore.getState().showToast("success", t.removed(n));
}
function blocked(e: KeyboardEvent) {
  return e.defaultPrevented || e.repeat || e.nativeEvent.isComposing || e.keyCode === 229 ||
    (e.target as HTMLElement).closest("input,textarea,select,[contenteditable=true],[role=dialog]") || document.querySelector('[role=dialog][data-state=open]');
}

export function InboxWorkspace({ navigation }: { navigation: ReactNode }) {
  // Fine-grained selectors: never subscribe to undoStack, dockFeedback, unreadSummary, or submitting.
  const inbox = useHubStore((s) => s.inbox);
  const pool = useHubStore((s) => s.inboxPool);
  const state = useHubStore((s) => s.inboxState);
  const inboxSearch = useHubStore((s) => s.inboxSearch);
  const inboxOnlyConflict = useHubStore((s) => s.inboxOnlyConflict);
  const inboxOnlyValid = useHubStore((s) => s.inboxOnlyValid);
  const inboxOnlyNew = useHubStore((s) => s.inboxOnlyNew);
  const inboxViewMode = useHubStore((s) => s.inboxViewMode);
  const rootId = useHubStore((s) => s.rootId);
  const inboxScopeKey = useHubStore((s) => s.inboxScopeKey);
  const inboxScopeKeys = useHubStore((s) => s.inboxScopeKeys);
  const inboxDirectKeys = useHubStore((s) => s.inboxDirectKeys);
  const selectedItemKeys = useHubStore((s) => s.selectedItemKeys);
  const inboxReturn = useHubStore(s => s.inboxReturn);
  const drawerClusterKey = useHubStore((s) => s.drawerClusterKey);
  const magnetSampleId = useHubStore((s) => s.magnetSampleId);
  const samples = useHubStore((s) => s.samples);
  const traySlots = useHubStore((s) => s.traySlots);
  const viewTab = useHubStore((s) => s.viewTab);
  const inboxLoading = useHubStore((s) => s.inboxLoading);
  const hubLoading = useHubStore((s) => s.loading);
  const error = useHubStore((s) => s.error);
  const inboxFailed = useHubStore((s) => !!s.inboxError);
  const pendingKeys = useHubStore((s) => s.pendingKeys);
  const activeWorkspace = useSelectionStore((sel) => sel.activeWorkspace);
  const inboxActive = activeWorkspace === "hub" && viewTab === "inbox";

  const [xrdQueries, setXrdQueries] = useState<Partial<Record<HubInboxState, string>>>({});
  const ec = pool === "ec";
  const query = ec ? inboxSearch : xrdQueries[state] ?? "";
  const pending = state === "pending";
  const [tests, setTests] = useState<Partial<Record<HubInboxState, TestType>>>({});
  const [issue, setIssue] = useState<InboxCategory>("all");
  const test = ec ? tests[state] ?? "all" : "all";
  const category = !ec || !pending ? "all" : inboxOnlyConflict ? "conflict" : inboxOnlyValid ? "valid" : issue;
  const canvas = useRef<HTMLDivElement>(null);
  const grid = useRef<HTMLDivElement>(null);
  const lastFocus = useRef<number | null>(null);

  const searched = useMemo(
    () =>
      inboxPacks(
        {
          inbox,
          inboxPool: pool,
          inboxState: state,
          inboxSearch,
          inboxOnlyConflict: false,
          inboxOnlyValid: false,
          inboxOnlyNew: false,
          rootId,
          inboxScopeKey,
          inboxScopeKeys,
          inboxDirectKeys,
        } as HubState,
        ec ? "" : query,
      ),
    [inbox, pool, state, inboxSearch, query, ec, rootId, inboxScopeKey, inboxScopeKeys, inboxDirectKeys],
  );
  const scopedAll = useMemo(() => filterPacks(searched, "all", test), [searched, test]);
  const onlyNewActive = ec && pending && inboxOnlyNew;
  const newCount = useMemo(() => {
    if (!ec || !pending) return 0;
    let total = 0;
    for (const pack of scopedAll) for (const item of pack.items) {
      if (!("datasetId" in item) && item.state === "pending" && item.changeKind === "new") total += 1;
    }
    return total;
  }, [scopedAll, ec, pending]);
  const scoped = useMemo(() => (onlyNewActive ? filterPacks(scopedAll, "all", "all", true) : scopedAll), [scopedAll, onlyNewActive]);
  const packs = useMemo(() => filterPacks(scoped, category), [scoped, category]);
  const cards = useMemo(() => ec && inboxViewMode === "file" ? singleFiles(packs) : packs, [packs, ec, inboxViewMode]);
  const visible = useMemo(() => cards.flatMap(c => c.keys), [cards]);
  const keys = useMemo(() => explicitKeys(selectedItemKeys, visible), [selectedItemKeys, visible]);
  const selected = useMemo(() => new Set(keys), [keys]);
  const pendingKeySet = useMemo(() => new Set(pendingKeys), [pendingKeys]);
  const chosen = useMemo(() => selectedPacks(packs, selected), [packs, selected]);
  const drawer = useMemo(() => cards.find(c => c.key === drawerClusterKey), [cards, drawerClusterKey]);
  const magnet = useMemo(() => samples.find(x => x.id === magnetSampleId), [samples, magnetSampleId]);
  const ready = canSort(pool, inbox?.rootId ?? rootId);
  const loading = inboxLoading || hubLoading;
  const failed = !loading && (!inbox || !!error || inboxFailed);
  // Never block cards/shortcuts with global submitting: only block when inbox isn't ready or failed.
  const busy = (!inbox && loading) || failed;
  const filtered = query.trim() || category !== "all" || test !== "all" || onlyNewActive;

  useLayoutEffect(() => {
    if (!inboxActive || !inboxReturn || loading) return;
    const saved = inboxReturn;
    const pack = cards.find(c => c.key === saved.packKey && c.keys.includes(saved.itemKey));
    if (pack && !failed && pool === saved.pool && state === saved.state) {
      if (grid.current) grid.current.scrollTop = saved.scrollTop;
      if (drawerClusterKey !== pack.key) {
        useHubStore.getState().setDrawerClusterKey(pack.key);
        return;
      }
      const body = canvas.current?.querySelector(".hub-drawer-body");
      if (body) body.scrollTop = saved.drawerTop;
    }
    useHubStore.setState({ inboxReturn: undefined });
  }, [inboxActive, inboxReturn, loading, failed, cards, pool, state, drawerClusterKey]);

  function onCategory(next: InboxCategory) {
    const store = useHubStore.getState();
    if (inboxOnlyValid !== (next === "valid")) removed(store.setInboxOnlyValid(next === "valid"));
    if (inboxOnlyConflict !== (next === "conflict")) removed(store.setInboxOnlyConflict(next === "conflict"));
    setIssue(next === "valid" || next === "conflict" ? "all" : next);
  }
  function onTest(value: TestType) { setTests(prev => ({ ...prev, [state]: value })); }
  const measureDock = useCallback((height: number) => {
    canvas.current?.style.setProperty("--hub-dock-safe-bottom", `${height + 28}px`);
  }, []);

  useLayoutEffect(() => { removed(useHubStore.getState().reconcileSelection(visible)); }, [visible]);
  useEffect(() => {
    if (!drawer && drawerClusterKey) useHubStore.getState().setDrawerClusterKey(null);
  }, [drawer, drawerClusterKey]);
  useEffect(() => {
    if (!inboxActive) {
      const store = useHubStore.getState();
      store.exitMagnet();
      store.setDrawerClusterKey(null);
    }
  }, [inboxActive]);
  useEffect(() => () => {
    const store = useHubStore.getState();
    store.exitMagnet();
    store.setDrawerClusterKey(null);
  }, [pool, state, inboxViewMode, rootId, inboxScopeKey, inboxScopeKeys, inboxDirectKeys]);
  useLayoutEffect(() => {
    if (lastFocus.current != null && document.activeElement === document.body && cards.length) {
      focusCard(Math.min(cards.length - 1, lastFocus.current));
    }
  }, [cards]);

  function changeQuery(q: string) {
    if (ec) removed(useHubStore.getState().setInboxSearch(q));
    else setXrdQueries(prev => ({ ...prev, [state]: q }));
  }

  const latestRef = useRef({ busy, magnet, pending, drawer, cards, visible, inboxViewMode, ec, pendingKeySet });
  latestRef.current = { busy, magnet, pending, drawer, cards, visible, inboxViewMode, ec, pendingKeySet };

  const toggle = useCallback((p: Pack, shift: boolean) => {
    const cur = latestRef.current;
    if (cur.busy) return;
    const store = useHubStore.getState();
    if (cur.magnet && cur.pending && !cur.drawer) {
      const eligible = p.keys.filter((k) => !cur.pendingKeySet.has(k));
      if (eligible.length) void store.assignItemKeysToSample(eligible, cur.magnet.id);
      return;
    }
    const anchor = store.selectionAnchorKey;
    const start = anchor == null ? -1 : cur.cards.findIndex(c => c.keys.includes(anchor));
    if (!shift || start < 0) { store.toggleSelectItemKeys(p.keys, p.keys[0]); return; }
    if (cur.inboxViewMode === "file" || !cur.ec) { store.selectRangeItemKeys(cur.visible, p.keys[0]); return; }
    const end = cur.cards.indexOf(p);
    store.setSelectedItemKeys(cur.cards.slice(Math.min(start, end), Math.max(start, end) + 1).flatMap(c => c.keys), anchor);
  }, []);

  const details = useCallback((p: Pack) => {
    const store = useHubStore.getState();
    store.exitMagnet();
    store.setDrawerClusterKey(p.key);
  }, []);

  function focusCard(index: number) { grid.current?.querySelector<HTMLElement>(`[data-card="${index}"]`)?.focus(); }
  const closeDrawer = useCallback(() => {
    const store = useHubStore.getState();
    const cur = latestRef.current;
    store.setDrawerClusterKey(null);
    if (cur.drawer) focusCard(cur.cards.indexOf(cur.drawer));
  }, []);

  function keyDown(e: KeyboardEvent<HTMLDivElement>) {
    if ((e.target as Element).closest("[data-hub-location],.hub-locations")) return;
    if (e.key === "Escape") return escape(e);
    if (blocked(e) || e.ctrlKey || e.metaKey || e.altKey || !(e.target instanceof HTMLElement)) return;
    const store = useHubStore.getState();
    if (pending && keys.length && !busy && !drawer) {
      const action = resolveInboxShortcut(e.key, e.target.tagName, e);
      if (action?.type === "stamp") {
        const id = traySlots[action.slotIndex];
        if (id != null && samples.some(sample => sample.id === id)) {
          const eligible = keys.filter((k) => !pendingKeySet.has(k));
          if (eligible.length) {
            e.preventDefault();
            void store.assignItemKeysToSample(eligible, id);
          }
        }
        return;
      }
      if (action?.type === "ignore") {
        const eligible = keys.filter((k) => !pendingKeySet.has(k));
        if (eligible.length) {
          e.preventDefault();
          void store.ignoreExplicitItemKeys(eligible);
        }
        return;
      }
    }
    if (!e.target.matches("[data-card]") || !grid.current) return;
    const index = Number(e.target.dataset.card);
    const card = cards[index];
    if (!card) return;
    if (e.key.startsWith("Arrow")) {
      const columns = getComputedStyle(grid.current).gridTemplateColumns.split(" ").length;
      const step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -columns, ArrowDown: columns }[e.key];
      if (step) { e.preventDefault(); focusCard(index + step); }
      return;
    }
    if (e.key === "Enter") { e.preventDefault(); details(card); return; }
    if (e.key === " ") {
      e.preventDefault();
      if (magnet) store.toggleSelectItemKeys(card.keys);
      else toggle(card, e.shiftKey);
      return;
    }
  }
  function escape(e: KeyboardEvent) {
    if (e.key !== "Escape" || e.repeat || e.nativeEvent.isComposing || e.keyCode === 229 || e.defaultPrevented) return;
    if ((e.target as HTMLElement).closest('input:not([type=checkbox]),textarea,select,[contenteditable=true],[role=dialog]') ||
      document.querySelector('[role=dialog][data-state=open]')) return;
    const store = useHubStore.getState();
    if (drawer) closeDrawer();
    else if (magnet) store.exitMagnet();
    else if (keys.length) store.clearSelection();
    else return;
    e.stopPropagation(); e.preventDefault();
  }
  function onCanvasClick(e: MouseEvent<HTMLDivElement>) {
    if (!drawer) return;
    const target = e.target as Element | null;
    if (!target || target.closest(".hub-drawer, .hub-toolbar, [data-floating-dock], [data-card], button, input, label, select, textarea, [role=dialog]")) return;
    closeDrawer();
  }
  const empty = !inbox && loading ? copy.cluster.loading : failed ? t.failed : !ready ? copy.cluster.noFolderTitle :
    filtered ? copy.cluster.emptyFilteredEc : state === "ignored" ? copy.cluster.emptyIgnored : state === "linked" ? copy.cluster.emptyLinked :
      !(ec ? inbox?.ecItems.length : inbox?.xrdItems.length) ? t.noData : ec ? copy.cluster.emptyPendingEc : copy.cluster.emptyPendingXrd;
  const reload = () => {
    const store = useHubStore.getState();
    store.openInbox(pool, state, { targetSampleId: store.inboxTargetSampleId });
  };
  return <div className="hub-canvas relative min-h-0 flex-1 overflow-hidden" ref={canvas} onKeyDown={keyDown} onClick={onCanvasClick}>
    <InboxToolbar packs={scoped} {...{ navigation, visible, category, onCategory, test, onTest, query, changeQuery, busy, newCount, onlyNew: onlyNewActive }}/>
    <div className="capsule-fade-top absolute inset-x-0 top-0 z-[2] h-12"/>
    <div className="capsule-fade-bottom absolute inset-x-0 bottom-0 z-[2] h-14"/>
    <div className="hub-stage" data-drawer={!!drawer && !failed}>
      {failed || !ready || !cards.length ? <div className="hub-muted flex h-full flex-col items-center justify-center gap-3 text-center">
        <span>{empty}</span>
        {failed ? <Button onClick={reload}>{t.retry}</Button> : !ready && !loading ? <>
          <p>{copy.cluster.noFolderDesc}</p><Button onClick={showEcWorkspace}>{copy.cluster.chooseFolderButton}</Button>
        </> : filtered && <Button onClick={() => {
          changeQuery("");
          if (ec) {
            onTest("all");
            if (pending) {
              onCategory("all");
              useHubStore.getState().setInboxOnlyNew(false);
            }
          }
        }}>{t.reset}</Button>}
      </div> : <div className="hub-grid h-full overflow-y-auto" ref={grid}
        onFocus={e => { lastFocus.current = e.target.dataset.card == null ? null : Number(e.target.dataset.card); }}>
        {cards.map((pack, index) => {
          let selCount = 0;
          let cardPending = false;
          for (const k of pack.keys) {
            if (selected.has(k)) selCount++;
            if (pendingKeySet.has(k)) cardPending = true;
          }
          return (
            <ClusterCard
              rootId={inbox?.rootId ?? rootId}
              key={pack.key}
              pack={pack}
              index={index}
              selectedCount={selCount}
              isPending={cardPending}
              onToggle={toggle}
              onDetails={details}
            />
          );
        })}
      </div>}
      {ready && <SampleTray key={`${pool}:${state}:${rootId}`} active={inboxActive} selected={chosen} visible={visible} busy={busy} onMeasureHeight={measureDock}/>}
    </div>
    {!failed && drawer && <ClusterDetailDrawer pack={drawer} selected={selected} close={closeDrawer} origin={itemKey => ({
      label: i18n.hubActions.backInbox, pool, state, packKey: drawer.key, itemKey, onlyNew: inboxOnlyNew,
      scrollTop: grid.current?.scrollTop ?? 0, drawerTop: canvas.current?.querySelector(".hub-drawer-body")?.scrollTop ?? 0,
    })}/>}
  </div>;
}
