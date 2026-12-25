const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const ts = require("typescript");

function createModuleLoader() {
  const cache = new Map();
  const srcRoot = path.join(__dirname, "../src");

  function load(relPath, overrides = {}) {
    const absPath = path.resolve(srcRoot, relPath);
    if (Object.prototype.hasOwnProperty.call(overrides, relPath)) return overrides[relPath];
    if (cache.has(absPath)) return cache.get(absPath).exports;

    const candidates = [
      absPath,
      `${absPath}.ts`,
      `${absPath}.tsx`,
      path.join(absPath, "index.ts"),
      path.join(absPath, "index.tsx"),
    ];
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
    const compiled = ts.transpileModule(source, {
      compilerOptions: {
        target: ts.ScriptTarget.ES2020,
        module: ts.ModuleKind.CommonJS,
        jsx: ts.JsxEmit.ReactJSX,
        esModuleInterop: true,
      },
    }).outputText;

    const mod = { exports: {} };
    cache.set(absPath, mod);

    const run = new Function("require", "exports", "module", "window", "localStorage", compiled);
    run(
      (name) => {
        if (Object.prototype.hasOwnProperty.call(overrides, name)) return overrides[name];
        if (name.endsWith("package.json")) return { version: "0.0.0-test" };
        if (name.startsWith(".")) {
          const nextRel = path.relative(srcRoot, path.resolve(path.dirname(resolved), name));
          return load(nextRel, overrides);
        }
        return require(name);
      },
      mod.exports,
      mod,
      overrides.__window ?? { setTimeout: () => 1, clearTimeout: () => {} },
      overrides.__localStorage ?? { getItem: () => null, setItem: () => {}, removeItem: () => {} },
    );
    return mod.exports;
  }

  return { load };
}

function setupHubEnv() {
  const storeMap = new Map();
  const localStorageStub = {
    getItem: (k) => (storeMap.has(k) ? storeMap.get(k) : null),
    setItem: (k, v) => storeMap.set(k, String(v)),
    removeItem: (k) => storeMap.delete(k),
  };
  const windowStub = {
    setTimeout: () => 1,
    clearTimeout: () => {},
  };

  const loader = createModuleLoader();
  const mockHubMod = loader.load("services/mockHub.ts", {
    __window: windowStub,
    __localStorage: localStorageStub,
  });
  mockHubMod.resetMockHubState();

  const engineStub = {
    DISPLAY_MAX_POINTS: 100,
    engineCommand: async (cmd, payload = {}) => {
      const res = mockHubMod.mockHub(cmd, payload);
      if (res) return res;
      return { ok: true, data: {} };
    },
  };

  const stores = loader.load("stores/index.ts", {
    "../services/engine": engineStub,
    "../i18n": { t: { trash: { toastDeleted: () => "", toastRestored: () => "", toastPurged: "", toastEmptied: "" }, inspector: { detected: () => "", annotatedHkl: () => "" }, sync: { conflictCount: () => "", syncDone: () => "", resolved: "" } } },
    __window: windowStub,
    __localStorage: localStorageStub,
  });

  const hubApiMod = loader.load("services/hubApi.ts", {
    "./engine": engineStub,
    __window: windowStub,
    __localStorage: localStorageStub,
  });

  const folderWatchStub = {
    useEcFolderWatchStore: {
      getState: () => ({ root: { id: 1 } }),
    },
  };

  const hubStoreMod = loader.load("features/hub/store.ts", {
    "../echem/folderWatch": folderWatchStub,
    "../../services/hubApi": hubApiMod,
    "../../stores": stores,
    __window: windowStub,
    __localStorage: localStorageStub,
  });

  const hubCopyMod = loader.load("features/hub/copy.ts", {
    __window: windowStub,
    __localStorage: localStorageStub,
  });

  return { mockHubMod, stores, hubApiMod, hubStoreMod, hubCopyMod, loader, folderWatchStub };
}

test("scheme/sample CRUD and cross-scheme ref forbid self-reference", async () => {
  const { hubStoreMod, stores } = setupHubEnv();
  const hub = hubStoreMod.useHubStore;
  const sel = stores.useSelectionStore;

  await hub.getState().loadHub();
  assert.equal(hub.getState().schemes.length, 2);
  assert.equal(hub.getState().samples.length, 3);
  const rev0 = sel.getState().hubRevision;

  const createdScheme = await hub.getState().saveScheme({ name: "Zr 包覆优化", note: "测试方案", color: "#ff9f0a" });
  assert.ok(createdScheme);
  assert.ok(sel.getState().hubRevision > rev0);

  const createdSample = await hub.getState().saveSample({
    schemeId: createdScheme.id,
    name: "Zr-0.5",
    formula: "LiNi0.90Co0.05Mn0.05O2@ZrO2",
    processNote: "500 ℃ 包覆烧结",
  });
  assert.ok(createdSample);

  // Self-reference in same scheme must be rejected
  const selfRefOk = await hub.getState().setRef({
    schemeId: createdScheme.id,
    sampleId: createdSample.id,
    active: true,
    refLabel: "对照",
  });
  assert.equal(selfRefOk, false);

  // Cross-scheme reference succeeds
  const otherSample = hub.getState().samples.find((s) => s.schemeId !== createdScheme.id);
  assert.ok(otherSample);
  const crossRefOk = await hub.getState().setRef({
    schemeId: createdScheme.id,
    sampleId: otherSample.id,
    active: true,
    refLabel: "空白基准",
  });
  assert.equal(crossRefOk, true);
  assert.ok(hub.getState().refs.some((r) => r.schemeId === createdScheme.id && r.sampleId === otherSample.id));

  // Move sample into scheme 1 clears any self-ref inside target scheme
  const moved = await hub.getState().moveSample(createdSample.id, otherSample.schemeId);
  assert.equal(moved, true);
  assert.equal(hub.getState().samples.find((s) => s.id === createdSample.id).schemeId, otherSample.schemeId);

  // Delete sample and scheme cleanly
  assert.equal(await hub.getState().deleteSample(createdSample.id), true);
  assert.equal(await hub.getState().deleteScheme(createdScheme.id), true);
});

