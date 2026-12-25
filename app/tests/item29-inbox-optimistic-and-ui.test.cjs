const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const ts = require("typescript");
const React = require("react");
const { renderToStaticMarkup } = require("react-dom/server");

const srcRoot = path.join(__dirname, "../src");

function createLoader(overrides = {}, globals = {}) {
  const cache = new Map();
  function load(relPath) {
    const absPath = path.resolve(srcRoot, relPath);
    if (Object.prototype.hasOwnProperty.call(overrides, relPath)) return overrides[relPath];
    if (cache.has(absPath)) return cache.get(absPath).exports;

    const candidates = [absPath, `${absPath}.ts`, `${absPath}.tsx`, `${absPath}/index.ts`];
    let resolved = null;
    for (const c of candidates) {
      try {
        readFileSync(c, "utf8");
        resolved = c;
        break;
      } catch {
        /* try next */
      }
    }
    if (!resolved) return require(relPath);

    const source = readFileSync(resolved, "utf8");
    if (resolved.endsWith(".json")) {
      const parsed = JSON.parse(source);
      cache.set(absPath, { exports: parsed });
      return parsed;
    }

    const compiled = ts.transpileModule(source, {
      fileName: resolved,
      compilerOptions: {
        target: ts.ScriptTarget.ES2022,
        module: ts.ModuleKind.CommonJS,
        jsx: ts.JsxEmit.ReactJSX,
        esModuleInterop: true,
      },
    }).outputText;

    const mod = { exports: {} };
    cache.set(absPath, mod);
    const run = new Function("require", "exports", "module", "window", "localStorage", "document", compiled);
    run(
      (name) => {
        if (Object.prototype.hasOwnProperty.call(overrides, name)) return overrides[name];
        if (name.startsWith(".")) {
          const nextAbs = path.resolve(path.dirname(resolved), name);
          const nextRel = path.relative(srcRoot, nextAbs).replace(/\\/g, "/");
          if (Object.prototype.hasOwnProperty.call(overrides, nextRel)) return overrides[nextRel];
          return load(nextRel);
        }
        return require(name);
      },
      mod.exports,
      mod,
      globals.window ?? {},
      globals.localStorage ?? { getItem: () => null, setItem: () => {}, removeItem: () => {} },
      globals.document ?? { querySelector: () => null, activeElement: null },
    );
    return mod.exports;
  }
  return { load };
}

function makeEcItem(idx, overrides = {}) {
  const digest = `d${idx}`.padEnd(64, "0");
  return {
    itemKey: `ec:${digest}`,
    fileId: 100 + idx,
    digest,
    kind: "cex",
    path: `D:\\Data\\F${idx}\\cell_${idx}.cex`,
    relativePath: `F${idx}/cell_${idx}.cex`,
    folderPath: `F${idx}`,
    fileName: `cell_${idx}.cex`,
    size: 1024,
    mtimeNs: 1000 + idx,
    dupFileCount: 1,
    dupPaths: [`D:\\Data\\F${idx}\\cell_${idx}.cex`],
    state: "pending",
    linkedSampleId: null,
    ignoreInfo: null,
    changeKind: "new",
    cacheReady: true,
    summary: { v: 1, healthFlag: "ok", programType: "cycling", firstSqDischarge: 180, endSqDischarge: 170, totalCycles: 50 },
    snapshotGroupKey: null,
    snapshotRole: null,
    snapshotKeeperDigest: null,
    snapshotReasons: [],
    clusterKey: `pending::f${idx}`,
    ...overrides,
  };
}

