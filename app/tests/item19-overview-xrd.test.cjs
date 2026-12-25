const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const ts = require("typescript");

function loadTs(relative, imports = {}, globals = {}) {
  const source = readFileSync(path.join(__dirname, "../src", relative), "utf8");
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  });
  const exports = {};
  const run = new Function("require", "exports", "window", "localStorage", "document", outputText);
  run(
    (name) => {
      if (Object.prototype.hasOwnProperty.call(imports, name)) return imports[name];
      if (name === "./optimistic") {
        return loadTs("features/hub/optimistic.ts", {}, globals);
      }
      if (name === "./scopeTree" || name === "../echem/overview/scopeTree") {
        return loadTs("features/echem/overview/scopeTree.ts");
      }
      if (name === "./scopeStorage" || name === "../echem/overview/scopeStorage") {
        return loadTs("features/echem/overview/scopeStorage.ts", {}, globals);
      }
      if (name.endsWith("package.json")) return { version: "0.0.0-test" };
      return require(name);
    },
    exports,
    globals.window ?? {},
    globals.localStorage ?? { getItem: () => null, setItem: () => {} },
    globals.document ?? { querySelector: () => null, activeElement: null },
  );
  return exports;
}

const noop = () => null;
const lucideStub = new Proxy({}, { get: () => noop });

test("Item 19: QuickAssignPopover summarizes conflicts, dedup, missing files, and ignore skipped-linked cleanly", () => {
  const mod = loadTs("features/echem/overview/QuickAssignPopover.tsx", {
    "@radix-ui/react-popover": { Root: noop, Trigger: noop, Portal: noop, Content: noop },
    "lucide-react": lucideStub,
    "../../../components/cn": { cn: (...xs) => xs.filter(Boolean).join(" ") },
    "../../../components/controls": { Button: noop },
    "../../../stores": { useUiStore: () => noop },
    "../../hub/store": { useHubStore: () => noop },
  });

  const conflictSummary = mod.summarizeAssignResult(
    {
      linked: 2,
      reassigned: 0,
      skipped: 1,
      dedupedCount: 4,
      missingFileIds: [99],
      undoOps: [],
      conflicts: [
        { fileId: 10, digest: "d10", fileName: "cell10.cex", currentSampleId: 2, currentSampleName: "老样品A" },
      ],
    },
    "新样品B",
    6,
  );
  assert.equal(conflictSummary.hasConflicts, true);
  assert.match(conflictSummary.headline, /已归入 2 份到「新样品B」/);
  assert.match(conflictSummary.headline, /1 份已归属其他样品/);
  assert.ok(conflictSummary.details.some((d) => d.includes("去重后为 4 份")));
  assert.ok(conflictSummary.details.some((d) => d.includes("跳过已在当前样品 1 份")));
  assert.ok(conflictSummary.details.some((d) => d.includes("1 个文件已不在目录快照中")));

  const okSummary = mod.summarizeAssignResult(
    {
      linked: 0,
      reassigned: 2,
      skipped: 0,
      dedupedCount: 2,
      missingFileIds: [],
      undoOps: [],
      conflicts: [],
    },
    "目标样品",
    2,
  );
  assert.equal(okSummary.hasConflicts, false);
  assert.match(okSummary.headline, /已将 2 份数据归入「目标样品」/);
  assert.ok(okSummary.details.some((d) => d.includes("改归 2 份")));

  const ignoreMsg = mod.summarizeIgnoreResult(
    { ignored: 3, skippedLinked: 2, dedupedCount: 5, missingFileIds: [7], undoOps: [] },
    6,
  );
  assert.match(ignoreMsg, /已忽略 3 份/);
  assert.match(ignoreMsg, /去重后 5 份/);
  assert.match(ignoreMsg, /已跳过 2 份已归属样品的文件/);
  assert.match(ignoreMsg, /1 个文件已不在目录快照中/);
});