test("inbox 3-state transitions, prescreen ignore/restore, and auto-unignore on link", async () => {
  const { hubStoreMod } = setupHubEnv();
  const hub = hubStoreMod.useHubStore;

  await hub.getState().loadHub();
  await hub.getState().loadInbox();

  const initial = hub.getState().inbox;
  assert.ok(initial.prescreen.noDischargeKeys.length >= 1);
  assert.ok(initial.prescreen.deadCellKeys.length >= 1);
  assert.ok(initial.prescreen.snapshotDupKeys.length >= 1);

  const pendingBefore = initial.counts.ecPending;
  const noDisKey = initial.prescreen.noDischargeKeys[0];

  // Ignore no-discharge bucket
  const ignoredCount = await hub.getState().ignoreByKeys(initial.prescreen.noDischargeKeys, "no_discharge", "未放电", true);
  assert.equal(ignoredCount, initial.prescreen.noDischargeKeys.length);
  assert.equal(hub.getState().inbox.counts.ecPending, pendingBefore - ignoredCount);
  assert.equal(hub.getState().inbox.counts.ecIgnored, ignoredCount);

  // Undo restores ignored items
  assert.ok(hub.getState().undoBanner);
  await hub.getState().undoLastAction();
  assert.equal(hub.getState().inbox.counts.ecPending, pendingBefore);
  assert.equal(hub.getState().inbox.counts.ecIgnored, 0);

  // Re-ignore, then directly link -> auto-unignore
  await hub.getState().ignoreByKeys([noDisKey], "no_discharge", "未放电", false);
  assert.equal(hub.getState().inbox.ecItems.find((i) => i.itemKey === noDisKey).state, "ignored");
  const targetSample = hub.getState().samples[0];
  assert.equal(await hub.getState().linkEcByKeys(targetSample.id, [noDisKey], false), true);
  assert.equal(hub.getState().inbox.ecItems.find((i) => i.itemKey === noDisKey).state, "linked");

  // Linked item must be skipped if ignore is attempted
  const skippedAttempt = await hub.getState().ignoreByKeys([noDisKey], "manual", "", false);
  assert.equal(skippedAttempt, 0);
  assert.equal(hub.getState().inbox.ecItems.find((i) => i.itemKey === noDisKey).state, "linked");

  // Unlink -> returns to pending
  const digest = noDisKey.slice(3);
  assert.equal(await hub.getState().unlinkEc(digest), true);
  await hub.getState().loadInbox();
  assert.equal(hub.getState().inbox.ecItems.find((i) => i.itemKey === noDisKey).state, "pending");
});

test("tray shortcuts, magnet mode, and drag payload helpers work as expected", async () => {
  const { hubStoreMod } = setupHubEnv();
  const { useHubStore: hub, resolveInboxShortcut, serializeHubDrag, parseHubDrag, MAX_TRAY_SLOTS } = hubStoreMod;

  await hub.getState().loadHub();
  await hub.getState().loadInbox();

  // Keyboard shortcut resolution
  assert.deepEqual(resolveInboxShortcut("1", "DIV"), { type: "stamp", slotIndex: 0 });
  assert.deepEqual(resolveInboxShortcut("9", "BODY"), { type: "stamp", slotIndex: 8 });
  assert.equal(resolveInboxShortcut("1", "INPUT"), null);
  assert.equal(resolveInboxShortcut("1", "TEXTAREA"), null);
  assert.deepEqual(resolveInboxShortcut("Escape", "INPUT"), { type: "exit_magnet" });
  assert.deepEqual(resolveInboxShortcut("i", "DIV"), { type: "ignore" });
  assert.deepEqual(resolveInboxShortcut(" ", "DIV"), { type: "toggle_expand" });
  assert.equal(resolveInboxShortcut("1", "DIV", { ctrlKey: true }), null);

  // Drag payload round-trip
  const raw = serializeHubDrag({ pool: "ec", itemKeys: ["ec:a", "ec:b"] });
  assert.deepEqual(parseHubDrag(raw), { pool: "ec", itemKeys: ["ec:a", "ec:b"] });
  assert.equal(parseHubDrag("not-json"), null);

  // Tray slots bounded to MAX_TRAY_SLOTS
  for (let i = 0; i < 12; i++) hub.getState().addTraySlot();
  assert.equal(hub.getState().traySlots.length, MAX_TRAY_SLOTS);

  // Magnet mode toggle & exit
  const sampleId = hub.getState().samples[0].id;
  hub.getState().toggleMagnet(sampleId);
  assert.equal(hub.getState().magnetSampleId, sampleId);
  hub.getState().toggleMagnet(sampleId);
  assert.equal(hub.getState().magnetSampleId, null);
  hub.getState().toggleMagnet(sampleId);
  hub.getState().exitMagnet();
  assert.equal(hub.getState().magnetSampleId, null);
});