function makeInbox(ecItems, rootId = 1) {
  return {
    rootId,
    rootPath: `D:\\Data${rootId}`,
    rootVersion: 1,
    ecItems,
    ecClusters: ecItems.map((it) => ({
      clusterKey: it.clusterKey,
      title: it.folderPath || "根目录直属文件",
      subtitle: it.folderPath || "根目录",
      itemKeys: [it.itemKey],
      hasConflictHint: false,
      conflictHint: "",
      programCounts: { cycling: 1 },
      rateLabels: [],
      validCount: 1,
      deadOrEmptyCount: 0,
      snapshotDupCount: 0,
    })),
    xrdItems: [],
    prescreen: { noDischargeKeys: [], deadCellKeys: [], snapshotDupKeys: [] },
    counts: {
      ecPhysicalPending: ecItems.filter((i) => i.state === "pending").length,
      ecShaDupSkipped: 0,
      ecPending: ecItems.filter((i) => i.state === "pending").length,
      ecLinked: ecItems.filter((i) => i.state === "linked").length,
      ecIgnored: ecItems.filter((i) => i.state === "ignored").length,
      excludedUnlinkedEcCount: 0,
      ecNoDischargePending: 0,
      ecDeadPending: 0,
      ecSnapshotDupPending: 0,
      ecSnapshotDupAllPending: 0,
      ecValidPending: ecItems.filter((i) => i.state === "pending").length,
      xrdPending: 0,
      xrdLinked: 0,
      xrdIgnored: 0,
    },
  };
}

