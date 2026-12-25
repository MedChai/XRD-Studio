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
const emptyMod = new Proxy({}, { get: () => noop });

test("Item 20: overview detail bulk capsule dock actions, dedup copy, and compact fallback threshold", () => {
  const copyMod = loadTs("features/echem/overview/copy.ts");
  assert.equal(copyMod.overviewItem17Copy.bulkSelectedCompact(3, 3), "已选 3 行");
  assert.equal(copyMod.overviewItem17Copy.bulkSelectedCompact(5, 3), "已选 5 行 · 去重 3 份");

  const panelMod = loadTs("features/echem/overview/Panel.tsx", {
    "@radix-ui/react-popover": emptyMod,
    "react-resizable-panels": emptyMod,
    "lucide-react": lucideStub,
    "../../../components/CapsuleIsland": emptyMod,
    "../../../components/cn": { cn: (...xs) => xs.filter(Boolean).join(" ") },
    "../../../components/controls": emptyMod,
    "../../../components/FloatingCapsuleDock": emptyMod,
    "../../../components/Toast": { suppressGlobalToast: () => () => {}, clearGlobalToastSuppression: () => {} },
    "../../../services/engine": emptyMod,
    "../../../stores": emptyMod,
    "../../hub/store": emptyMod,
    "../cex/session": emptyMod,
    "../chi/session": emptyMod,
    "../folderWatch": emptyMod,
    "../../../i18n": { t: { ecOverview: {} } },
    "../open": emptyMod,
    "./Controls": emptyMod,
    "./copy": copyMod,
    "./ExclusionBinDialog": { BULK_EXCLUDE_QUICK_REASONS: ["短路/漏液", "容量异常", "接触不良", "测试中断"], ExclusionBinDialog: noop },
    "./ScopePickerPopover": emptyMod,
    "./scopeStorage": emptyMod,
    "./QuickAssignPopover": emptyMod,
    "./Toolbar": emptyMod,
    "./Chart": emptyMod,
    "./ReplicateControls": emptyMod,
    "./ReplicateTable": emptyMod,
    "./replicates": emptyMod,
    "./columns": emptyMod,
    "./model": emptyMod,
    "./store": emptyMod,
  });

  // CEX shows all actions including exclude; CV and EIS hide assign/ignore but keep exclude
  assert.deepEqual(panelMod.resolveOverviewBulkActions("cex"), {
    assign: true,
    exclude: true,
    compare: true,
    exportSelected: true,
    ignore: true,
    clear: true,
  });
  assert.deepEqual(panelMod.resolveOverviewBulkActions("CV"), {
    assign: false,
    exclude: true,
    compare: true,
    exportSelected: true,
    ignore: false,
    clear: true,
  });
  assert.deepEqual(panelMod.resolveOverviewBulkActions("EIS"), {
    assign: false,
    exclude: true,
    compare: true,
    exportSelected: true,
    ignore: false,
    clear: true,
  });

  // Height fallback below 150px
  assert.equal(panelMod.OVERVIEW_COMPACT_FALLBACK_HEIGHT, 150);
  assert.equal(panelMod.shouldUseOverviewCompactFallback(null), false);
  assert.equal(panelMod.shouldUseOverviewCompactFallback(0), false);
  assert.equal(panelMod.shouldUseOverviewCompactFallback(149), true);
  assert.equal(panelMod.shouldUseOverviewCompactFallback(100), true);
  assert.equal(panelMod.shouldUseOverviewCompactFallback(150), false);
  assert.equal(panelMod.shouldUseOverviewCompactFallback(280), false);

  // Structural verification: dock anchored outside scrollRef, safe bottom padding, inline feedback + toast suppression
  const panelSrc = readFileSync(path.join(__dirname, "../src/features/echem/overview/Panel.tsx"), "utf8");
  assert.match(panelSrc, /<FloatingCapsuleDock[\s\S]*position="bottom"[\s\S]*align="center"/);
  assert.match(panelSrc, /data-overview-bulk-dock="true"/);
  assert.match(panelSrc, /data-overview-bulk-fallback="true"/);
  assert.match(panelSrc, /Math\.max\(64, bulkDockHeight \+ 24\)/);
  assert.match(panelSrc, /suppressGlobalToast\(OVERVIEW_BULK_TOAST_SOURCE/);
  assert.match(panelSrc, /side="top"/);
  assert.match(panelSrc, /handleExport\(fmt, true\)/);

  const quickAssignSrc = readFileSync(
    path.join(__dirname, "../src/features/echem/overview/QuickAssignPopover.tsx"),
    "utf8",
  );
  assert.match(quickAssignSrc, /onFeedback/);
  assert.match(quickAssignSrc, /side=\{side\}/);
});

test("Item 20: ReplicateTable unlinked dock gating, mode isolation, and stats-only exclusion semantics", () => {
  const repMod = loadTs("features/echem/overview/ReplicateTable.tsx", {
    "react-dom": { createPortal: (node) => node },
    "@radix-ui/react-popover": emptyMod,
    "lucide-react": lucideStub,
    "../../../components/CapsuleIsland": emptyMod,
    "../../../components/cn": { cn: (...xs) => xs.filter(Boolean).join(" ") },
    "../../../components/controls": emptyMod,
    "../../../components/FloatingCapsuleDock": emptyMod,
    "../../../components/Toast": { suppressGlobalToast: () => () => {}, clearGlobalToastSuppression: () => {} },
    "../../../stores": emptyMod,
    "../../hub/store": emptyMod,
    "../open": emptyMod,
    "./copy": { overviewItem17Copy: {} },
    "./model": { formatNum: String, isCexSummary: () => false },
    "./QuickAssignPopover": emptyMod,
    "./replicates": { formatMeanSd: () => "", readCexMetric: () => null, REPLICATE_TABLE_METRICS: [] },
    "./ReplicateControls": emptyMod,
    "./store": emptyMod,
  });

  // Collapsed unlinked section hides dock even with lingering selection
  assert.equal(
    repMod.shouldShowReplicateUnlinkedDock({ showUnlinked: false, selectedCount: 2, hasFeedback: false }),
    false,
  );
  // Expanded but no selection hides dock
  assert.equal(
    repMod.shouldShowReplicateUnlinkedDock({ showUnlinked: true, selectedCount: 0, hasFeedback: false }),
    false,
  );
  // Expanded + selection shows dock
  assert.equal(
    repMod.shouldShowReplicateUnlinkedDock({ showUnlinked: true, selectedCount: 3, hasFeedback: false }),
    true,
  );
  // Brief inline feedback keeps dock visible
  assert.equal(
    repMod.shouldShowReplicateUnlinkedDock({ showUnlinked: false, selectedCount: 0, hasFeedback: true }),
    true,
  );
  // Compact fallback disables floating dock
  assert.equal(
    repMod.shouldShowReplicateUnlinkedDock({ showUnlinked: true, selectedCount: 2, hasFeedback: false, compactFallback: true }),
    false,
  );

  const repSrc = readFileSync(path.join(__dirname, "../src/features/echem/overview/ReplicateTable.tsx"), "utf8");
  assert.match(repSrc, /data-replicate-unlinked-dock="true"/);
  assert.match(repSrc, /suppressGlobalToast\(UNLINKED_TOAST_SOURCE/);
  assert.match(repSrc, /excludeStatsOnlyTip/);
  assert.match(repSrc, /unlinkedSelectedIds/);
  assert.doesNotMatch(repSrc, /useOverviewStore\(\(s\) => s\.selectedIds\)/);
  assert.match(repSrc, /useOverviewStore\(\(s\) => s\.target\)/);

  const panelSrc = readFileSync(path.join(__dirname, "../src/features/echem/overview/Panel.tsx"), "utf8");
  assert.match(panelSrc, /const showDetailBulkDock =\s*Boolean\(target\)\s*&&\s*!isReplicateMode/);
  assert.match(panelSrc, /const showHeaderBulkFallback =\s*Boolean\(target\)\s*&&\s*!isReplicateMode/);
});

test("Item 20: LibrarySidebar multi-select dock threshold, visibility reconciliation, and narrow collapse", () => {
  const sidebarMod = loadTs("components/LibrarySidebar.tsx", {
    "react-dom": { createPortal: (node) => node },
    "@radix-ui/react-popover": emptyMod,
    "@radix-ui/react-dialog": emptyMod,
    "lucide-react": lucideStub,
    "../stores": emptyMod,
    "./CapsuleIsland": emptyMod,
    "./cn": { cn: (...xs) => xs.filter(Boolean).join(" ") },
    "./FloatingCapsuleDock": emptyMod,
    "../features/library/TrashDialog": emptyMod,
    "../features/echem/EcFolderSidebar": emptyMod,
    "../features/echem/open": emptyMod,
    "../features/hub/XrdQuickAssignPopover": emptyMod,
    "../features/hub/store": emptyMod,
    "./RowContextMenu": emptyMod,
    "./controls": emptyMod,
    "../services/engine": emptyMod,
    "../i18n": { t: { library: {}, import: {} } },
  });

  // Visible >= 2 threshold
  assert.equal(sidebarMod.shouldShowXrdMultiDock(0), false);
  assert.equal(sidebarMod.shouldShowXrdMultiDock(1), false);
  assert.equal(sidebarMod.shouldShowXrdMultiDock(2), true);
  assert.equal(sidebarMod.shouldShowXrdMultiDock(6), true);

  // Filter out hidden datasets after search/collapse while deduplicating and preserving order
  assert.deepEqual(
    sidebarMod.reconcileVisibleSelection([10, 20, 30, 20, 40], [30, 10, 50]),
    [10, 30],
  );
  assert.deepEqual(sidebarMod.reconcileVisibleSelection([99], [1, 2, 3]), []);

  // Narrow sidebar (< 210px) collapses into 操作 ▾
  assert.equal(sidebarMod.XRD_SIDEBAR_NARROW_WIDTH, 210);
  assert.equal(sidebarMod.isNarrowXrdSidebar(180), true);
  assert.equal(sidebarMod.isNarrowXrdSidebar(209), true);
  assert.equal(sidebarMod.isNarrowXrdSidebar(210), false);
  assert.equal(sidebarMod.isNarrowXrdSidebar(260), false);
  assert.equal(sidebarMod.isNarrowXrdSidebar(null), false);

  const src = readFileSync(path.join(__dirname, "../src/components/LibrarySidebar.tsx"), "utf8");
  assert.match(src, /data-xrd-multi-dock="true"/);
  assert.match(src, /data-xrd-multi-narrow="true"/);
  assert.match(src, /data-xrd-compare-confirm="true"/);
  assert.match(src, /collapsedProjects/);
  assert.match(src, /进入叠加对比/);
  assert.match(src, /归入总样品库/);
  assert.match(src, /追加到现有对比/);
  assert.match(src, /替换为所选/);
  assert.match(src, /openXrdCompareWithSelection/);
  assert.match(src, /Math\.max\(64, xrdDockHeight \+ 20\)/);
});

test("Item 20: xrdCompareStore openWithSelectedDatasets strictly isolates selection, confirms append/replace, and rejects >12 without truncating", async () => {
  const defaultPipeline = {
    crop: { enabled: false, min: 0, max: 90 },
    background: { enabled: false, method: "asls", smoothness: 1e5, asymmetry: 0.01, order: 4 },
    smoothing: { enabled: false, window_length: 11, polyorder: 3 },
    normalization: { enabled: false, mode: "max" },
    peaks: { enabled: true },
  };
  const loadedIds = [];
  const toasts = [];
  const compareMod = loadTs("features/compare/xrdCompareStore.ts", {
    "../../services/engine": {
      DISPLAY_MAX_POINTS: 500,
      engineCommand: async (cmd, payload) => {
        if (cmd === "analysis.state") {
          loadedIds.push(payload.dataset_id);
          return {
            ok: true,
            data: { curve: { x: [10, 20], y: [1, 2] }, peaks: [], pipeline: defaultPipeline },
          };
        }
        return { ok: true, data: {} };
      },
    },
    "../../stores": {
      DEFAULT_PIPELINE: defaultPipeline,
      useAnalysisStore: {
        getState: () => ({
          loadedDatasetId: 999, // MUST NOT leak into empty compare selection
          pipeline: {},
          status: "idle",
        }),
      },
      usePlotStore: {
        getState: () => ({
          xView: "d",
          compareCurves: [{ datasetId: 888, name: "未选参考", color: "#ff0000" }], // MUST NOT leak
        }),
      },
      useProjectStore: {
        getState: () => ({
          samples: [
            {
              id: 1,
              name: "S1",
              datasets: Array.from({ length: 20 }, (_, i) => ({ id: i + 1, name: `P${i + 1}` })),
              batches: [],
            },
          ],
        }),
      },
      useUiStore: {
        getState: () => ({
          showToast: (kind, text) => toasts.push({ kind, text }),
        }),
      },
    },
  });

  // Normalize deduplicates and preserves order
  assert.deepEqual(compareMod.normalizeSelectedDatasetIds([5, 2, 5, Number.NaN, 9, 2]), [5, 2, 9]);

  // Empty compare list loads ONLY selected datasets (never 999 or 888)
  const r1 = await compareMod.useXrdCompareStore.getState().openWithSelectedDatasets([5, 2, 5, 9]);
  assert.equal(r1.status, "ok");
  assert.equal(r1.mode, "replace");
  assert.deepEqual(r1.addedIds, [5, 2, 9]);
  assert.deepEqual(
    compareMod.useXrdCompareStore.getState().items.map((it) => it.datasetId),
    [5, 2, 9],
  );
  assert.equal(compareMod.useXrdCompareStore.getState().xView, "d");
  assert.deepEqual(loadedIds.sort((a, b) => a - b), [2, 5, 9]);

  // Existing compare list with no mode returns needs_confirm and leaves items untouched
  const rConfirm = await compareMod.useXrdCompareStore.getState().openWithSelectedDatasets([4, 7]);
  assert.equal(rConfirm.status, "needs_confirm");
  assert.equal(rConfirm.existingCount, 3);
  assert.equal(rConfirm.remainingCapacity, 9);
  assert.deepEqual(
    compareMod.useXrdCompareStore.getState().items.map((it) => it.datasetId),
    [5, 2, 9],
  );

  // Append adds only new IDs and skips existing duplicates
  const rAppend = await compareMod.useXrdCompareStore.getState().openWithSelectedDatasets([2, 4, 7], "append");
  assert.equal(rAppend.status, "ok");
  assert.equal(rAppend.mode, "append");
  assert.deepEqual(rAppend.addedIds, [4, 7]);
  assert.deepEqual(rAppend.skippedIds, [2]);
  assert.deepEqual(
    compareMod.useXrdCompareStore.getState().items.map((it) => it.datasetId),
    [5, 2, 9, 4, 7],
  );

  // Append overflow (>12 total) rejects without truncating or mutating
  const rAppendOverflow = await compareMod.useXrdCompareStore
    .getState()
    .openWithSelectedDatasets([1, 3, 6, 8, 10, 11, 12, 13], "append");
  assert.equal(rAppendOverflow.status, "overflow");
  assert.equal(rAppendOverflow.remainingCapacity, 7);
  assert.match(rAppendOverflow.message, /最多还能追加 7 条/);
  assert.deepEqual(
    compareMod.useXrdCompareStore.getState().items.map((it) => it.datasetId),
    [5, 2, 9, 4, 7],
  );

  // Replace overflow (>12) rejects without truncating or clearing existing curves
  const rReplaceOverflow = await compareMod.useXrdCompareStore
    .getState()
    .openWithSelectedDatasets([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13], "replace");
  assert.equal(rReplaceOverflow.status, "overflow");
  assert.match(rReplaceOverflow.message, /最多同时支持 12 条/);
  assert.deepEqual(
    compareMod.useXrdCompareStore.getState().items.map((it) => it.datasetId),
    [5, 2, 9, 4, 7],
  );

  // Explicit replace swaps cleanly
  const rReplace = await compareMod.useXrdCompareStore.getState().openWithSelectedDatasets([11, 12], "replace");
  assert.equal(rReplace.status, "ok");
  assert.equal(rReplace.mode, "replace");
  assert.deepEqual(
    compareMod.useXrdCompareStore.getState().items.map((it) => it.datasetId),
    [11, 12],
  );
  assert.equal(toasts.length, 0);
});

test("Item 20: openXrdCompareWithSelection switches workspace only on ok status", async () => {
  let switched = 0;
  let mockStatus = "needs_confirm";
  const openMod = loadTs("features/echem/open.ts", {
    "../../services/engine": { engineCommand: async () => ({ ok: true, data: {} }) },
    "../../stores": {
      useUiStore: { getState: () => ({ setLibraryView() {}, showToast() {} }) },
      useSelectionStore: {
        getState: () => ({
          activeWorkspace: "xrd",
          selectXrdCompare: () => { switched += 1; },
        }),
      },
      useAnalysisStore: { getState: () => ({ loadedDatasetId: null }) },
    },
    "../../stores/loadingToast": { withLoadingToast: async (_t, _s, fn) => fn() },
    "../compare/xrdCompareStore": {
      useXrdCompareStore: {
        getState: () => ({
          openWithSelectedDatasets: async (ids, mode) => ({
            status: mockStatus,
            mode,
            requestedIds: ids,
            addedIds: mockStatus === "ok" ? ids : [],
            skippedIds: [],
            existingCount: 0,
            remainingCapacity: 12,
            message: "",
          }),
        }),
      },
    },
    "./cex/session": emptyMod,
    "./chi/session": emptyMod,
    "./chi/model": { errorText: String },
    "./EcArchiveDialog": emptyMod,
    "./recent": emptyMod,
  });

  const r1 = await openMod.openXrdCompareWithSelection([1, 2]);
  assert.equal(r1.status, "needs_confirm");
  assert.equal(switched, 0);

  mockStatus = "overflow";
  const r2 = await openMod.openXrdCompareWithSelection([1, 2], "append");
  assert.equal(r2.status, "overflow");
  assert.equal(switched, 0);

  mockStatus = "ok";
  const r3 = await openMod.openXrdCompareWithSelection([1, 2], "replace");
  assert.equal(r3.status, "ok");
  assert.equal(switched, 1);
});

test("Item 20 B1: Panel.tsx keeps hook count identical across target null -> nonNull transitions", () => {
  const React = require("react");
  const { renderToStaticMarkup } = require("react-dom/server");
  const overviewStoreState = {
    rows: [], tab: "cex", folderFilter: "", search: "", groupByFolder: false,
    collapsedFolders: new Set(), sort: null, selectedIds: new Set(), focus: null,
    locate() {}, tableRate: "", chartRate: "", hideErrors: false, minCycles: 0,
    changeFilter: "all", timeField: "mtime", timePreset: "all", timeFrom: "", timeTo: "",
    programTypeFilter: "all", terminalStatusFilter: "all", hideMissingMass: false,
    warningsOnly: false, includeExcluded: false, isolateProgramInReplicate: false,
    splitReplicateByRate: false, rateBucketMode: "planned_c", hubSchemeFilter: "all",
    hubSampleFilter: "all", hideNoDischarge: false, hideDeadCells: false,
    collapseSnapshotDups: true, viewMode: "cell", tableDensity: "compact",
    splitByScope: {}, setTableDensity() {}, setSplitPref() {}, clearSelectedIds() {},
    replicateMeta: {}, hubContext: { schemes: [], samples: [], refs: [] },
    unlinkedCount: { totalPendingEcCount: 0, validPendingEcCount: 0, ignoredEcCount: 0 },
    options: { baseCycle: 1, baseCycleOverrides: {}, cutoffCycle: null, rateTolerancePct: 5 },
    loadingList: false, loadingBatch: false, batchPhase: "", batchDone: 0, batchTotal: 0,
    batchCached: 0, batchParsed: 0, batchFailed: 0, batchCurrentFile: "", batchEtaSeconds: null,
    stale: false, error: null, cancelled: false, snapshotVersion: 1,
    target: null, loadedTargetKey: "", hasLoaded: false,
    setTab() {}, toggleFolderCollapsed() {}, toggleSort() {}, toggleSelected() {},
    setSelectedForIds() {}, setHighlightedId() {}, adjustBase() {}, annotateCells() {},
    focusBucket() {}, setViewMode() {}, loadTarget: async () => {},
    loadHubContext: async () => {}, loadUnlinkedCount: async () => {},
    cancelLoading() {}, dismissCancelled() {}, resetCondition() {},
  };
  const makeStore = (s) => Object.assign((fn) => (fn ? fn(s) : s), { getState: () => s, setState() {} });
  const panelMod = loadTs("features/echem/overview/Panel.tsx", {
    "@radix-ui/react-popover": {
      Root: ({ children }) => React.createElement(React.Fragment, null, children),
      Trigger: ({ children }) => React.createElement(React.Fragment, null, children),
      Portal: ({ children }) => React.createElement(React.Fragment, null, children),
      Content: ({ children }) => React.createElement("div", null, children),
      Close: ({ children }) => React.createElement(React.Fragment, null, children),
    },
    "react-resizable-panels": {
      Group: ({ children }) => React.createElement("div", null, children),
      Panel: ({ children }) => React.createElement("div", null, children),
      Separator: () => null,
      usePanelRef: () => React.useRef(null),
    },
    "lucide-react": lucideStub,
    "../../../components/CapsuleIsland": {
      CapsuleButton: ({ children }) => React.createElement("button", null, children),
      CapsuleDivider: () => null,
      CapsuleIsland: ({ children }) => React.createElement("div", null, children),
    },
    "../../../components/cn": { cn: (...xs) => xs.filter(Boolean).join(" ") },
    "../../../components/controls": {
      Button: ({ children }) => React.createElement("button", null, children),
      Segmented: () => null,
    },
    "../../../components/FloatingCapsuleDock": { FloatingCapsuleDock: () => null },
    "../../../components/Toast": { suppressGlobalToast: () => () => {}, clearGlobalToastSuppression: () => {} },
    "../../../services/engine": { ecOverviewExport: async () => ({ ok: true, data: {} }), ecReplicateExport: async () => ({ ok: true, data: {} }) },
    "../../../stores": {
      useSelectionStore: makeStore({ activeWorkspace: "ec", ecDocKind: "overview", hubRevision: 0, selectOverview() {} }),
      useUiStore: makeStore({ showToast() {} }),
    },
    "../../hub/store": { useHubStore: makeStore({ ignoreEcByFileIds: async () => null }) },
    "../cex/session": emptyMod,
    "../chi/session": emptyMod,
    "../folderWatch": { useEcFolderWatch: () => ({ root: null, task: null, refreshAndWait: async () => null, cancel: async () => {} }), scanInProgress: () => false },
    "../../../i18n": { t: { ecOverview: { title: "总览", tabs: { cex: "CEX", CV: "CV", EIS: "EIS" }, compare: "对比", compareHint: "", exportMenu: "导出", refresh: "刷新", rescan: "重扫", views: "视图", custom: "自定义", presets: "预设", columnGroups: "列组", defaults: "默认", selectAll: "全选", clear: "清空", noStages: "", expandChart: "展开图" } } },
    "../open": { jumpToHubInbox: noop },
    "./Controls": { CycleEditor: noop, MenuSection: ({ children }) => React.createElement("div", null, children), OverviewMenu: ({ children }) => React.createElement("div", null, children), RateSelect: noop },
    "./copy": loadTs("features/echem/overview/copy.ts"),
    "./ExclusionBinDialog": { BULK_EXCLUDE_QUICK_REASONS: ["短路/漏液", "容量异常", "接触不良", "测试中断"], ExclusionBinDialog: () => null },
    "./ScopePickerPopover": { ScopePickerPopover: ({ target }) => React.createElement("button", null, target?.scopeName || "整个总文件夹") },
    "./scopeStorage": { readSavedCustomScope: () => null, saveCustomScope() {}, clearSavedCustomScope() {} },
    "./QuickAssignPopover": { OverviewQuickAssignPopover: noop, summarizeIgnoreResult: () => "" },
    "./Toolbar": { OverviewToolbar: ({ children }) => React.createElement("div", null, children) },
    "./Chart": { OverviewChart: () => null },
    "./ReplicateControls": { CellMetaPopover: noop, ReplicateGroupManageMenu: noop },
    "./ReplicateTable": { ReplicateTable: () => null },
    "./replicates": { buildReplicateExportPayload: () => ({}), computeReplicateStats: () => null, isRowExcluded: () => false },
    "./columns": {
      columnHeader: (c) => c.label,
      detectActivePreset: () => null,
      formatActivationSummary: () => "",
      getColumnGroups: () => [],
      getColumnPresets: () => [],
      getColumnsForKind: () => [{ id: "fileName", label: "文件", group: "base", align: "left", minWidth: 120, format: () => "", getSortValue: () => null, getExportValue: () => "" }],
      getDefaultVisibleColumnIds: () => ["fileName"],
      loadVisibleColumnIds: () => ["fileName"],
      resolvePresetColumnIds: () => ["fileName"],
      saveVisibleColumnIds: () => {},
    },
    "./model": {
      buildExportPayload: () => ({ columns: [], rows: [] }),
      buildRateIndexByMode: () => ({ index: new Map(), fallbackIds: new Set() }),
      centerOverviewRow() {},
      chartSplitState: (prev) => prev,
      COLLAPSED_CHART_HEIGHT: 28,
      filterByRate: (rows) => rows,
      overviewDetailPath: () => null,
      rateCounts: () => new Map(),
      collectFolders: () => [],
      collectRateColumns: () => [],
      filterOverviewRows: (rows) => rows,
      findRateStage: () => null,
      formatNum: String,
      groupOverviewRowsByFolder: () => [],
      isCexSummary: () => false,
      resolveCellHealth: () => null,
      rowCountByKind: () => ({ cex: 0, CV: 0, EIS: 0 }),
      sortOverviewRows: (rows) => rows,
      validateBatchSize: () => ({ ok: true }),
    },
    "./store": {
      overviewScopePrefKey: (t) => (t ? `${t.rootId}:${t.scopeKey}` : ""),
      shouldLoadOverviewTarget: () => false,
      useOverviewStore: makeStore(overviewStoreState),
    },
  });

  // Ensure both target=null and target=nonNull render cleanly via React and invoke zero hooks after early return
  const htmlNull = renderToStaticMarkup(React.createElement(panelMod.ElectrochemOverviewPanel, { target: null, onOpenDetail: noop }));
  const htmlLive = renderToStaticMarkup(React.createElement(panelMod.ElectrochemOverviewPanel, {
    target: { rootId: 1, scopeKey: "", scopeName: "root", version: 1 },
    onOpenDetail: noop,
  }));
  assert.match(htmlNull, /电化学文件夹性能总览/);
  assert.match(htmlLive, /root/);

  // Count hook calls statically after `if (!target) {` within ElectrochemOverviewPanel only
  const panelSrc = readFileSync(path.join(__dirname, "../src/features/echem/overview/Panel.tsx"), "utf8");
  const earlyReturnIdx = panelSrc.indexOf("if (!target) {");
  const nextFnIdx = panelSrc.indexOf("function renderOverviewCell(", earlyReturnIdx);
  const afterEarlyReturn = panelSrc.slice(earlyReturnIdx, nextFnIdx);
  assert.ok(earlyReturnIdx > 0 && nextFnIdx > earlyReturnIdx);
  assert.doesNotMatch(afterEarlyReturn, /\b(useEffect|useLayoutEffect|useState|useRef|useMemo|useCallback)\s*\(/);
});

test("Item 20 B2: toast suppression is visibility-gated with matchText, and hub cross-page calls never hijack dockFeedback", async () => {
  const panelSrc = readFileSync(path.join(__dirname, "../src/features/echem/overview/Panel.tsx"), "utf8");
  assert.match(panelSrc, /if \(!overviewVisible\)/);
  assert.match(panelSrc, /matchText:\s*\(msg\) => msg === feedbackText/);
  assert.doesNotMatch(panelSrc, /suppressGlobalToast\(OVERVIEW_BULK_TOAST_SOURCE,\s*true\)/);

  const repSrc = readFileSync(path.join(__dirname, "../src/features/echem/overview/ReplicateTable.tsx"), "utf8");
  assert.match(repSrc, /if \(!dockActive \|\| compactFallback\)/);
  assert.match(repSrc, /matchText:\s*\(msg\) => msg === feedbackText/);
  assert.doesNotMatch(repSrc, /suppressGlobalToast\(UNLINKED_TOAST_SOURCE,\s*true\)/);

  const traySrc = readFileSync(path.join(__dirname, "../src/features/hub/inbox/SampleTray.tsx"), "utf8");
  assert.match(traySrc, /if \(!active\) \{[\s\S]*clearGlobalToastSuppression\("hub-inbox-dock"\)/);
  assert.match(traySrc, /cur\.clearDockFeedback\(\)/);

  // Behavioral check: linkEcByFileIds / ignoreEcByFileIds must emit error toast without polluting inbox dockFeedback
  const toasts = [];
  const hubMod = loadTs("features/hub/store.ts", {
    "../../services/hubApi": new Proxy({}, {
      get: (_, cmd) => async () => {
        if (cmd === "hubEcLinkByFiles") return { ok: false, error: "模拟跨页归入失败" };
        if (cmd === "hubInboxIgnoreByFiles") return { ok: true, data: { ignored: 2, skippedLinked: 0, dedupedCount: 2, missingFileIds: [], undoOps: [{ kind: "restore_ignore", itemKey: "ec:1" }] } };
        return { ok: true, data: {} };
      },
    }),
    "../echem/folderWatch": { useEcFolderWatchStore: { getState: () => ({ root: { id: 1 } }) } },
    "../../stores": {
      useSelectionStore: { getState: () => ({ bumpHubRevision() {} }) },
      useUiStore: { getState: () => ({ showToast: (kind, text) => toasts.push({ kind, text }) }) },
    },
    "./copy": { HUB_COPY: { inbox: { prescreen: { ignoredToast: (n) => `已忽略 ${n}` }, assignedToast: (n, s) => `已归入 ${n} 到 ${s}`, restoredToast: String, undoneToast: "" } } },
  });

  hubMod.useHubStore.setState({ rootId: 1, dockFeedback: null, syncAfterMutation: async () => {} });
  const linkRes = await hubMod.useHubStore.getState().linkEcByFileIds({ sampleId: 9, fileIds: [1] });
  assert.equal(linkRes, null);
  assert.equal(hubMod.useHubStore.getState().dockFeedback, null);
  assert.deepEqual(toasts, [{ kind: "error", text: "模拟跨页归入失败" }]);

  const ignoreRes = await hubMod.useHubStore.getState().ignoreEcByFileIds({ fileIds: [1, 2] });
  assert.equal(ignoreRes.ignored, 2);
  assert.equal(hubMod.useHubStore.getState().dockFeedback, null);
  assert.equal(hubMod.useHubStore.getState().undoStack.length, 1);
});

test("Item 20 B3/S1: TopBar routes pending badge through jumpToHubInbox; InboxWorkspace clears magnet & drawer when inactive", () => {
  const React = require("react");
  const jumped = [];
  const topBarMod = loadTs("components/TopBar.tsx", {
    "lucide-react": lucideStub,
    "../components/controls": {
      Button: ({ children, ...p }) => React.createElement("button", p, children),
      IconButton: ({ children, ...p }) => React.createElement("button", p, children),
      Segmented: () => null,
    },
    "./ProjectSwitcher": { ProjectSwitcher: () => null },
    "../stores": {
      useSelectionStore: (fn) => fn({ activeWorkspace: "xrd" }),
      useSyncStore: (fn) => fn({ syncing: false, syncState: null }),
      useUiStore: () => ({ setImportOpen() {}, setPaletteOpen() {}, setSettingsOpen() {}, setSyncModalOpen() {}, setTrendOpen() {} }),
    },
    "../features/update/updateStore": { useUpdateStore: Object.assign((fn) => fn({ available: null, prefs: {} }), { getState: () => ({ setDialogOpen() {} }) }) },
    "../i18n": { t: { app: { name: "Rusalka" }, workspace: { xrd: "XRD", ec: "电化学" }, topbar: { trend: "", search: "", sync: "", settings: "", import: "导入" }, update: { badge: "" } } },
    "../features/echem/open": {
      chooseEcFiles: async () => {},
      jumpToHubInbox: (pool) => jumped.push(pool),
      showEcWorkspace() {}, showHubWorkspace() {}, showXrdWorkspace() {},
    },
    "../features/hub/copy": { HUB_COPY: { title: "总样品库" } },
    "../features/hub/store": { useHubStore: (fn) => fn({ unlinkedCount: { validPendingEcCount: 3, pendingXrdCount: 2 } }) },
  });

  const tree = topBarMod.TopBar();
  const pendingBtn = (function find(node) {
    if (!node || typeof node !== "object") return null;
    if (node.props && node.props["aria-label"] === "待归类 5") return node;
    const ch = node.props && node.props.children;
    if (Array.isArray(ch)) {
      for (const c of ch) { const f = find(c); if (f) return f; }
    } else if (ch) {
      return find(ch);
    }
    return null;
  })(tree);
  assert.ok(pendingBtn, "Expected TopBar pending badge button");
  pendingBtn.props.onClick();
  assert.deepEqual(jumped, ["ec"]);

  const inboxSrc = readFileSync(path.join(__dirname, "../src/features/hub/inbox/InboxWorkspace.tsx"), "utf8");
  assert.match(inboxSrc, /const inboxActive = activeWorkspace === "hub" && viewTab === "inbox"/);
  assert.match(inboxSrc, /if \(!inboxActive\) \{[\s\S]*exitMagnet\(\);[\s\S]*setDrawerClusterKey\(null\);/);
  assert.match(inboxSrc, /active=\{inboxActive\}/);
});

test("Item 20 liquid glass detail drawer and Polish #1 track contrast", () => {
  const css = readFileSync(path.join(__dirname, "../src/features/hub/inbox/hub.css"), "utf8");
  // No grid squeeze
  assert.doesNotMatch(css, /\.hub-stage\[data-drawer=true\]\s*\{\s*margin-inline-end/);
  // Floating glass geometry & double theme (tokenized in globals.css per Item 29 P0-4/P1-2)
  assert.match(css, /top:\s*56px/);
  assert.match(css, /right:\s*14px/);
  assert.match(css, /bottom:\s*max\(76px,\s*var\(--hub-dock-safe-bottom,\s*76px\)\)/);
  assert.match(css, /border-radius:\s*var\(--radius-dialog\)/);
  assert.match(css, /backdrop-filter:\s*var\(--glass-sheet-blur\)/);
  assert.match(css, /background:\s*var\(--glass-sheet-bg\)/);
  const globalsCss = readFileSync(path.join(__dirname, "../src/styles/globals.css"), "utf8");
  assert.match(globalsCss, /--glass-sheet-blur:\s*blur\(22px\) saturate\(180%\)/);
  assert.match(globalsCss, /\[data-theme="dark"\][\s\S]*--glass-sheet-bg:/);
  assert.match(css, /@supports not \(\(backdrop-filter: blur\(1px\)\)/);
  assert.match(css, /@media \(prefers-contrast: more\)/);
  assert.match(css, /@media \(prefers-reduced-motion: reduce\)[\s\S]*\.hub-drawer\s*\{\s*animation:\s*none/);
  // Polish #1 track contrast
  assert.match(css, /\.hub-track\s*\{[^}]*color-mix\(in srgb, var\(--accent\) 16%, var\(--divider\)\)/);

  const drawerSrc = readFileSync(path.join(__dirname, "../src/features/hub/inbox/ClusterDetailDrawer.tsx"), "utf8");
  assert.match(drawerSrc, /data-drawer-glass="true"/);
  assert.match(drawerSrc, /hub-drawer-header/);
  assert.match(drawerSrc, /hub-drawer-close/);
  assert.match(drawerSrc, /hub-drawer-body/);
  assert.match(drawerSrc, /hub-drawer-item/);
  assert.match(drawerSrc, /hub-drawer-metrics/);
});

test("Item 20: modified files never use forbidden hasOwn helper", () => {
  const files = [
    "app/src/features/echem/overview/Panel.tsx",
    "app/src/features/echem/overview/ReplicateTable.tsx",
    "app/src/features/echem/overview/QuickAssignPopover.tsx",
    "app/src/features/echem/overview/copy.ts",
    "app/src/components/LibrarySidebar.tsx",
    "app/src/components/TopBar.tsx",
    "app/src/features/compare/xrdCompareStore.ts",
    "app/src/features/echem/open.ts",
    "app/src/features/hub/store.ts",
    "app/src/features/hub/inbox/InboxWorkspace.tsx",
    "app/src/features/hub/inbox/ClusterDetailDrawer.tsx",
    "app/src/features/hub/inbox/SampleTray.tsx",
    "app/tests/item20-capsule-docks.test.cjs",
  ];
  const forbidden = "Object." + "hasOwn";
  for (const rel of files) {
    const content = readFileSync(path.join(__dirname, "../..", rel), "utf8");
    assert.equal(content.includes(forbidden), false, `Unexpected ${forbidden} in ${rel}`);
  }
});