test("3-workspace state machine is mutually exclusive and preserves XRD compare across ec round-trip", () => {
  const { stores } = setupHubEnv();
  const sel = stores.useSelectionStore;

  assert.equal(sel.getState().activeWorkspace, "xrd");
  assert.equal(sel.getState().cexActive, false);

  sel.getState().selectHub();
  assert.equal(sel.getState().activeWorkspace, "hub");
  assert.equal(sel.getState().cexActive, false);
  assert.equal(sel.getState().xrdCompareActive, false);

  sel.getState().selectXrdCompare();
  assert.equal(sel.getState().activeWorkspace, "xrd");
  assert.equal(sel.getState().xrdCompareActive, true);
  assert.equal(sel.getState().cexActive, false);

  sel.getState().selectCex();
  assert.equal(sel.getState().activeWorkspace, "ec");
  assert.equal(sel.getState().cexActive, true);
  assert.equal(sel.getState().xrdCompareActive, true);

  sel.getState().selectHub();
  assert.equal(sel.getState().activeWorkspace, "hub");
  assert.equal(sel.getState().cexActive, false);
  assert.equal(sel.getState().xrdCompareActive, true);

  const context = { fromWorkspace: "ec", label: "性能总览", rootId: 7, scopeKey: "a", sampleId: 9, ecSubView: "overview" };
  sel.getState().setWorkspaceReturnContext(context);
  sel.getState().selectXrdCompare();
  sel.getState().selectHub();
  assert.deepEqual(sel.getState().workspaceReturnContext, context);
  assert.equal(sel.getState().xrdCompareActive, true);
  sel.getState().clearWorkspaceReturnContext();
  assert.equal(sel.getState().workspaceReturnContext, null);

  const r = sel.getState().hubRevision;
  sel.getState().bumpHubRevision();
  assert.equal(sel.getState().hubRevision, r + 1);
});

test("XRD primary link uniqueness and sidecar tag mapping", async () => {
  const { hubStoreMod } = setupHubEnv();
  const hub = hubStoreMod.useHubStore;

  await hub.getState().loadHub();
  const s3 = hub.getState().samples.find((s) => s.id === 3);
  assert.ok(s3);

  assert.equal(await hub.getState().linkXrd({ sampleId: s3.id, datasetIds: [3], role: "as_prepared", setPrimary: true }), true);
  assert.equal(await hub.getState().linkXrd({ sampleId: s3.id, datasetIds: [4], role: "post_cycling", setPrimary: true }), true);

  const links = hub.getState().xrdLinks.filter((l) => l.sampleId === s3.id);
  const primaries = links.filter((l) => l.isPrimary);
  assert.equal(primaries.length, 1);
  assert.equal(primaries[0].datasetId, 4);

  // Tag lookup for XRD sidebar
  assert.ok(hub.getState().xrdTagsByDatasetId[4].some((t) => t.sampleId === s3.id && t.isPrimary));
  assert.equal(await hub.getState().unlinkXrd(s3.id, 4), true);
  assert.ok(!hub.getState().xrdTagsByDatasetId[4]?.some((t) => t.sampleId === s3.id));
});

test("Item 18: setWatchRoot, openInbox scopeKey, clearInboxScope, ledger sync, and Chinese labels", async () => {
  const { hubStoreMod, hubCopyMod } = setupHubEnv();
  const hub = hubStoreMod.useHubStore;

  hub.getState().setWatchRoot(7, { reload: false });
  assert.equal(hub.getState().rootId, 7);

  hub.getState().openInbox("ec", "pending", { rootId: 1, scopeKey: "nb/batch1" });
  assert.equal(hub.getState().viewTab, "inbox");
  assert.equal(hub.getState().rootId, 1);
  assert.equal(hub.getState().inboxScopeKey, "nb/batch1");

  // Wait for async loadHub -> loadInbox sequence
  await new Promise((r) => setTimeout(r, 30));
  assert.ok(hub.getState().inbox);
  assert.equal(hub.getState().unlinkedCount.validPendingEcCount, hub.getState().inbox.counts.ecValidPending);
  assert.equal(hub.getState().unlinkedCount.strictValidPendingEcCount, hub.getState().inbox.counts.ecValidPending);
  assert.equal(
    hub.getState().unlinkedCount.physicalPendingEcCount - hub.getState().unlinkedCount.shaDupSkippedCount,
    hub.getState().unlinkedCount.totalPendingEcCount,
  );

  // clearInboxScope resets scopeKey
  hub.getState().clearInboxScope();
  assert.equal(hub.getState().inboxScopeKey, "");

  // Switching watch root clears stale scopeKey
  hub.getState().openInbox("ec", "pending", { rootId: 1, scopeKey: "sub/dir" });
  hub.getState().setWatchRoot(2, { reload: false });
  assert.equal(hub.getState().rootId, 2);
  assert.equal(hub.getState().inboxScopeKey, "");

  // Chinese program type label mapping & ledger copy
  assert.equal(hubCopyMod.hubProgramLabel("cycling"), "常规循环");
  assert.equal(hubCopyMod.hubProgramLabel("rate_test"), "倍率测试");
  assert.equal(hubCopyMod.hubProgramLabel("gitt"), "GITT");
  assert.equal(hubCopyMod.hubProgramLabel("standalone_activation"), "纯活化");
  assert.equal(hubCopyMod.hubProgramLabel("special_activation"), "专项激活");
  assert.equal(hubCopyMod.hubProgramLabel("cv"), "CV");
  assert.equal(hubCopyMod.hubProgramLabel("eis"), "EIS");
  assert.equal(hubCopyMod.hubProgramLabel("常规循环"), "常规循环");

  const ledger = hubCopyMod.HUB_COPY.inbox.cluster.ledgerLine({
    ecPhysicalPending: 93,
    ecShaDupSkipped: 8,
    ecPending: 85,
    ecValidPending: 39,
    ecNoDischargePending: 12,
    ecDeadPending: 28,
    ecSnapshotDupPending: 6,
  });
  assert.ok(ledger.includes("93"));
  assert.ok(ledger.includes("8"));
  assert.ok(ledger.includes("85"));
  assert.ok(ledger.includes("39"));
  assert.ok(ledger.includes("12"));
  assert.ok(ledger.includes("28"));
  assert.ok(ledger.includes("6"));
  assert.equal(hubCopyMod.HUB_COPY.inbox.cluster.noFolderTitle, "还没有选择电化学数据文件夹");
});