test("Item 29: 0ms optimistic removal, M3 cluster rebuild, hydrate=false, no auto-select, FIFO queue, error preservation, and precise rollback", async () => {
  const apiOrder = [];
  const deferred = [];
  const toasts = [];
  const ecItems = [makeEcItem(1), makeEcItem(2), makeEcItem(3)];

  const { load } = createLoader({
    "../../services/hubApi": {
      hubLoad: async () => ({ ok: true, data: { rootId: 1, rootKey: "r1", schemes: [], samples: [{ id: 10, schemeId: 1, name: "S1", color: "#2563eb" }], refs: [], xrdLinks: [], ecLinks: [], ignores: [], xrdTagsByDatasetId: {}, resolvedEcByFileId: {}, migratedLegacyGroupCount: 0 } }),
      hubInboxLoad: async () => ({ ok: true, data: makeInbox(ecItems) }),
      hubUnlinkedCount: async () => ({ ok: true, data: { rootId: 1, rootPath: "D:\\Data", physicalPendingEcCount: 0, shaDupSkippedCount: 0, totalPendingEcCount: 0, noDischargePendingCount: 0, deadPendingCount: 0, snapshotDupPendingCount: 0, snapshotDupAllPendingCount: 0, strictValidPendingEcCount: 0, validPendingEcCount: 0, pendingXrdCount: 0, ignoredEcCount: 0, excludedUnlinkedEcCount: 0 } }),
      hubEcLink: (params) => {
        apiOrder.push({ cmd: "ec_link", digest: params.items[0].digest, hydrate: params.hydrate });
        return new Promise((resolve) => deferred.push({ digest: params.items[0].digest, resolve }));
      },
      hubUndoBatch: async (params) => {
        apiOrder.push({ cmd: "undo", ops: params.ops });
        return { ok: true, data: { ok: true, succeededCount: params.ops.length, failed: [] } };
      },
    },
    "../echem/folderWatch": { useEcFolderWatchStore: { getState: () => ({ root: { id: 1, path: "D:\\Data", version: 1 } }) } },
    "../../stores": {
      useSelectionStore: { getState: () => ({ bumpHubRevision() {}, overviewTarget: null, setOverviewTarget() {} }) },
      useUiStore: { getState: () => ({ showToast: (kind, text) => toasts.push({ kind, text }) }) },
    },
  });

  const { useHubStore } = load("features/hub/store.ts");
  useHubStore.setState({
    rootId: 1,
    loaded: true,
    viewTab: "inbox",
    samples: [{ id: 10, uuid: "u1", schemeId: 1, name: "S1", formula: "", processNote: "", color: "#2563eb", sortOrder: 0, createdAt: "", updatedAt: "" }],
    inbox: makeInbox(ecItems),
    ecLinks: [],
    selectedItemKeys: [ecItems[0].itemKey],
    selectionAnchorKey: ecItems[0].itemKey,
    syncAfterMutation: async () => {},
  });

  // 1. Fire first assignment (will fail later) — must remove synchronously in 0ms, update ecClusters (M3), and NOT auto-select card 2.
  const p1 = useHubStore.getState().linkEcByKeys(10, [ecItems[0].itemKey]);
  const s1 = useHubStore.getState();
  assert.equal(s1.inbox.counts.ecPending, 2);
  assert.equal(s1.inbox.counts.ecLinked, 1);
  assert.deepEqual(s1.selectedItemKeys, []);
  assert.deepEqual(s1.pendingKeys, [ecItems[0].itemKey]);
  // M3: ecClusters immediately reflects linked cluster for item 1 and drops it from pending clusters.
  assert.ok(s1.inbox.ecClusters.some((c) => c.clusterKey === "linked::f1" && c.itemKeys.includes(ecItems[0].itemKey)));
  assert.equal(s1.inbox.ecClusters.some((c) => c.clusterKey === "pending::f1"), false);

  // Duplicate submission of in-flight item 1 is rejected while unrelated item 2 is allowed!
  assert.equal(await useHubStore.getState().linkEcByKeys(10, [ecItems[0].itemKey]), false);

  // 2. Immediately fire second assignment (item 2) before item 1 resolves.
  const p2 = useHubStore.getState().linkEcByKeys(10, [ecItems[1].itemKey]);
  const s2 = useHubStore.getState();
  assert.equal(s2.inbox.counts.ecPending, 1);
  assert.equal(s2.inbox.counts.ecLinked, 2);
  assert.deepEqual(s2.pendingKeys, [ecItems[0].itemKey, ecItems[1].itemKey]);

  // FIFO check: only item 1's IPC has been dispatched so far; item 2 waits in FIFO queue.
  assert.equal(apiOrder.length, 1);
  assert.equal(apiOrder[0].digest, ecItems[0].digest);
  assert.equal(apiOrder[0].hydrate, false);

  // Fail item 1 — must roll back ONLY item 1 while preserving item 2's optimistic linked state!
  deferred.shift().resolve({ ok: false, error: "模拟落库失败" });
  assert.equal(await p1, false);
  const afterFail1 = useHubStore.getState();
  assert.equal(afterFail1.inbox.ecItems.find((i) => i.itemKey === ecItems[0].itemKey).state, "pending");
  assert.equal(afterFail1.inbox.ecItems.find((i) => i.itemKey === ecItems[1].itemKey).state, "linked");
  assert.equal(afterFail1.inbox.counts.ecPending, 2);
  assert.equal(afterFail1.inbox.counts.ecLinked, 1);
  assert.equal(afterFail1.dockFeedback?.tone, "error");

  // Wait a tick for item 2 to enter FIFO execution, then resolve item 2 with success.
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(apiOrder.length, 2);
  assert.equal(apiOrder[1].digest, ecItems[1].digest);
  deferred.shift().resolve({ ok: true, data: { undoOps: [{ kind: "unlink_ec", sampleId: 10, digest: ecItems[1].digest }], evictedFromSamples: [] } });
  assert.equal(await p2, true);
  assert.deepEqual(useHubStore.getState().pendingKeys, []);
  assert.equal(useHubStore.getState().inbox.ecItems.find((i) => i.itemKey === ecItems[1].itemKey).state, "linked");
  // B2 error preservation: item 2's routine success must not silently wipe out item 1's error dockFeedback.
  assert.equal(useHubStore.getState().dockFeedback?.tone, "error");
});

