const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const ts = require("typescript");

function loadSource(filename, imports = {}, globals = {}) {
  const source = readFileSync(path.join(__dirname, "../src", filename), "utf8");
  const compiled = ts.transpileModule(source, {
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.CommonJS,
      jsx: ts.JsxEmit.ReactJSX,
    },
  }).outputText;
  const exports = {};
  const run = new Function("require", "exports", "window", "localStorage", compiled);
  run(
    (name) => {
      if (Object.hasOwn(imports, name)) return imports[name];
      if (name.endsWith("package.json")) return { version: "0.0.0-test" };
      return require(name);
    },
    exports,
    globals.window ?? {},
    globals.localStorage ?? { getItem: () => null, setItem: () => {} },
  );
  return exports;
}

test("workspace labels rename spectrum to XRD and expose symmetric sub-nav labels", () => {
  const { t } = loadSource("i18n/zh.ts");
  assert.equal(t.workspace.xrd, "XRD");
  assert.equal(t.workspace.xrdSingle, "单谱分析");
  assert.equal(t.workspace.xrdCompare, "叠加对比");
  assert.equal(t.workspace.ec, "电化学数据");
});

test("TopBar renders Hub, XRD and electrochemistry and highlights XRD for compare sub-view", () => {
  const { t } = loadSource("i18n/zh.ts");
  let selState = { activeWorkspace: "xrd", cexActive: false, xrdCompareActive: false, sampleId: null };
  let lastAction = null;
  let hubState = { unlinkedCount: { validPendingEcCount: 3, pendingXrdCount: 1 } };
  let lastInboxCall = null;
  const { TopBar } = loadSource("components/TopBar.tsx", {
    "lucide-react": {
      Plus: () => null,
      RefreshCw: () => null,
      Search: () => null,
      Settings: () => null,
      TrendingUp: () => null,
    },
    "../components/controls": {
      Button: (props) => ({ type: "Button", props }),
      IconButton: (props) => ({ type: "IconButton", props }),
      Segmented: (props) => ({ type: "Segmented", props }),
    },
    "./ProjectSwitcher": { ProjectSwitcher: () => null },
    "../stores": {
      useSelectionStore: Object.assign((fn) => fn(selState), { getState: () => selState }),
      useSyncStore: (fn) => fn({ syncing: false, syncState: null }),
      useUiStore: () => ({
        setImportOpen() {},
        setPaletteOpen() {},
        setSettingsOpen() {},
        setSyncModalOpen() {},
        setTrendOpen() {},
      }),
    },
    "../features/update/updateStore": {
      useUpdateStore: (fn) => fn({ available: null, prefs: { skippedVersion: null } }),
    },
    "../i18n": { t },
    "../features/hub/copy": { HUB_COPY: { title: "总样品库", tabs: { inbox: "收件箱分拣" } } },
    "../features/hub/store": {
      useHubStore: Object.assign(
        (fn) => fn(hubState),
        { getState: () => ({ openInbox: (pool, state) => { lastInboxCall = { pool, state }; } }) },
      ),
    },
    "../features/echem/open": {
      chooseEcFiles: async () => {},
      jumpToHubInbox: (pool) => { lastInboxCall = { pool }; },
      showHubWorkspace: () => { lastAction = "hub"; },
      showEcWorkspace: () => { lastAction = "ec"; },
      showXrdWorkspace: () => { lastAction = "xrd"; },
    },
  });

  const findSegmented = (node) => {
    if (!node || typeof node !== "object") return null;
    if (node.type?.name === "Segmented" || node.props?.options) return node;
    const children = node.props?.children;
    if (Array.isArray(children)) {
      for (const child of children) {
        const found = findSegmented(child);
        if (found) return found;
      }
    } else if (children) {
      return findSegmented(children);
    }
    return null;
  };

  // Single XRD mode
  selState = { activeWorkspace: "xrd", cexActive: false, xrdCompareActive: false, sampleId: null };
  let seg = findSegmented(TopBar());
  assert.ok(seg);
  assert.deepEqual(seg.props.options, [
    { value: "hub", label: "总样品库" },
    { value: "xrd", label: "XRD" },
    { value: "ec", label: "电化学数据" },
  ]);
  assert.equal(seg.props.value, "xrd");

  // XRD compare sub-view still highlights XRD in TopBar
  selState = { activeWorkspace: "xrd", cexActive: false, xrdCompareActive: true, sampleId: null };
  seg = findSegmented(TopBar());
  assert.equal(seg.props.value, "xrd");

  // Hub highlights hub and removes redundant right-side inbox button
  selState = { activeWorkspace: "hub", cexActive: false, xrdCompareActive: false, sampleId: null };
  const hubTree = TopBar();
  seg = findSegmented(hubTree);
  assert.equal(seg.props.value, "hub");
  const findButtons = (node, out = []) => {
    if (!node || typeof node !== "object") return out;
    if (node.type?.name === "Button" || node.type === "button") out.push(node);
    const children = node.props?.children;
    if (Array.isArray(children)) children.forEach((c) => findButtons(c, out));
    else if (children) findButtons(children, out);
    return out;
  };
  const hubButtons = findButtons(hubTree);
  const badgeBtn = hubButtons.find((b) => b.props?.["aria-label"] === "待归类 4");
  assert.ok(badgeBtn, "TopBar should show compact pending badge");
  badgeBtn.props.onClick();
  assert.deepEqual(lastInboxCall, { pool: "ec" });
  const primaryImport = hubButtons.find((b) => b.props?.kind === "primary");
  assert.equal(primaryImport, undefined, "TopBar should not show redundant second inbox button on hub");

  // Electrochemistry highlights ec
  selState = { activeWorkspace: "ec", cexActive: true, xrdCompareActive: true, sampleId: null };
  seg = findSegmented(TopBar());
  assert.equal(seg.props.value, "ec");

  seg.props.onChange("hub");
  assert.equal(lastAction, "hub");
  seg.props.onChange("xrd");
  assert.equal(lastAction, "xrd");
  seg.props.onChange("ec");
  assert.equal(lastAction, "ec");
});