test("Item 18 review: request guards drop stale responses, preserve loading, clear stale inbox on root switch/invalid root, and guard openInbox generation", async () => {
  const deferred = () => {
    let resolve;
    const promise = new Promise((r) => { resolve = r; });
    return { promise, resolve };
  };
  const queue = { load: [], inbox: [], count: [] };
  const windowStub = { setTimeout: () => 1, clearTimeout: () => {} };
  const localStorageStub = { getItem: () => null, setItem: () => {}, removeItem: () => {} };
  const loader = createModuleLoader();

  const engineStub = {
    DISPLAY_MAX_POINTS: 100,
    engineCommand: (cmd, payload = {}) => {
      const d = deferred();
      if (cmd === "hub.load") queue.load.push({ payload, d });
      else if (cmd === "hub.inbox_load") queue.inbox.push({ payload, d });
      else if (cmd === "hub.unlinked_count") queue.count.push({ payload, d });
      else d.resolve({ ok: true, data: {} });
      return d.promise;
    },
  };

  const stores = loader.load("stores/index.ts", {
    "../services/engine": engineStub,
    "../i18n": { t: { trash: { toastDeleted: () => "", toastRestored: () => "", toastPurged: "", toastEmptied: "" }, inspector: { detected: () => "", annotatedHkl: () => "" }, sync: { conflictCount: () => "", syncDone: () => "", resolved: "" } } },
    __window: windowStub,
    __localStorage: localStorageStub,
  });
  const hubApiMod = loader.load("services/hubApi.ts", {
    "./engine": engineStub,
    __window: windowStub,
    __localStorage: localStorageStub,
  });
  const hubStoreMod = loader.load("features/hub/store.ts", {
    "../echem/folderWatch": { useEcFolderWatchStore: { getState: () => ({ root: null }) } },
    "../../services/hubApi": hubApiMod,
    "../../stores": stores,
    __window: windowStub,
    __localStorage: localStorageStub,
  });

  const makeLoadPayload = (rootId, rootKey, schemeName) => ({
    rootId,
    rootKey,
    schemes: [{ id: rootId, uuid: `u-${rootId}`, name: schemeName, color: null, note: "", sortOrder: 0, createdAt: "", updatedAt: "" }],
    samples: [],
    refs: [],
    xrdLinks: [],
    ecLinks: [],
    ignores: [],
    xrdTagsByDatasetId: {},
    resolvedEcByFileId: {},
    migratedLegacyGroupCount: 0,
  });
  const makeInboxPayload = (rootId, rootPath, scopeKey, validCount) => ({
    rootId,
    rootPath,
    rootVersion: 1,
    scopeKey,
    ecItems: [],
    ecClusters: [],
    xrdItems: [],
    prescreen: { noDischargeKeys: [], deadCellKeys: [], snapshotDupKeys: [] },
    counts: {
      ecPhysicalPending: validCount,
      ecShaDupSkipped: 0,
      ecPending: validCount,
      ecLinked: 0,
      ecIgnored: 0,
      ecNoDischargePending: 0,
      ecDeadPending: 0,
      ecSnapshotDupPending: 0,
      ecSnapshotDupAllPending: 0,
      ecValidPending: validCount,
      xrdPending: 0,
      xrdLinked: 0,
      xrdIgnored: 0,
    },
  });
  const makeCountPayload = (rootId, validCount) => ({
    rootId,
    rootPath: `r${rootId}`,
    physicalPendingEcCount: validCount,
    shaDupSkippedCount: 0,
    totalPendingEcCount: validCount,
    noDischargePendingCount: 0,
    deadPendingCount: 0,
    snapshotDupPendingCount: 0,
    snapshotDupAllPendingCount: 0,
    strictValidPendingEcCount: validCount,
    validPendingEcCount: validCount,
    pendingXrdCount: 0,
    ignoredEcCount: 0,
  });

  const hub = hubStoreMod.useHubStore;

  // 1. Out-of-order loadHub discards stale response and keeps loading=true while newer request is active
  const h1 = hub.getState().loadHub(1);
  const h2 = hub.getState().loadHub(2);
  assert.equal(hub.getState().loading, true);
  queue.load[0].d.resolve({ ok: true, data: makeLoadPayload(1, "k1", "OLD") });
  await h1;
  assert.equal(hub.getState().loading, true); // stale response must NOT clear loading!
  assert.equal(hub.getState().schemes.length, 0);
  queue.load[1].d.resolve({ ok: true, data: makeLoadPayload(2, "k2", "NEW") });
  const cForH2 = queue.count.length;
  await Promise.resolve();
  await Promise.resolve();
  // Resolve refreshUnlinkedCount spawned by h2
  if (queue.count.length > cForH2) {
    queue.count[queue.count.length - 1].d.resolve({ ok: true, data: makeCountPayload(2, 22) });
  }
  await h2;
  assert.equal(hub.getState().loading, false);
  assert.equal(hub.getState().rootId, 2);
  assert.equal(hub.getState().schemes[0].name, "NEW");

  // 2. Out-of-order loadInbox & refreshUnlinkedCount discard stale responses
  const i1 = hub.getState().loadInbox(2, "old-scope");
  const i2 = hub.getState().loadInbox(2, "new-scope");
  const idxI1 = queue.inbox.length - 2;
  const idxI2 = queue.inbox.length - 1;
  queue.inbox[idxI1].d.resolve({ ok: true, data: makeInboxPayload(2, "r2", "old-scope", 11) });
  await i1;
  assert.equal(hub.getState().inboxLoading, true);
  assert.equal(hub.getState().inbox, null);
  queue.inbox[idxI2].d.resolve({ ok: true, data: makeInboxPayload(2, "r2", "new-scope", 5) });
  await i2;
  assert.equal(hub.getState().inboxLoading, false);
  assert.equal(hub.getState().inbox.counts.ecValidPending, 5);

  const u1 = hub.getState().refreshUnlinkedCount(2, "");
  const u2 = hub.getState().refreshUnlinkedCount(2, "");
  const idxU1 = queue.count.length - 2;
  const idxU2 = queue.count.length - 1;
  queue.count[idxU2].d.resolve({ ok: true, data: makeCountPayload(2, 3) });
  await u2;
  queue.count[idxU1].d.resolve({ ok: true, data: makeCountPayload(2, 99) });
  await u1;
  assert.equal(hub.getState().unlinkedCount.validPendingEcCount, 3);

  // 3. setWatchRoot root change clears stale inbox/scope/focus and invalidates in-flight responses
  hub.setState({ focusedClusterKey: "c1", focusedItemKey: "ec:1", expandedClusterKeys: ["c1"], inboxScopeKey: "subA" });
  const staleBeforeSwitch = hub.getState().loadInbox(2, "subA");
  const idxStaleSwitch = queue.inbox.length - 1;
  hub.getState().setWatchRoot(3, { reload: false });
  assert.equal(hub.getState().rootId, 3);
  assert.equal(hub.getState().inbox, null);
  assert.equal(hub.getState().inboxScopeKey, "");
  assert.equal(hub.getState().focusedClusterKey, null);
  assert.equal(hub.getState().focusedItemKey, null);
  assert.deepEqual(hub.getState().expandedClusterKeys, []);
  queue.inbox[idxStaleSwitch].d.resolve({ ok: true, data: makeInboxPayload(2, "r2", "subA", 77) });
  await staleBeforeSwitch;
  assert.equal(hub.getState().inbox, null);
  assert.equal(hub.getState().rootId, 3);

  // 4. openInbox aborted when clearInboxScope interrupts during await loadHub
  const inboxCountBefore = queue.inbox.length;
  hub.getState().openInbox("ec", "pending", { rootId: 3, scopeKey: "stale-scope" });
  const loadForOpen = queue.load[queue.load.length - 1];
  // User clicks "查看全部文件夹" while loadHub is still in flight
  hub.getState().clearInboxScope();
  assert.equal(hub.getState().inboxScopeKey, "");
  const inboxCountAfterClear = queue.inbox.length;
  loadForOpen.d.resolve({ ok: true, data: makeLoadPayload(3, "k3", "R3") });
  await new Promise((r) => setTimeout(r, 10));
  // openInbox MUST NOT fire a second inbox_load with "stale-scope"
  assert.equal(queue.inbox.length, inboxCountAfterClear);
  assert.ok(inboxCountAfterClear > inboxCountBefore);
  assert.equal(queue.inbox[inboxCountAfterClear - 1].payload.scopeKey, "");

  // 5. Invalid/deleted rootId resets store.rootId to null and clears stale inbox
  hub.setState({ rootId: 9, inbox: makeInboxPayload(9, "r9", "x", 4), inboxScopeKey: "x" });
  const invReq = hub.getState().loadHub(9);
  queue.load[queue.load.length - 1].d.resolve({ ok: false, error: "跟踪文件夹不存在", detail: "" });
  await invReq;
  assert.equal(hub.getState().rootId, null);
  assert.equal(hub.getState().inbox, null);
  assert.equal(hub.getState().inboxScopeKey, "");

  // 6. Backend returning rootId: null for a non-null request also resets rootId and clears stale inbox
  hub.setState({ rootId: 8, inbox: makeInboxPayload(8, "r8", "y", 6), inboxScopeKey: "y" });
  const nullRootReq = hub.getState().loadInbox(8, "y");
  queue.inbox[queue.inbox.length - 1].d.resolve({ ok: true, data: makeInboxPayload(null, "", "", 0) });
  await nullRootReq;
  assert.equal(hub.getState().rootId, null);
  assert.equal(hub.getState().inboxScopeKey, "");
});