test("Item 19: ReplicateTable defaults to 6 core columns and classifies all 4 empty-group reasons", () => {
  const mod = loadTs("features/echem/overview/ReplicateTable.tsx", {
    "react-dom": { createPortal: (node) => node },
    "@radix-ui/react-popover": { Root: noop, Trigger: noop, Portal: noop, Content: noop },
    "lucide-react": lucideStub,
    "../../../components/CapsuleIsland": { CapsuleButton: noop, CapsuleDivider: noop, CapsuleIsland: noop },
    "../../../components/cn": { cn: (...xs) => xs.filter(Boolean).join(" ") },
    "../../../components/controls": { Button: noop },
    "../../../components/FloatingCapsuleDock": { FloatingCapsuleDock: noop },
    "../../../components/Toast": { suppressGlobalToast: () => () => {}, clearGlobalToastSuppression: () => {} },
    "../../../stores": { useUiStore: () => noop },
    "../../hub/store": { useHubStore: () => noop },
    "../open": { jumpToHubInbox: noop, jumpToHubSample: noop },
    "./copy": { overviewItem17Copy: {} },
    "./model": { formatNum: String, isCexSummary: () => false },
    "./QuickAssignPopover": { OverviewQuickAssignPopover: noop, summarizeIgnoreResult: () => "" },
    "./replicates": { formatMeanSd: () => "", readCexMetric: () => null, REPLICATE_TABLE_METRICS: [] },
    "./ReplicateControls": { CellMetaPopover: noop },
    "./store": { useOverviewStore: () => noop },
  });

  // 4 metric columns + frozen "样品与分组" + "颗数 n" = 6 columns total
  assert.deepEqual(mod.DEFAULT_REPLICATE_CORE_METRICS, [
    "firstSqDischarge",
    "ice",
    "endSqDischarge",
    "retention",
  ]);
  assert.equal(mod.DEFAULT_REPLICATE_CORE_METRICS.length + 2, 6);

  assert.equal(
    mod.classifyEmptyReplicates({ totalCexRows: 10, unlinkedCount: 10, nonCyclingCount: 0, hasActiveFilters: true }),
    "filtered",
  );
  assert.equal(
    mod.classifyEmptyReplicates({ totalCexRows: 10, unlinkedCount: 10, nonCyclingCount: 0, hasActiveFilters: false }),
    "unlinked",
  );
  assert.equal(
    mod.classifyEmptyReplicates({ totalCexRows: 5, unlinkedCount: 0, nonCyclingCount: 2, hasActiveFilters: false }),
    "non_cycling",
  );
  assert.equal(
    mod.classifyEmptyReplicates({ totalCexRows: 3, unlinkedCount: 0, nonCyclingCount: 0, hasActiveFilters: false }),
    "no_valid",
  );
});

test("Item 19: XRD quick assign normalizes and deduplicates single/batch dataset IDs", () => {
  const mod = loadTs("features/hub/XrdQuickAssignPopover.tsx", {
    "@radix-ui/react-popover": { Root: noop, Trigger: noop, Portal: noop, Content: noop },
    "lucide-react": lucideStub,
    "../../components/cn": { cn: (...xs) => xs.filter(Boolean).join(" ") },
    "../../components/controls": { Button: noop },
    "../../stores": { useUiStore: () => noop },
    "../echem/open": { jumpToHubSample: noop },
    "./copy": { HUB_COPY: { xrd: { roles: {} } } },
    "./store": { useHubStore: () => noop },
  });

  assert.deepEqual(mod.resolveXrdDatasetIds(7), [7]);
  assert.deepEqual(mod.resolveXrdDatasetIds(7, [3, 5, 3, 8, Number.NaN]), [3, 5, 8]);
  assert.deepEqual(mod.resolveXrdDatasetIds(undefined, []), []);
});