test("Item 29 B2: rapid A+B then immediate undoLatest undoes B (not stale Z or A); A ok + B fail still triggers drain sync", async () => {
  const apiOrder = [];
  const deferred = [];
  let syncCalls = 0;
  const ecItems = [makeEcItem(1), makeEcItem(2), makeEcItem(3)];

  const { load } = createLoader({
    "../../services/hubApi": {
      hubLoad: async () => ({ ok: true, data: { rootId: 1, rootKey: "r1", schemes: [], samples: [{ id: 10, schemeId: 1, name: "S1", color: "#2563eb" }], refs: [], xrdLinks: [], ecLinks: [], ignores: [], xrdTagsByDatasetId: {}, resolvedEcByFileId: {}, migratedLegacyGroupCount: 0 } }),
      hubInboxLoad: async () => ({ ok: true, data: makeInbox(ecItems) }),
      hubUnlinkedCount: async () => ({ ok: true, data: { rootId: 1, rootPath: "D:\\Data1", physicalPendingEcCount: 0, shaDupSkippedCount: 0, totalPendingEcCount: 0, noDischargePendingCount: 0, deadPendingCount: 0, snapshotDupPendingCount: 0, snapshotDupAllPendingCount: 0, strictValidPendingEcCount: 0, validPendingEcCount: 0, pendingXrdCount: 0, ignoredEcCount: 0, excludedUnlinkedEcCount: 0 } }),
      hubEcLink: (params) => {
        apiOrder.push({ cmd: "ec_link", digest: params.items[0].digest });
        return new Promise((resolve) => deferred.push({ digest: params.items[0].digest, resolve }));
      },
      hubUndoBatch: async (params) => {
        apiOrder.push({ cmd: "undo", digest: params.ops[0]?.digest });
        return { ok: true, data: { ok: true, succeededCount: params.ops.length, failed: [] } };
      },
    },
    "../echem/folderWatch": { useEcFolderWatchStore: { getState: () => ({ root: { id: 1, path: "D:\\Data1", version: 1 } }) } },
    "../../stores": {
      useSelectionStore: { getState: () => ({ bumpHubRevision() {}, overviewTarget: null, setOverviewTarget() {} }) },
      useUiStore: { getState: () => ({ showToast() {} }) },
    },
  });

  const { useHubStore } = load("features/hub/store.ts");
  useHubStore.setState({
    rootId: 1,
    loaded: true,
    viewTab: "inbox",
    samples: [{ id: 10, uuid: "u1", schemeId: 1, name: "S1", formula: "", processNote: "", color: "#2563eb", sortOrder: 0, createdAt: "", updatedAt: "" }],
    inbox: makeInbox(ecItems),
    ecLinks: [],
    undoStack: [{ id: "old-Z", timestamp: 1, message: "old Z", count: 1, rootId: 1, undoOps: [{ kind: "unlink_ec", sampleId: 10, digest: "old-z-digest" }] }],
    syncAfterMutation: async () => { syncCalls++; },
  });

  // Scenario 1: A, B queued, then undoLatest() invoked immediately while A and B are still in flight.
  const pA = useHubStore.getState().linkEcByKeys(10, [ecItems[0].itemKey]);
  const pB = useHubStore.getState().linkEcByKeys(10, [ecItems[1].itemKey]);
  const pUndo = useHubStore.getState().undoLatest();
  await Promise.resolve();

  // Resolve A
  deferred.shift().resolve({ ok: true, data: { undoOps: [{ kind: "unlink_ec", sampleId: 10, digest: ecItems[0].digest }], evictedFromSamples: [] } });
  await pA;
  // Wait for B to start, then resolve B
  await new Promise((r) => setTimeout(r, 5));
  deferred.shift().resolve({ ok: true, data: { undoOps: [{ kind: "unlink_ec", sampleId: 10, digest: ecItems[1].digest }], evictedFromSamples: [] } });
  await pB;
  await pUndo;

  assert.deepEqual(apiOrder, [
    { cmd: "ec_link", digest: ecItems[0].digest },
    { cmd: "ec_link", digest: ecItems[1].digest },
    { cmd: "undo", digest: ecItems[1].digest }, // MUST undo B, never old-Z or A!
  ]);
  assert.equal(syncCalls, 1);

  // Scenario 2: A succeeds, B fails -> queue drain MUST still trigger syncAfterMutation for A!
  syncCalls = 0;
  useHubStore.setState({ inbox: makeInbox([makeEcItem(1), makeEcItem(2)]), dockFeedback: null });
  const pOk = useHubStore.getState().linkEcByKeys(10, [ecItems[0].itemKey]);
  const pFail = useHubStore.getState().linkEcByKeys(10, [ecItems[1].itemKey]);
  await Promise.resolve();
  deferred.shift().resolve({ ok: true, data: { undoOps: [{ kind: "unlink_ec", sampleId: 10, digest: ecItems[0].digest }], evictedFromSamples: [] } });
  await pOk;
  assert.equal(syncCalls, 0); // Still waiting for B
  await new Promise((r) => setTimeout(r, 5));
  deferred.shift().resolve({ ok: false, error: "B 写入失败" });
  await pFail;
  assert.equal(syncCalls, 1); // Drained! Reconciles A even though B failed!
});