test("Item 19 isolates filters, intersects selection, and commits only explicit visible keys", async () => {
  const { hubStoreMod, hubApiMod } = setupHubEnv();
  const hub = hubStoreMod.useHubStore;
  const get = hub.getState;
  await get().loadHub(1);
  await get().loadInbox(1);
  get().setInboxOnlyConflict(true);
  get().setInboxOnlyValid(true);
  get().setInboxSearch("A");
  get().setInboxState("linked");
  assert.equal(get().inboxOnlyValid || get().inboxOnlyConflict, false);
  assert.equal(get().inboxSearch, "");
  get().setInboxSearch("linked");
  get().setInboxState("ignored");
  assert.equal(get().inboxSearch, "");
  get().setInboxPool("xrd");
  get().setInboxSearch("xrd only");
  get().setInboxState("pending");
  assert.equal(get().inboxSearch, "");
  get().setInboxPool("ec");
  assert.equal(get().inboxSearch, "A");
  assert.ok(get().inboxOnlyValid && get().inboxOnlyConflict);
  get().setInboxOnlyValid(false);
  get().setInboxOnlyConflict(false);
  get().setInboxSearch("");
  const keys = hubStoreMod.visibleInboxItemKeys(get()).slice(0, 4);
  assert.equal(keys.length, 4);
  get().setSlotSample(0, 1);
  get().toggleMagnet(1);
  get().setSlotSample(0, 2);
  assert.equal(get().magnetSampleId, null);
  get().setFocus({ clusterKey: get().inbox.ecClusters[0].clusterKey });
  assert.equal(await get().assignFocusedToSlot(0), false);
  assert.equal(await get().ignoreFocused(), 0);

  get().toggleSelectItemKeys([keys[0], keys[0]]);
  get().selectRangeItemKeys(keys, keys[3]);
  assert.deepEqual(get().selectedItemKeys, keys);
  const pair = [keys[1], keys[3]];
  assert.equal(get().reconcileSelection(pair), 2);
  assert.equal(get().selectionAnchorKey, null);
  get().invertVisibleSelection(keys);
  assert.deepEqual(get().selectedItemKeys, [keys[0], keys[2]]);
  get().clearSelection();
  get().selectAllVisible(pair);
  let submitted;
  const original = hubApiMod.hubEcLink;
  hubApiMod.hubEcLink = (p) => { submitted = p.items.map((item) => "ec:" + item.digest); return original(p); };
  const committing = get().assignFocusedToSlot(0);
  // Item 29: per-key pendingKeys blocks duplicate submission of in-flight pair without locking other cards.
  assert.equal(await get().assignItemKeysToSample(pair, 1), false);
  assert.equal(await committing, true);
  assert.deepEqual(submitted, pair);
  assert.equal(get().selectedItemKeys.length, 0);
  assert.equal(get().undoStack[0].count, 2);
  assert.ok((await get().undoLatest()).ok);

  const target = get().inbox.ecItems.find((i) => i.itemKey === keys[0]);
  get().selectAllVisible(keys);
  assert.equal(get().setInboxSearch(target.fileName), 3);
  assert.deepEqual(get().selectedItemKeys, [target.itemKey]);
  const created = await get().createAndLinkItems({
    pool: "ec", schemeId: 1, sampleName: "可见子集", itemKeys: [...keys, keys[0]],
  });
  assert.equal(created.linkedCount, 1);
  assert.equal((await get().undoLatest()).ok, true);
  assert.equal(await get().ignoreExplicitItemKeys([...keys, keys[0]]), 1);
  assert.equal(get().ignores[0].itemKey, target.itemKey);
  get().openInbox("ec", "pending", { targetSampleId: 2 });
  assert.equal(get().inboxTargetSampleId, 2);
  assert.equal(get().magnetSampleId, null);
  assert.deepEqual(get().selectedItemKeys, []);
});