test("Item 19: App.tsx never intercepts Ctrl+Z inside editable inputs, contenteditable, IME, or open modals", () => {
  const emptyMod = new Proxy({}, { get: () => noop });
  const appMod = loadTs("App.tsx", {
    "lucide-react": lucideStub,
    "react-resizable-panels": emptyMod,
    "./components/TopBar": emptyMod,
    "./components/XrdSubNav": emptyMod,
    "./components/LibrarySidebar": emptyMod,
    "./components/StatusBar": emptyMod,
    "./components/Toast": emptyMod,
    "./components/ProjectSwitcher": emptyMod,
    "./features/library/RenameDialog": emptyMod,
    "./features/library/TrashDialog": emptyMod,
    "./features/library/SampleInfoDialog": emptyMod,
    "./features/plot/PlotHeader": emptyMod,
    "./features/plot/XRDChart": emptyMod,
    "./features/plot/RangeOverview": emptyMod,
    "./features/peaks/PeakDrawer": emptyMod,
    "./features/processing/Inspector": emptyMod,
    "./features/import/ImportSheet": emptyMod,
    "./features/echem/cex/session": emptyMod,
    "./features/echem/chi/session": emptyMod,
    "./features/echem/cex/CexWorkspace": emptyMod,
    "./features/hub/SampleHubWorkspace": emptyMod,
    "./features/hub/store": emptyMod,
    "./features/echem/folderWatch": emptyMod,
    "./features/compare/XrdCompareWorkspace": emptyMod,
    "./features/echem/EcArchiveDialog": emptyMod,
    "./features/echem/open": emptyMod,
    "./features/settings/CommandPalette": emptyMod,
    "./features/update/UpdateDialog": emptyMod,
    "./features/update/updateStore": emptyMod,
    "./features/settings/SettingsDialog": emptyMod,
    "./features/trend/TrendPanel": emptyMod,
    "./features/transfer/TransferDialog": emptyMod,
    "./features/sync/SyncStatusDialog": emptyMod,
    "./stores": emptyMod,
    "./components/controls": emptyMod,
    "./i18n": { t: {} },
  });

  const baseOpts = { singleXrdActive: true, activeElement: null, hasOpenModal: false };

  // Plain canvas in single XRD mode -> intercepted
  assert.equal(appMod.shouldInterceptGlobalUndo({ key: "z", ctrlKey: true }, baseOpts), true);
  assert.equal(appMod.shouldInterceptGlobalUndo({ key: "Z", metaKey: true }, baseOpts), true);

  // Input / textarea / select / contenteditable -> native undo preserved
  assert.equal(appMod.shouldInterceptGlobalUndo({ key: "z", ctrlKey: true, target: { tagName: "INPUT" } }, baseOpts), false);
  assert.equal(appMod.shouldInterceptGlobalUndo({ key: "z", ctrlKey: true, target: { tagName: "TEXTAREA" } }, baseOpts), false);
  assert.equal(appMod.shouldInterceptGlobalUndo({ key: "z", ctrlKey: true, target: { tagName: "SELECT" } }, baseOpts), false);
  assert.equal(
    appMod.shouldInterceptGlobalUndo({ key: "z", ctrlKey: true, target: { tagName: "DIV", isContentEditable: true } }, baseOpts),
    false,
  );
  // Active element is an input even if event target is a wrapper
  assert.equal(
    appMod.shouldInterceptGlobalUndo({ key: "z", ctrlKey: true, target: { tagName: "DIV" } }, { ...baseOpts, activeElement: { tagName: "INPUT" } }),
    false,
  );
  // IME composition or open modal/dialog -> never intercepted
  assert.equal(appMod.shouldInterceptGlobalUndo({ key: "z", ctrlKey: true, isComposing: true }, baseOpts), false);
  assert.equal(appMod.shouldInterceptGlobalUndo({ key: "z", ctrlKey: true }, { ...baseOpts, hasOpenModal: true }), false);
  // Outside single XRD mode -> never intercepted
  assert.equal(appMod.shouldInterceptGlobalUndo({ key: "z", ctrlKey: true }, { ...baseOpts, singleXrdActive: false }), false);
});