test("Item 29 B2: scopeEpoch blocks stale rollback after root switch, and C queued mid-reconcile never resurrects", async () => {
  const linkDeferred = [];
  let inboxLoadResolve = null;
  let inboxLoadCount = 0;
  const itemA = makeEcItem(1);
  const itemB = makeEcItem(2);
  const itemC = makeEcItem(3);
  const root2Item = makeEcItem(9);

  const { load } = createLoader({
    "../../services/hubApi": {
      hubLoad: async (p) => ({ ok: true, data: { rootId: p.rootId, rootKey: `r${p.rootId}`, schemes: [], samples: [{ id: 10, schemeId: 1, name: "S1", color: "#2563eb" }], refs: [], xrdLinks: [], ecLinks: [], ignores: [], xrdTagsByDatasetId: {}, resolvedEcByFileId: {}, migratedLegacyGroupCount: 0 } }),
      hubInboxLoad: (p) => {
        inboxLoadCount++;
        if (p.rootId === 2) return Promise.resolve({ ok: true, data: makeInbox([root2Item], 2) });
        return new Promise((resolve) => { inboxLoadResolve = resolve; });
      },
      hubUnlinkedCount: async (p) => ({ ok: true, data: { rootId: p.rootId, rootPath: `D:\\Data${p.rootId}`, physicalPendingEcCount: 1, shaDupSkippedCount: 0, totalPendingEcCount: 1, noDischargePendingCount: 0, deadPendingCount: 0, snapshotDupPendingCount: 0, snapshotDupAllPendingCount: 0, strictValidPendingEcCount: 1, validPendingEcCount: 1, pendingXrdCount: 0, ignoredEcCount: 0, excludedUnlinkedEcCount: 0 } }),
      hubEcLink: (params) => new Promise((resolve) => linkDeferred.push({ digest: params.items[0].digest, resolve })),
    },
    "../echem/folderWatch": { useEcFolderWatchStore: { getState: () => ({ root: { id: 1, path: "D:\\Data1", version: 1 } }) } },
    "../../stores": {
      useSelectionStore: { getState: () => ({ bumpHubRevision() {}, overviewTarget: null, setOverviewTarget() {} }) },
      useUiStore: { getState: () => ({ showToast() {} }) },
    },
  });

  const { useHubStore } = load("features/hub/store.ts");
  useHubStore.setState({
    rootId: 1,
    loaded: true,
    viewTab: "inbox",
    samples: [{ id: 10, uuid: "u1", schemeId: 1, name: "S1", formula: "", processNote: "", color: "#2563eb", sortOrder: 0, createdAt: "", updatedAt: "" }],
    inbox: makeInbox([itemA, itemB, itemC], 1),
    ecLinks: [],
  });

  // Part 1: Anti-resurrection when C is queued while B's drain loadInbox is in flight.
  const pB = useHubStore.getState().linkEcByKeys(10, [itemB.itemKey]);
  await Promise.resolve();
  linkDeferred.shift().resolve({ ok: true, data: { undoOps: [{ kind: "unlink_ec", sampleId: 10, digest: itemB.digest }], evictedFromSamples: [] } });
  // Wait until B's drain syncAfterMutation reaches hubInboxLoad.
  await new Promise((r) => setTimeout(r, 15));
  assert.ok(inboxLoadResolve, "Expected B's drain loadInbox to be in flight");

  // User clicks C while B's stale loadInbox (pre-C) is still awaiting DB!
  const pC = useHubStore.getState().linkEcByKeys(10, [itemC.itemKey]);
  assert.equal(useHubStore.getState().inbox.ecItems.find((i) => i.itemKey === itemC.itemKey).state, "linked");

  // B's loadInbox returns a stale DB snapshot where B is linked, but C is STILL pending!
  const staleSnapshot = makeInbox([itemA, { ...itemB, state: "linked", linkedSampleId: 10 }, itemC], 1);
  inboxLoadResolve({ ok: true, data: staleSnapshot });
  inboxLoadResolve = null;
  await pB;

  // C MUST NOT resurrect! Projected optimistic state keeps C linked until C commits.
  assert.equal(useHubStore.getState().inbox.ecItems.find((i) => i.itemKey === itemC.itemKey).state, "linked");
  assert.equal(useHubStore.getState().inbox.counts.ecPending, 1); // Only itemA pending

  // Finish C
  await new Promise((r) => setTimeout(r, 10));
  linkDeferred.shift().resolve({ ok: true, data: { undoOps: [{ kind: "unlink_ec", sampleId: 10, digest: itemC.digest }], evictedFromSamples: [] } });
  await new Promise((r) => setTimeout(r, 15));
  if (inboxLoadResolve) {
    inboxLoadResolve({ ok: true, data: makeInbox([itemA, { ...itemB, state: "linked", linkedSampleId: 10 }, { ...itemC, state: "linked", linkedSampleId: 10 }], 1) });
    inboxLoadResolve = null;
  }
  await pC;

  // Part 2: scopeEpoch isolation — start mutation on root 1, switch to root 2, then fail root 1's mutation.
  useHubStore.setState({ dockFeedback: null });
  const pStale = useHubStore.getState().linkEcByKeys(10, [itemA.itemKey]);
  await Promise.resolve();
  useHubStore.getState().setWatchRoot(2, { reload: true });
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(useHubStore.getState().rootId, 2);
  assert.equal(useHubStore.getState().inbox.ecItems[0].itemKey, root2Item.itemKey);

  // Fail old root 1's in-flight IPC — must NOT roll back into root 2's inbox or show stale dockFeedback!
  linkDeferred.shift().resolve({ ok: false, error: "旧目录失败" });
  await pStale;
  assert.equal(useHubStore.getState().rootId, 2);
  assert.equal(useHubStore.getState().inbox.ecItems.length, 1);
  assert.equal(useHubStore.getState().inbox.ecItems[0].itemKey, root2Item.itemKey);
  assert.equal(useHubStore.getState().dockFeedback, null);
  assert.ok(inboxLoadCount >= 2);
});