test("Item 19 overview file routing without inbox, conflicts, undo history and precise partial retry", async () => {
  const { hubStoreMod, loader } = setupHubEnv();
  const { mockEcFolder } = loader.load("services/mockEcFolder");
  const rootId = mockEcFolder("ec.watch_select", { path: "D:\\MockData" }).data.root.id;
  const hub = hubStoreMod.useHubStore;
  const get = hub.getState;
  await get().loadHub(rootId);
  const ignored = await get().ignoreEcByFileIds({ fileIds: [13, 16, 999], reason: "异常" });
  assert.deepEqual([ignored.ignored, ignored.dedupedCount, ignored.missingFileIds], [1, 1, [999]]);
  const first = await get().linkEcByFileIds({ sampleId: 1, fileIds: [13, 16], note: "初次" });
  assert.equal(first.linked, 1);
  assert.equal(get().inbox, null);
  const input = { sampleId: 2, fileIds: [14, 16] };
  const blocked = await get().linkEcByFileIds(input);
  assert.equal(blocked.conflicts[0].currentSampleId, 1);
  assert.equal(blocked.linked, 0);
  assert.equal(get().undoStack.length, 2);
  const moved = await get().linkEcByFileIds({ ...input, overwriteExisting: true });
  assert.equal(moved.reassigned, 1);
  assert.equal(moved.linked, 1);
  get().dismissUndo();
  get().openSample(1);
  assert.equal(get().undoStack.length, 3);
  assert.ok((await get().undoLatest()).ok);
  assert.equal(get().ecLinks.find((e) => e.currentFileId === 13).note, "初次");
  assert.ok((await get().undoLatest()).ok);
  assert.equal(get().ignores[0].reason, "异常");
  assert.ok((await get().undoLatest()).ok);
  assert.equal(get().undoStack.length, 0);

  const created = await get().createAndLinkItems({
    pool: "ec", newSchemeName: "新方案", sampleName: "新样", fileIds: [13],
  });
  assert.ok(created.ok && created.createdScheme && created.createdSample);
  const entry = get().undoStack[0];
  assert.equal(await get().linkXrdBatch([3, 3], created.sample.id), true);
  const partial = await get().undoEntry(entry.id);
  assert.equal(partial.ok, false);
  assert.equal(partial.succeededCount, 1);
  assert.deepEqual(partial.failed.map((f) => f.index), [1, 0]);
  assert.ok(partial.failed.every((f) => f.reason));
  assert.deepEqual(get().undoStack[0].undoOps, entry.undoOps.slice(0, 2));
  assert.ok((await get().undoLatest()).ok);
  assert.ok((await get().undoEntry(entry.id)).ok);
  assert.equal(get().undoStack.length, 0);
  assert.equal(get().schemes.some((s) => s.name === "新方案"), false);
});

test("Item 19 batch successes share an undo entry, failures retain client keys and no empty schemes", async () => {
  const { hubStoreMod } = setupHubEnv();
  const get = hubStoreMod.useHubStore.getState;
  await get().loadHub(1);
  const before = get().samples.length;
  const p = { pool: "xrd", datasetIds: [3], sampleName: "test", newSchemeName: "batch" };
  const data = await get().batchCreateAndLinkGroups([
    { ...p, clientKey: "new" },
    { ...p, clientKey: "dup" },
    { ...p, clientKey: "invalid", datasetIds: [999], newSchemeName: "rollback" },
    { ...p, clientKey: "reuse", reuseExisting: true, datasetIds: [4] },
  ]);
  assert.deepEqual([data.succeededCount, data.failedCount], [2, 2]);
  assert.equal(data.results[1].conflict, "duplicate_sample_name");
  assert.equal(data.results[1].existingSample.xrdCount, 1);
  assert.deepEqual(data.results.filter((r) => !r.ok).map((r) => r.clientKey), ["dup", "invalid"]);
  assert.equal(get().samples.length, before + 1);
  assert.equal(get().schemes.some((s) => s.name === "rollback"), false);
  assert.equal(get().undoStack.length, 1);
  const entry = get().undoStack[0];
  assert.ok((await get().undoLatest()).ok);
  assert.equal(get().samples.length, before);
  for (let i = 0; i < 25; i++) get().pushUndo({ ...entry, id: String(i) });
  assert.equal(get().undoStack.length, 20);
  assert.equal(get().undoStack[0].id, "5");
});