test("Item 19: App.tsx keeps CexWorkspace and SampleHubWorkspace mounted with hidden class toggling", () => {
  const src = readFileSync(path.join(__dirname, "../src/App.tsx"), "utf8");
  assert.match(src, /data-workspace-panel="hub"/);
  assert.match(src, /data-workspace-panel="main"/);
  assert.match(src, /data-workspace-panel="ec"/);
  assert.match(src, /hubActive \? "hidden" : "flex min-h-0 flex-1 flex-col"/);
  assert.match(src, /cexActive \? "flex min-h-0 flex-1 flex-col" : "hidden"/);
  // Never mix flex and hidden attribute directly
  assert.doesNotMatch(src, /<div hidden=\{!cexActive\} className="[^"]*\bflex\b/);
});

test("Item 19: cross-workspace return context round-trips EC overview <-> Hub inbox and Hub <-> XRD/EC", async () => {
  const { t } = loadTs("i18n/zh.ts");
  const windowStub = { setTimeout: () => 1, clearTimeout: () => {} };
  const stores = loadTs("stores/index.ts", {
    "../services/engine": {
      engineCommand: async (cmd) => (
        cmd === "datasets.curve"
          ? { ok: true, data: { x: [10, 20], y: [1, 2] } }
          : { ok: true, data: { curve: { x: [10, 20], y: [1, 2] }, peaks: [], pipeline: {}, peaksStored: true, smoothingAffectsMetrics: false } }
      ),
      DISPLAY_MAX_POINTS: 100,
    },
    "../services/figure": loadTs("services/figure.ts", {}, { window: windowStub }),
    "../services/coords": loadTs("services/coords.ts", {}, { window: windowStub }),
    "../i18n": { t },
  }, { window: windowStub });

  const hubCalls = [];
  const openMod = loadTs("features/echem/open.ts", {
    "../../services/engine": { engineCommand: async () => ({ ok: true, data: {} }) },
    "../../stores": stores,
    "../../stores/loadingToast": { withLoadingToast: async (_t, _s, fn) => fn() },
    "../hub/store": {
      useHubStore: {
        getState: () => ({
          openInbox: (...args) => hubCalls.push({ fn: "openInbox", args }),
          openSample: (...args) => hubCalls.push({ fn: "openSample", args }),
        }),
      },
    },
    "./cex/session": {
      openCexFiles: async () => ["doc1"],
      useCexSession: { getState: () => ({ documents: [], active: null, comparing: false }) },
    },
    "./chi/session": {
      openChiFiles: async () => [],
      useChiSession: { getState: () => ({ documents: [], active: null, comparing: false }) },
    },
    "./chi/model": { errorText: String },
    "./EcArchiveDialog": {
      cexArchiveItem: (x) => x,
      chiArchiveItem: (x) => x,
      useEcArchive: { getState: () => ({ open() {} }) },
    },
    "./recent": { lastEcDir: () => null, rememberEcFiles() {} },
  });

  // EC overview -> Hub inbox writes return context, then returnFromWorkspace goes back and clears context
  stores.useSelectionStore.getState().selectOverview({ rootId: 1, scopeKey: "batchA", scopeName: "batchA", version: 2 });
  openMod.jumpToHubInbox("ec", { rootId: 1, scopeKey: "batchA", scopeName: "batchA" });
  assert.equal(stores.useSelectionStore.getState().activeWorkspace, "hub");
  assert.deepEqual(stores.useSelectionStore.getState().workspaceReturnContext, {
    fromWorkspace: "ec",
    label: "返回性能总览 · batchA",
    rootId: 1,
    scopeKey: "batchA",
    ecSubView: "overview",
  });

  assert.equal(openMod.returnFromWorkspace(), true);
  assert.equal(stores.useSelectionStore.getState().activeWorkspace, "ec");
  assert.equal(stores.useSelectionStore.getState().ecDocKind, "overview");
  assert.equal(stores.useSelectionStore.getState().workspaceReturnContext, null);

  // Hub -> GITT EC file writes hub return context and records GITT hint path
  stores.useSelectionStore.getState().selectHub();
  await openMod.openEcFromHub({
    path: "D:\\data\\sample_01.cex",
    kind: "cex",
    role: "gitt",
    sampleId: 42,
    sampleName: "Nb-1",
  });
  assert.equal(openMod.isGittHintPath("d:/data/sample_01.cex"), true);
  assert.deepEqual(stores.useSelectionStore.getState().workspaceReturnContext, {
    fromWorkspace: "hub",
    label: "返回样品 · Nb-1",
    sampleId: 42,
    hubTab: "archive",
  });
  assert.equal(openMod.returnFromWorkspace(), true);
  assert.equal(stores.useSelectionStore.getState().activeWorkspace, "hub");
  assert.equal(stores.useSelectionStore.getState().workspaceReturnContext, null);

  // Hub -> XRD dataset writes hub return context
  stores.useSelectionStore.getState().selectHub();
  openMod.openXrdFromHub(88, { sampleId: 7, sampleName: "AM-2" });
  assert.equal(stores.useSelectionStore.getState().activeWorkspace, "xrd");
  assert.equal(stores.useSelectionStore.getState().datasetId, 88);
  assert.deepEqual(stores.useSelectionStore.getState().workspaceReturnContext, {
    fromWorkspace: "hub",
    label: "返回样品 · AM-2",
    sampleId: 7,
    hubTab: "archive",
  });

  await new Promise((resolve) => setImmediate(resolve));
  assert.ok(hubCalls.some((c) => c.fn === "openInbox" && c.args[0] === "ec"));
  assert.ok(hubCalls.some((c) => c.fn === "openSample" && c.args[0] === 42));
});