test("Item 29 B3: ClusterDetailDrawer renders keeper snapshotReasons inside .hub-positive (green) and never .hub-warn", () => {
  const noop = () => null;
  const lucideStub = new Proxy({}, { get: () => noop });
  const { load } = createLoader({
    "lucide-react": lucideStub,
    "../../../stores": { useUiStore: { getState: () => ({ showToast() {} }) } },
    "./archiveUndo": { useArchiveUndo: () => ({ unlink() {} }) },
    "./XrdInboxList": { XrdInboxList: noop },
    "../store": {
      useHubStore: (sel) => sel({
        inbox: { ecItems: [] },
        ecLinks: [],
        samples: [],
        toggleSelectItemKeys() {},
        ignoreExplicitItemKeys() {},
        restoreByKeys() {},
        pendingKeys: [],
        inboxLoading: false,
      }),
    },
  });

  const { ClusterDetailDrawer } = load("features/hub/inbox/ClusterDetailDrawer.tsx");
  const keeperItem = makeEcItem(1, {
    fileName: "Nb-1-250-770_1C_006_3.cex",
    snapshotRole: "keeper",
    snapshotReasons: ["建议保留此主版本"],
  });
  const htmlKeeper = renderToStaticMarkup(
    React.createElement(ClusterDetailDrawer, {
      pack: { key: "p1", title: "Nb-1.20Li", label: "Nb-1.20Li", conflict: "", items: [keeperItem], keys: [keeperItem.itemKey], tags: [], counts: { valid: 1, dead: 0, no_discharge: 0, old: 0 }, newCount: 0 },
      selected: new Set(),
      close: () => {},
    }),
  );
  assert.match(htmlKeeper, /<div class="hub-positive">建议保留此主版本<\/div>/);
  assert.doesNotMatch(htmlKeeper, /class="hub-warn/);

  const dupItem = makeEcItem(2, {
    fileName: "垃圾性能_Nb-1-250-770_1C_006_3.cex.cex",
    snapshotRole: "duplicate",
    snapshotReasons: ["同通道同起始时间，圈数较少"],
  });
  const htmlDup = renderToStaticMarkup(
    React.createElement(ClusterDetailDrawer, {
      pack: { key: "p2", title: "Nb-1.20Li", label: "Nb-1.20Li", conflict: "", items: [dupItem], keys: [dupItem.itemKey], tags: [], counts: { valid: 0, dead: 0, no_discharge: 0, old: 1 }, newCount: 0 },
      selected: new Set(),
      close: () => {},
    }),
  );
  assert.match(htmlDup, /class="hub-warn/);
  assert.doesNotMatch(htmlDup, /class="hub-positive"/);
});

test("Item 29: SampleTray keeps 1-9 shortcuts permanently mounted when completed and never exits magnet on slot click", () => {
  const noop = () => null;
  const lucideStub = new Proxy({}, { get: () => noop });
  const { load } = createLoader({
    "lucide-react": lucideStub,
    "@radix-ui/react-popover": new Proxy({}, { get: () => ({ children }) => React.createElement(React.Fragment, null, children) }),
    "../../../stores": { useUiStore: { getState: () => ({ toast: null, dismissToast() {} }) } },
    "../../../components/Toast": { clearGlobalToastSuppression() {}, suppressGlobalToast() {} },
    "./BatchCreateDialog": { BatchCreateDialog: noop },
    "./CreateAndLinkDialog": { CreateAndLinkDialog: noop },
    "./UndoHistoryPopover": { UndoHistoryPopover: noop },
    "../store": {
      getBoundTraySlots: (slots, samples) =>
        slots.map((id, index) => {
          const sample = samples.find((s) => s.id === id);
          return sample ? { slotIndex: index, keyNumber: index + 1, sample } : null;
        }).filter(Boolean),
      useHubStore: Object.assign(
        (sel) => sel({
          inboxState: "pending",
          inboxPool: "ec",
          inboxViewMode: "cluster",
          traySlots: [10],
          samples: [{ id: 10, name: "AM10-10", color: "#2563eb" }],
          magnetSampleId: 10,
          inboxTargetSampleId: null,
          dockFeedback: { tone: "success", text: "已把 1 份数据归入「AM10-10」", undoEntryId: "u1" },
          undoStack: [{ id: "u1", message: "已把 1 份数据归入「AM10-10」", count: 1, ops: [] }],
        }),
        {
          getState: () => ({
            restoreByKeys() {},
            ignoreExplicitItemKeys() {},
            assignItemKeysToSample() {},
            clearSelection() {},
            exitMagnet() {},
            setInboxTargetSampleId() {},
            undoEntry() {},
            dismissDockFeedback() {},
            clearDockFeedback() {},
            dockFeedback: null,
          }),
        },
      ),
    },
  });

  const { SampleTray } = load("features/hub/inbox/SampleTray.tsx");
  const html = renderToStaticMarkup(
    React.createElement(SampleTray, {
      active: true,
      selected: [],
      visible: ["ec:a"],
      busy: false,
      onMeasureHeight: () => {},
    }),
  );
  assert.match(html, /data-tray="completed"/);
  assert.match(html, /hub-feedback-anchor/);
  assert.match(html, /data-slot="1"/);
  assert.match(html, /AM10-10/);
  assert.match(html, /撤销/);

  const traySrc = readFileSync(path.join(srcRoot, "features/hub/inbox/SampleTray.tsx"), "utf8");
  const assignBlock = traySrc.slice(traySrc.indexOf("function assign("), traySrc.indexOf("function create("));
  assert.equal(assignBlock.includes("exitMagnet"), false);

  const inboxSrc = readFileSync(path.join(srcRoot, "features/hub/inbox/InboxWorkspace.tsx"), "utf8");
  assert.doesNotMatch(inboxSrc, /const\s+\w+\s*=\s*useHubStore\(\)/);
  const digitIdx = inboxSrc.indexOf("if (/^[1-9]$/.test(e.key))");
  const digitBlock = inboxSrc.slice(digitIdx, digitIdx + 260);
  assert.equal(digitBlock.includes("exitMagnet"), false);
});

test("Item 29: Archive metaFailed stops infinite spinner and UI CSS/token/M1/M2 invariants hold", async () => {
  const { load } = createLoader({
    "../../../services/engine": {
      ecOverviewList: async () => ({ ok: true, data: { version: 1, rootId: 1, scopeKey: "", total: 0, items: [], next: null } }),
      ecOverviewBatch: async () => ({ ok: true, data: { rootId: 1, version: 1, stale: false, items: [] } }),
      ecOverviewPrewarm: async () => null,
      ecReplicateMetaLoad: async () => ({ ok: false, error: "模拟元数据读取失败" }),
      ecReplicateAnnotate: async () => ({ ok: true, data: { updated: [] } }),
      engineCommand: async () => ({ ok: true, data: {} }),
    },
  });
  const { useOverviewStore } = load("features/echem/overview/store.ts");
  await useOverviewStore.getState().loadReplicateMeta(1, "");
  assert.equal(useOverviewStore.getState().replicateMetaStatus, "error");
  assert.equal(useOverviewStore.getState().replicateMetaError, "模拟元数据读取失败");

  // hub.css: @layer order, CRLF, zero hardcoded colors, M1 collapsed search hidden input, narrowed drawer, contain
  const hubCss = readFileSync(path.join(srcRoot, "features/hub/inbox/hub.css"), "utf8");
  assert.match(hubCss, /^@layer theme, base, components, utilities;\r\n@layer components \{/);
  assert.equal(/\r\n/.test(hubCss), true, "hub.css must use CRLF");
  assert.equal(/(?<!\r)\n/.test(hubCss), false, "hub.css must not mix bare LF");
  assert.doesNotMatch(hubCss, /rgba?\(|#[0-9a-fA-F]{3,8}\b/);
  assert.match(hubCss, /width:\s*min\(344px,\s*36vw\)/);
  assert.match(hubCss, /contain:\s*layout style/);
  assert.match(hubCss, /@container slim-overview/);
  assert.match(hubCss, /\.hub-search\s*\{[^}]*overflow:\s*hidden/);
  assert.match(hubCss, /\.hub-search input\s*\{[^}]*opacity:\s*0;[^}]*pointer-events:\s*none/);

  // M2: NewDataPreviewBar uses i18n helper instead of hardcoded Chinese
  const newDataSrc = readFileSync(path.join(srcRoot, "features/hub/performance/NewDataPreviewBar.tsx"), "utf8");
  assert.match(newDataSrc, /nt\.goInbox\(pendingNewCount\)/);
  assert.equal(newDataSrc.includes("去收件箱归类 ("), false);

  // globals.css: 3-tier liquid glass tokens & AA contrast tokens
  const globalsCss = readFileSync(path.join(srcRoot, "styles/globals.css"), "utf8");
  for (const token of [
    "--glass-bar-blur",
    "--glass-capsule-blur",
    "--glass-sheet-blur",
    "--glass-sheet-bg",
    "--warning-text",
    "--success-text",
  ]) {
    assert.ok(globalsCss.includes(token), `globals.css missing ${token}`);
  }

  // SlimChart: nameGap >= 28 and CSS tokens via getComputedStyle (zero hardcoded hex/rgba palette)
  const chartSrc = readFileSync(path.join(srcRoot, "features/hub/performance/SlimChart.tsx"), "utf8");
  assert.match(chartSrc, /getComputedStyle/);
  assert.match(chartSrc, /nameGap:\s*28/);
  assert.doesNotMatch(chartSrc, /#[0-9a-fA-F]{3,8}\b/);
});