test("Item 20: getBoundTraySlots preserves 1/4/9 key numbers and filters stale sample IDs", async () => {
  const { hubStoreMod } = setupHubEnv();
  const { useHubStore: hub, getBoundTraySlots } = hubStoreMod;
  await hub.getState().loadHub(1);
  const samples = hub.getState().samples;
  assert.ok(samples.length >= 3);

  const sparseSlots = [
    samples[0].id,
    null,
    999999, // stale / deleted sample ID
    samples[1].id,
    null,
    null,
    null,
    null,
    samples[2].id,
    samples[0].id, // beyond MAX_TRAY_SLOTS (9) must be ignored
  ];

  const bound = getBoundTraySlots(sparseSlots, samples);
  assert.deepEqual(
    bound.map((b) => ({ slotIndex: b.slotIndex, keyNumber: b.keyNumber, sampleId: b.sampleId })),
    [
      { slotIndex: 0, keyNumber: 1, sampleId: samples[0].id },
      { slotIndex: 3, keyNumber: 4, sampleId: samples[1].id },
      { slotIndex: 8, keyNumber: 9, sampleId: samples[2].id },
    ],
  );
});

test("Item 20: traySlotsCustomized prevents auto-refill after user manually clears all slots", async () => {
  const { hubStoreMod } = setupHubEnv();
  const hub = hubStoreMod.useHubStore;

  assert.equal(hub.getState().traySlotsCustomized, false);
  await hub.getState().loadHub(1);
  assert.ok(hub.getState().traySlots.some((id) => id != null), "first load pre-fills default tray slots");
  assert.equal(hub.getState().traySlotsCustomized, false);

  // User clears every slot manually
  for (let i = 0; i < hub.getState().traySlots.length; i++) {
    if (i % 2 === 0) hub.getState().removeTraySlot(i);
    else hub.getState().setTraySlot(i, null);
  }
  assert.equal(hub.getState().traySlotsCustomized, true);
  assert.ok(hub.getState().traySlots.every((id) => id == null));

  // Reloading hub must NOT refill samples into manually cleared slots
  await hub.getState().loadHub(1);
  assert.equal(hub.getState().traySlotsCustomized, true);
  assert.ok(hub.getState().traySlots.every((id) => id == null), "cleared slots stay empty after refresh");
});

test("Item 20: dockFeedback lifecycle, stale-timer protection, partial failures, no fake undo, and selection yield", async () => {
  let nextTimerId = 1;
  const timers = new Map();
  const fakeWindow = {
    setTimeout: (cb, ms) => {
      const id = nextTimerId++;
      timers.set(id, { cb, ms });
      return id;
    },
    clearTimeout: (id) => {
      timers.delete(id);
    },
  };
  const localStorageStub = { getItem: () => null, setItem: () => {}, removeItem: () => {} };
  const loader = createModuleLoader();
  const mockHubMod = loader.load("services/mockHub.ts", { __window: fakeWindow, __localStorage: localStorageStub });
  mockHubMod.resetMockHubState();
  const engineStub = {
    DISPLAY_MAX_POINTS: 100,
    engineCommand: async (cmd, payload = {}) => mockHubMod.mockHub(cmd, payload) ?? { ok: true, data: {} },
  };
  const stores = loader.load("stores/index.ts", {
    "../services/engine": engineStub,
    "../i18n": { t: { trash: { toastDeleted: () => "", toastRestored: () => "", toastPurged: "", toastEmptied: "" }, inspector: { detected: () => "", annotatedHkl: () => "" }, sync: { conflictCount: () => "", syncDone: () => "", resolved: "" } } },
    __window: fakeWindow,
    __localStorage: localStorageStub,
  });
  const hubApiMod = loader.load("services/hubApi.ts", { "./engine": engineStub, __window: fakeWindow, __localStorage: localStorageStub });
  const hubStoreMod = loader.load("features/hub/store.ts", {
    "../echem/folderWatch": { useEcFolderWatchStore: { getState: () => ({ root: { id: 1 } }) } },
    "../../services/hubApi": hubApiMod,
    "../../stores": stores,
    __window: fakeWindow,
    __localStorage: localStorageStub,
  });

  const hub = hubStoreMod.useHubStore;
  const get = hub.getState;
  await get().loadHub(1);
  await get().loadInbox(1);

  // 1. Stale timer must never clear a newer feedback
  const firstId = get().setDockFeedback({ tone: "success", text: "first", undoEntryId: "u1" }, 5000);
  const firstTimerEntry = [...timers.entries()][0];
  assert.ok(firstTimerEntry);
  assert.equal(firstTimerEntry[1].ms, 5000);

  const secondId = get().setDockFeedback({ tone: "warn", text: "second", undoEntryId: null }, 5000);
  assert.notEqual(firstId, secondId);
  // Even if the stale callback fires directly, newer feedback stays intact
  firstTimerEntry[1].cb();
  assert.equal(get().dockFeedback.id, secondId);
  assert.equal(get().dockFeedback.text, "second");

  // Firing the active timer clears feedback
  const activeTimer = [...timers.values()][0];
  activeTimer.cb();
  assert.equal(get().dockFeedback, null);

  // 2. Selecting new items immediately yields/dismisses active dockFeedback
  get().setDockFeedback({ tone: "success", text: "done", undoEntryId: null }, 5000);
  assert.ok(get().dockFeedback);
  const visibleKeys = hubStoreMod.visibleInboxItemKeys(get());
  get().setSelectedItemKeys([visibleKeys[0]]);
  assert.equal(get().dockFeedback, null);

  // 3. Partial batch failure attaches real undoEntryId and warn tone
  const batchRes = await get().batchCreateAndLinkGroups([
    { pool: "xrd", datasetIds: [3], sampleName: "ok-item", newSchemeName: "s20", clientKey: "ok" },
    { pool: "xrd", datasetIds: [999], sampleName: "bad-item", newSchemeName: "s20", clientKey: "bad" },
  ]);
  assert.equal(batchRes.succeededCount, 1);
  assert.equal(batchRes.failedCount, 1);
  assert.equal(get().dockFeedback.tone, "warn");
  assert.ok(get().dockFeedback.undoEntryId);
  assert.equal(get().dockFeedback.undoEntryId, get().undoStack[get().undoStack.length - 1].id);
  assert.ok(get().dockFeedback.text.includes("1 组未完成"));

  // 4. All-failed batch attaches error tone and NO fake undoEntryId
  const allFail = await get().batchCreateAndLinkGroups([
    { pool: "xrd", datasetIds: [999], sampleName: "bad-only", newSchemeName: "s20b", clientKey: "bad" },
  ]);
  assert.equal(allFail.succeededCount, 0);
  assert.equal(get().dockFeedback.tone, "error");
  assert.equal(get().dockFeedback.undoEntryId, null);

  // 5. dismissDockFeedback clears cleanly
  get().dismissDockFeedback();
  assert.equal(get().dockFeedback, null);
});