test("Item 19: overview store persists split prefs & density per scope and clears only specified selected IDs", () => {
  const storageMap = new Map();
  const storageStub = {
    getItem: (k) => (storageMap.has(k) ? storageMap.get(k) : null),
    setItem: (k, v) => storageMap.set(k, v),
  };
  const { t } = loadTs("i18n/zh.ts");
  const model = loadTs("features/echem/overview/model.ts", { "../../../i18n": { t } });
  const { useOverviewStore, overviewScopePrefKey } = loadTs(
    "features/echem/overview/store.ts",
    {
      "../../../services/engine": {
        ecOverviewPrewarm: async () => null,
        ecOverviewList: async () => ({ ok: true, data: { items: [], version: 1, next: null } }),
        ecOverviewBatch: async () => ({ ok: true, data: { items: [], version: 1, stale: false } }),
        ecReplicateMetaLoad: async () => ({ ok: true, data: {} }),
        engineCommand: async () => ({ ok: true, data: {} }),
      },
      "./model": model,
    },
    { localStorage: storageStub },
  );

  const key = overviewScopePrefKey({ rootId: 3, scopeKey: "subA" });
  assert.equal(key, "3:subA");
  useOverviewStore.getState().setSplitPref(key, { percentage: 28, collapsed: true });
  useOverviewStore.getState().setTableDensity("comfortable");
  useOverviewStore.getState().setRepMetric("voltageDecayMv");
  assert.deepEqual(useOverviewStore.getState().splitByScope[key], { percentage: 28, collapsed: true });
  assert.equal(useOverviewStore.getState().tableDensity, "comfortable");
  assert.equal(useOverviewStore.getState().repMetric, "voltageDecayMv");

  // clearSelectedIds only drops processed rows, leaving untouched selections checked
  useOverviewStore.getState().setSelectedForIds([1, 2, 3, 4], true);
  useOverviewStore.getState().clearSelectedIds([2, 4]);
  assert.deepEqual([...useOverviewStore.getState().selectedIds].sort(), [1, 3]);
});