test("selection store and workspace helpers preserve XRD sub-view across electrochemistry round-trip", () => {
  const { t } = loadSource("i18n/zh.ts");
  const windowStub = { setTimeout: () => 1, clearTimeout: () => {} };
  const stores = loadSource("stores/index.ts", {
    "../services/engine": { engineCommand: async () => ({ ok: true, data: {} }), DISPLAY_MAX_POINTS: 100 },
    "../services/figure": loadSource("services/figure.ts", {}, { window: windowStub }),
    "../services/coords": loadSource("services/coords.ts", {}, { window: windowStub }),
    "../i18n": { t },
  }, { window: windowStub });

  stores.useAnalysisStore.setState({ loadedDatasetId: 42 });

  const openMod = loadSource("features/echem/open.ts", {
    "../../services/engine": { engineCommand: async () => ({ ok: true, data: {} }) },
    "../../stores": stores,
    "../../stores/loadingToast": { withLoadingToast: async (_t, _s, fn) => fn() },
    "./cex/session": {
      openCexFiles: async () => [],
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

  // Start in XRD compare -> go to ec (all entry kinds) -> return to XRD preserves compare
  openMod.showXrdCompareWorkspace();
  assert.equal(stores.useSelectionStore.getState().cexActive, false);
  assert.equal(stores.useSelectionStore.getState().xrdCompareActive, true);

  stores.useSelectionStore.getState().selectCex();
  assert.equal(stores.useSelectionStore.getState().cexActive, true);
  assert.equal(stores.useSelectionStore.getState().xrdCompareActive, true);

  stores.useSelectionStore.getState().selectChi();
  assert.equal(stores.useSelectionStore.getState().cexActive, true);
  assert.equal(stores.useSelectionStore.getState().xrdCompareActive, true);

  stores.useSelectionStore.getState().selectOverview();
  assert.equal(stores.useSelectionStore.getState().cexActive, true);
  assert.equal(stores.useSelectionStore.getState().xrdCompareActive, true);

  openMod.showXrdWorkspace();
  assert.equal(stores.useSelectionStore.getState().cexActive, false);
  assert.equal(stores.useSelectionStore.getState().xrdCompareActive, true);
  assert.equal(stores.useUiStore.getState().libraryView, "samples");

  // Explicitly switch to single XRD -> ec -> back to XRD preserves single and restores loadedDatasetId
  openMod.showXrdSingleWorkspace();
  assert.equal(stores.useSelectionStore.getState().cexActive, false);
  assert.equal(stores.useSelectionStore.getState().xrdCompareActive, false);
  assert.equal(stores.useSelectionStore.getState().datasetId, 42);

  openMod.showEcWorkspace();
  assert.equal(stores.useSelectionStore.getState().cexActive, true);
  assert.equal(stores.useSelectionStore.getState().xrdCompareActive, false);

  openMod.showXrdWorkspace();
  assert.equal(stores.useSelectionStore.getState().cexActive, false);
  assert.equal(stores.useSelectionStore.getState().xrdCompareActive, false);
  assert.equal(stores.useSelectionStore.getState().datasetId, 42);
});