test("Item 28 B4/M8: inboxOnlyNew is session-only, guards visible keys/submissions, and resets on every exit", async () => {
  const { hubStoreMod } = setupHubEnv();
  const hub = hubStoreMod.useHubStore;
  const get = hub.getState;
  await get().loadHub(1);
  await get().loadInbox(1);

  // Opening the inbox normally must never remember onlyNew.
  get().openInbox("ec", "pending");
  assert.equal(get().inboxOnlyNew, false);
  await new Promise((r) => setTimeout(r, 25));
  assert.equal(get().inboxOnlyNew, false);
  assert.equal(Boolean(get().inboxFilterByView["ec:pending"]?.onlyNew), false);

  // Only the explicit "去收件箱归类" entry enables it.
  get().openInbox("ec", "pending", { onlyNew: true });
  await new Promise((r) => setTimeout(r, 25));
  assert.equal(get().inboxOnlyNew, true);
  assert.equal(get().viewTab, "inbox");
  assert.equal(Boolean(get().inboxFilterByView["ec:pending"]?.onlyNew), false);

  const pending = get().inbox.ecItems.filter((i) => i.state === "pending");
  const newPending = pending.filter((i) => i.changeKind === "new");
  const oldPending = pending.filter((i) => i.changeKind !== "new");
  assert.ok(newPending.length > 0);
  assert.ok(oldPending.length > 0);

  // visibleInboxItemKeys strictly narrows to pending new files.
  const newKeys = newPending.map((i) => i.itemKey);
  const oldKey = oldPending[0].itemKey;
  assert.deepEqual(new Set(hubStoreMod.visibleInboxItemKeys(get())), new Set(newKeys));
  assert.equal(hubStoreMod.visibleInboxItemKeys(get()).includes(oldKey), false);

  // Changing search/health filters inside the same view keeps onlyNew active.
  get().setInboxSearch("");
  get().setInboxOnlyValid(true);
  get().setInboxOnlyValid(false);
  assert.equal(get().inboxOnlyNew, true);

  // Enabling onlyNew reconciles a selection holding hidden old files.
  get().setInboxOnlyNew(false);
  get().setSelectedItemKeys([newKeys[0], oldKey]);
  const removed = get().setInboxOnlyNew(true);
  assert.equal(removed, 1);
  assert.deepEqual(get().selectedItemKeys, [newKeys[0]]);

  // Submission/ignore guards accept only visible new files.
  const ignoredCount = await get().ignoreExplicitItemKeys([newKeys[0], oldKey]);
  assert.equal(ignoredCount, 1);
  assert.deepEqual(get().ignores.map((i) => i.itemKey), [newKeys[0]]);

  // Leaving the inbox via any tab/overview/sample/reopen path resets onlyNew.
  get().openInbox("ec", "pending", { onlyNew: true });
  get().setViewTab("overview");
  assert.equal(get().inboxOnlyNew, false);

  get().openInbox("ec", "pending", { onlyNew: true });
  get().openOverview({ entry: "hub" });
  assert.equal(get().inboxOnlyNew, false);
  assert.equal(get().viewTab, "overview");

  get().openInbox("ec", "pending", { onlyNew: true });
  get().openSample(1);
  assert.equal(get().inboxOnlyNew, false);
  assert.equal(get().viewTab, "archive");

  get().openInbox("ec", "pending", { onlyNew: true });
  get().setViewTab("inbox");
  assert.equal(get().inboxOnlyNew, false);

  get().openInbox("ec", "pending", { onlyNew: true });
  get().openInbox("ec", "pending");
  assert.equal(get().inboxOnlyNew, false);

  // Leaving ec:pending inside the inbox also drops the one-shot intent.
  get().openInbox("ec", "pending", { onlyNew: true });
  get().setInboxState("ignored");
  assert.equal(get().inboxOnlyNew, false);
  get().setInboxState("pending");
  assert.equal(get().inboxOnlyNew, false);
  assert.equal(Boolean(get().inboxFilterByView["ec:pending"]?.onlyNew), false);
});