test("Item 19: StatusBar on hub shows selection count only in inbox tab and latest undo instead of repeating scheme/sample totals", () => {
  let hubState = { viewTab: "inbox", selectedItemKeys: ["ec:a", "ec:b"], undoStack: [{ message: "已把 2 份数据归入「Nb-1」" }] };
  const { StatusBar } = loadTs("components/StatusBar.tsx", {
    "../stores": {
      useAnalysisStore: (fn) => fn({ curve: null, status: "idle", editError: null, peaksDirty: false }),
      usePlotStore: (fn) => fn({ crosshair: false, cursor: null, xView: "two_theta" }),
      useSelectionStore: (fn) => fn({ activeWorkspace: "hub", cexActive: false, xrdCompareActive: false, ecDocKind: "overview" }),
    },
    "../features/compare/xrdCompareStore": { useXrdCompareStore: (fn) => fn({ items: [], mode: "overlay" }) },
    "../features/hub/store": {
      useHubStore: (fn) => fn({ ...hubState, undoLatest: async () => {} }),
    },
    "../features/hub/copy": { HUB_COPY: { title: "总样品库" } },
    "../services/coords": { formatAxisReadout: String },
    "../i18n": { t: { workspace: { xrd: "XRD", xrdCompare: "叠加对比" }, status: {} } },
  });

  const inboxText = JSON.stringify(StatusBar());
  assert.match(inboxText, /已选 2 份/);
  assert.match(inboxText, /最近：/);
  assert.match(inboxText, /撤销/);
  assert.doesNotMatch(inboxText, /个方案/);
  assert.doesNotMatch(inboxText, /个样品/);

  // M5: switching to archive tab must not leak inbox selection count
  hubState = { ...hubState, viewTab: "archive" };
  const archiveText = JSON.stringify(StatusBar());
  assert.doesNotMatch(archiveText, /已选 2 份/);
  assert.match(archiveText, /总样品库 · 就绪/);
});

test("Item 19 audit fixes: B1 return button visible in overview mode, B2 no store update inside state updater, M2 chartResizeObserver reused", () => {
  // B1: CexWorkspace must render return button even when showingOverview is true
  const cexSrc = readFileSync(path.join(__dirname, "../src/features/echem/cex/CexWorkspace.tsx"), "utf8");
  assert.match(cexSrc, /workspaceReturnContext && workspaceReturnContext\.fromWorkspace === "hub" && \(/);
  assert.doesNotMatch(cexSrc, /workspaceReturnContext\.fromWorkspace === "hub" && !showingOverview/);

  // B2: OverviewChart must never call setStoredChartMetrics inside setState updater functions
  const chartSrc = readFileSync(path.join(__dirname, "../src/features/echem/overview/Chart.tsx"), "utf8");
  assert.doesNotMatch(chartSrc, /setBarMetricState\(\(prev\)/);
  assert.doesNotMatch(chartSrc, /setXMetricState\(\(prev\)/);
  assert.doesNotMatch(chartSrc, /setYMetricState\(\(prev\)/);
  assert.match(chartSrc, /setStoredChartMetrics\(patch\)/);

  // M2: XrdCompareChart must reuse chartResizeObserver and chartInitOptions instead of bare ResizeObserver
  const compareSrc = readFileSync(path.join(__dirname, "../src/features/compare/XrdCompareChart.tsx"), "utf8");
  assert.doesNotMatch(compareSrc, /new ResizeObserver\(/);
  assert.match(compareSrc, /chartResizeObserver\(/);
  assert.match(compareSrc, /chartInitOptions\(el\)/);
});

test("Item 19 audit fixes: M1 explicit inboxError in hub store & InboxWorkspace, M3 mass update refreshes loaded hub", async () => {
  // M1 source assertions
  const inboxSrc = readFileSync(path.join(__dirname, "../src/features/hub/inbox/InboxWorkspace.tsx"), "utf8");
  assert.doesNotMatch(inboxSrc, /next\.inbox === previous\.inbox/);
  assert.match(inboxSrc, /!!s\.inboxError/);

  // M1 behavioral test on real hub store
  let inboxFail = true;
  const hubMod = loadTs("features/hub/store.ts", {
    "../../services/hubApi": new Proxy({}, {
      get: (_, cmd) => async () => {
        if (cmd === "hubInboxLoad") {
          return inboxFail
            ? { ok: false, error: "模拟收件箱读取失败" }
            : { ok: true, data: { rootId: 1, rootPath: "D:/x", rootVersion: 1, ecItems: [], ecClusters: [], xrdItems: [], prescreen: { noDischargeKeys: [], deadCellKeys: [], snapshotDupKeys: [] }, counts: { ecPhysicalPending: 0, ecShaDupSkipped: 0, ecPending: 0, ecLinked: 0, ecIgnored: 0, ecNoDischargePending: 0, ecDeadPending: 0, ecSnapshotDupPending: 0, ecSnapshotDupAllPending: 0, ecValidPending: 0, xrdPending: 0, xrdLinked: 0, xrdIgnored: 0 } } };
        }
        return { ok: true, data: { rootId: 1, rootKey: "r1", schemes: [], samples: [], refs: [], xrdLinks: [], ecLinks: [], ignores: [], xrdTagsByDatasetId: {}, resolvedEcByFileId: {}, migratedLegacyGroupCount: 0 } };
      },
    }),
    "../echem/folderWatch": { useEcFolderWatchStore: { getState: () => ({ root: { id: 1 } }) } },
    "../../stores": {
      useSelectionStore: { getState: () => ({ bumpHubRevision() {} }) },
      useUiStore: { getState: () => ({ showToast() {} }) },
    },
    "./copy": { HUB_COPY: { inbox: { prescreen: { ignoredToast: String }, assignedToast: String, restoredToast: String, undoneToast: "" } } },
  });

  await hubMod.useHubStore.getState().loadInbox(1, "");
  assert.equal(hubMod.useHubStore.getState().inboxError, "模拟收件箱读取失败");
  inboxFail = false;
  await hubMod.useHubStore.getState().loadInbox(1, "");
  assert.equal(hubMod.useHubStore.getState().inboxError, null);

  // openInbox clears previous error immediately and marks inboxLoading=true without flashing failure
  hubMod.useHubStore.setState({ inboxError: "旧错误", error: "旧加载错误" });
  hubMod.useHubStore.getState().openInbox("ec", "pending", { rootId: 1, scopeKey: "" });
  assert.equal(hubMod.useHubStore.getState().inboxError, null);
  assert.equal(hubMod.useHubStore.getState().error, null);
  assert.equal(hubMod.useHubStore.getState().inboxLoading, true);
  await new Promise((r) => setImmediate(r));

  // M3 behavioral test: notifyCexMassUpdated refreshes hub when loaded=true
  let hubReloadCalls = 0;
  let bumped = 0;
  const sessionMod = loadTs("features/echem/cex/session.ts", {
    "../tabs": { rememberDocument: (d, a) => ({ documents: d, active: a }) },
    "./cache": { invalidateCexCache() {} },
    "../../../stores": {
      useProjectStore: { getState: () => ({ samples: [], setCurrentProject() {} }) },
      useSelectionStore: { getState: () => ({ bumpHubRevision: () => { bumped += 1; } }) },
      useUiStore: { getState: () => ({ showToast() {} }) },
    },
    "../../../stores/loadingToast": { beginLoadingToast: () => ({ update() {}, finish() {} }) },
    "../chi/session": { useChiSession: { getState: () => ({ active: null }) } },
    "./model": { cexCommand: async () => ({}), errorText: String },
    "../overview/store": { useOverviewStore: { getState: () => ({ target: null }), setState() {} } },
    "../../hub/store": {
      useHubStore: {
        getState: () => ({ loaded: true, loadHub: async () => { hubReloadCalls += 1; } }),
      },
    },
  });
  sessionMod.notifyCexMassUpdated();
  await new Promise((r) => setImmediate(r));
  assert.equal(bumped, 1);
  assert.equal(hubReloadCalls, 1);
});
