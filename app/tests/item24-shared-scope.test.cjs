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
      overrides.__document ?? { querySelector: () => null, activeElement: null },
    );
    return mod.exports;
  }

  return { load };
}

function makeMemoryStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(k, String(v)); },
    removeItem: (k) => { map.delete(k); },
  };
}

function deferred() {
  let resolve;
  const promise = new Promise((r) => { resolve = r; });
  return { promise, resolve };
}

function setupSharedEnv({ foldersHandler, rootId = 1, rootPath = "D:\\科研汇总", version = 3 } = {}) {
  const storage = makeMemoryStorage();
  const windowStub = { setTimeout: () => 1, clearTimeout: () => {} };
  const loader = createModuleLoader();
  const calls = { load: [], inbox: [], count: [], folders: [] };

  const scopeTree = loader.load("features/echem/overview/scopeTree.ts", { __localStorage: storage, __window: windowStub });
  const scopeStorage = loader.load("features/echem/overview/scopeStorage.ts", {
    "./scopeTree": scopeTree,
    __localStorage: storage,
    __window: windowStub,
  });

  const engineStub = {
    DISPLAY_MAX_POINTS: 100,
    engineCommand: async (cmd, payload = {}) => {
      if (cmd === "hub.load") {
        calls.load.push(payload);
        return {
          ok: true,
          data: {
            rootId: payload.rootId ?? rootId,
            rootKey: "r1",
            schemes: [],
            samples: [],
            refs: [],
            xrdLinks: [],
            ecLinks: [],
            ignores: [],
            xrdTagsByDatasetId: {},
            resolvedEcByFileId: {},
            migratedLegacyGroupCount: 0,
          },
        };
      }
      if (cmd === "hub.inbox_load") {
        calls.inbox.push(payload);
        return {
          ok: true,
          data: {
            rootId: payload.rootId ?? rootId,
            rootPath,
            rootVersion: version,
            scopeKey: payload.scopeKey ?? "",
            ...(payload.scopeKeys ? { scopeKeys: payload.scopeKeys } : {}),
            ...(payload.directKeys ? { directKeys: payload.directKeys } : {}),
            ecItems: [],
            ecClusters: [],
            xrdItems: [],
            prescreen: { noDischargeKeys: [], deadCellKeys: [], snapshotDupKeys: [] },
            counts: {
              ecPhysicalPending: 2,
              ecShaDupSkipped: 0,
              ecPending: 2,
              ecLinked: 0,
              ecIgnored: 0,
              ecNoDischargePending: 0,
              ecDeadPending: 0,
              ecSnapshotDupPending: 0,
              ecSnapshotDupAllPending: 0,
              ecValidPending: 2,
              xrdPending: 0,
              xrdLinked: 0,
              xrdIgnored: 0,
            },
          },
        };
      }
      if (cmd === "hub.unlinked_count") {
        calls.count.push(payload);
        const scoped = Boolean(payload.scopeKey || (payload.scopeKeys?.length && payload.scopeKeys[0] !== "") || payload.directKeys?.length);
        const n = scoped ? 2 : 12;
        return {
          ok: true,
          data: {
            rootId: payload.rootId ?? rootId,
            rootPath,
            physicalPendingEcCount: n,
            shaDupSkippedCount: 0,
            totalPendingEcCount: n,
            noDischargePendingCount: 0,
            deadPendingCount: 0,
            snapshotDupPendingCount: 0,
            snapshotDupAllPendingCount: 0,
            strictValidPendingEcCount: n,
            validPendingEcCount: n,
            pendingXrdCount: 0,
            ignoredEcCount: 0,
          },
        };
      }
      return { ok: true, data: {} };
    },
  };

  const stores = loader.load("stores/index.ts", {
    "../services/engine": engineStub,
    "../i18n": { t: { trash: { toastDeleted: () => "", toastRestored: () => "", toastPurged: "", toastEmptied: "" } } },
    __window: windowStub,
    __localStorage: storage,
  });

  const hubApi = loader.load("services/hubApi.ts", {
    "./engine": engineStub,
    __window: windowStub,
    __localStorage: storage,
  });

  const folderWatchStub = {
    useEcFolderWatchStore: {
      getState: () => ({ root: { id: rootId, path: rootPath, version } }),
    },
    ecOverviewFolders: async (rid) => {
      calls.folders.push(rid);
      if (foldersHandler) return foldersHandler(rid);
      return {
        ok: true,
        data: {
          rootId: rid,
          rootName: "科研汇总",
          version,
          rootDirectCounts: { total: 1, cex: 1, cv: 0, eis: 0 },
          totalCounts: { total: 12, cex: 10, cv: 1, eis: 1 },
          folders: [
            { key: "循环", name: "循环", parent: "", depth: 1, directCounts: { total: 2, cex: 2, cv: 0, eis: 0 }, subtreeCounts: { total: 4, cex: 4, cv: 0, eis: 0 } },
            { key: "循环/子批次A", name: "子批次A", parent: "循环", depth: 2, directCounts: { total: 2, cex: 2, cv: 0, eis: 0 }, subtreeCounts: { total: 2, cex: 2, cv: 0, eis: 0 } },
            { key: "阻抗", name: "阻抗", parent: "", depth: 1, directCounts: { total: 2, cex: 0, cv: 0, eis: 2 }, subtreeCounts: { total: 2, cex: 0, cv: 0, eis: 2 } },
          ],
        },
      };
    },
  };

  const hubStoreMod = loader.load("features/hub/store.ts", {
    "../echem/folderWatch": folderWatchStub,
    "../echem/overview/scopeStorage": scopeStorage,
    "../echem/overview/scopeTree": scopeTree,
    "../../services/hubApi": hubApi,
    "../../stores": stores,
    "../copy": loader.load("features/hub/copy.ts"),
    __window: windowStub,
    __localStorage: storage,
  });

  return { storage, scopeTree, scopeStorage, stores, hubStoreMod, calls, loader };
}

test("Item 24: Overview applyScope immediately syncs Hub scope, unlinkedCount, inbox, TopBar preservation, and localStorage", async () => {
  const { storage, scopeStorage, stores, hubStoreMod, calls } = setupSharedEnv();
  const sel = stores.useSelectionStore;
  const hub = hubStoreMod.useHubStore;

  // Initial state: user is on Overview, Hub already initialized on root
  sel.getState().selectOverview({
    rootId: 1,
    scopeKey: "",
    scopeName: "整个总文件夹",
    version: 3,
    scopeKeys: [""],
    directKeys: [],
    customScope: false,
  });
  await hub.getState().loadHub(1);
  assert.equal(hub.getState().unlinkedCount.validPendingEcCount, 12);

  // User picks multi-folder scope in Overview and clicks Apply
  const multiTarget = {
    rootId: 1,
    scopeKey: "",
    scopeName: "阻抗 等 2 项",
    version: 3,
    scopeKeys: ["阻抗"],
    directKeys: ["循环/子批次A"],
    customScope: true,
  };
  sel.getState().selectOverview(multiTarget);
  hub.getState().applyScope(multiTarget, { persist: true });
  await new Promise((r) => setTimeout(r, 20));

  // Immediately synced WITHOUT clicking "去收件箱归类"
  assert.deepEqual(hub.getState().inboxScopeKeys, ["阻抗"]);
  assert.deepEqual(hub.getState().inboxDirectKeys, ["循环/子批次A"]);
  assert.equal(hub.getState().unlinkedCount.validPendingEcCount, 2);
  assert.deepEqual(scopeStorage.readSavedCustomScope(1, storage), {
    scopeKeys: ["阻抗"],
    directKeys: ["循环/子批次A"],
  });

  // Clicking TopBar "待归类 N" calls openInbox with NO explicit scope -> must preserve multi-scope!
  hub.getState().openInbox("ec", "pending");
  await new Promise((r) => setTimeout(r, 25));
  assert.deepEqual(hub.getState().inboxScopeKeys, ["阻抗"]);
  assert.deepEqual(hub.getState().inboxDirectKeys, ["循环/子批次A"]);
  const lastInboxCall = calls.inbox[calls.inbox.length - 1];
  assert.deepEqual(lastInboxCall.scopeKeys, ["阻抗"]);
  assert.deepEqual(lastInboxCall.directKeys, ["循环/子批次A"]);
});

test("Item 24: bidirectional sync from Sample Hub updates overviewTarget and localStorage without leaving Hub workspace", async () => {
  const { storage, scopeStorage, stores, hubStoreMod } = setupSharedEnv();
  const sel = stores.useSelectionStore;
  const hub = hubStoreMod.useHubStore;

  sel.getState().selectHub();
  assert.equal(sel.getState().activeWorkspace, "hub");

  // User picks a subfolder inside Sample Hub
  hub.getState().applyScope({
    rootId: 1,
    scopeKey: "循环/子批次A",
    scopeKeys: ["循环/子批次A"],
    directKeys: [],
    version: 3,
  }, { persist: true, reloadInbox: true });
  await new Promise((r) => setTimeout(r, 20));

  // Must NOT yank user away from Hub workspace!
  assert.equal(sel.getState().activeWorkspace, "hub");
  assert.equal(sel.getState().overviewTarget.scopeKey, "循环/子批次A");
  assert.deepEqual(sel.getState().overviewTarget.scopeKeys, ["循环/子批次A"]);
  assert.deepEqual(scopeStorage.readSavedCustomScope(1, storage), {
    scopeKeys: ["循环/子批次A"],
    directKeys: [],
  });

  // User clicks quick clear ("回到整个总文件夹") inside Sample Hub
  hub.getState().clearInboxScope();
  await new Promise((r) => setTimeout(r, 20));

  assert.equal(sel.getState().activeWorkspace, "hub");
  assert.equal(hub.getState().inboxScopeKey, "");
  assert.equal(hub.getState().inboxScopeKeys, undefined);
  assert.equal(hub.getState().inboxDirectKeys, undefined);
  assert.equal(sel.getState().overviewTarget.scopeKey, "");
  assert.deepEqual(sel.getState().overviewTarget.scopeKeys, [""]);
  assert.equal(sel.getState().overviewTarget.customScope, false);
  assert.equal(scopeStorage.readSavedCustomScope(1, storage), null);
});

test("Item 24: restart / rootId resolution restores persisted scope and prunes deleted folders for BOTH Hub and Overview", async () => {
  const dFolders = deferred();
  const { storage, scopeStorage, stores, hubStoreMod, calls } = setupSharedEnv({
    foldersHandler: () => dFolders.promise,
  });
  const sel = stores.useSelectionStore;
  const hub = hubStoreMod.useHubStore;

  // Simulate saved scope containing one existing dir + one deleted dir
  scopeStorage.saveCustomScope(1, { scopeKeys: ["阻抗", "已删除目录"], directKeys: [] }, storage);

  // App startup: loadHub(null) resolves rootId = 1
  await hub.getState().loadHub(null);

  // Immediately restores provisional saved scope (never flashes root!)
  assert.deepEqual([...hub.getState().inboxScopeKeys].sort(), ["已删除目录", "阻抗"].sort());
  assert.deepEqual([...sel.getState().overviewTarget.scopeKeys].sort(), ["已删除目录", "阻抗"].sort());
  assert.equal(calls.folders.length, 1);

  // Now folder scan check returns without "已删除目录"
  dFolders.resolve({
    ok: true,
    data: {
      rootId: 1,
      rootName: "科研汇总",
      version: 4,
      rootDirectCounts: { total: 0, cex: 0, cv: 0, eis: 0 },
      totalCounts: { total: 2, cex: 0, cv: 0, eis: 2 },
      folders: [
        { key: "阻抗", name: "阻抗", parent: "", depth: 1, directCounts: { total: 2, cex: 0, cv: 0, eis: 2 }, subtreeCounts: { total: 2, cex: 0, cv: 0, eis: 2 } },
      ],
    },
  });
  await new Promise((r) => setTimeout(r, 25));

  // Pruned in Hub, Overview, and persisted localStorage!
  assert.deepEqual(hub.getState().inboxScopeKeys, ["阻抗"]);
  assert.deepEqual(sel.getState().overviewTarget.scopeKeys, ["阻抗"]);
  assert.equal(sel.getState().overviewTarget.version, 4);
  assert.deepEqual(scopeStorage.readSavedCustomScope(1, storage), {
    scopeKeys: ["阻抗"],
    directKeys: [],
  });
});

test("Item 24: startup sequence where loadHub(null) returns null then unlinked_count resolves rootId restores saved scope without flashing root", async () => {
  const storage = makeMemoryStorage();
  const windowStub = { setTimeout: () => 1, clearTimeout: () => {} };
  const loader = createModuleLoader();
  const calls = { load: [], count: [], folders: [] };

  const scopeTree = loader.load("features/echem/overview/scopeTree.ts", { __localStorage: storage, __window: windowStub });
  const scopeStorage = loader.load("features/echem/overview/scopeStorage.ts", {
    "./scopeTree": scopeTree,
    __localStorage: storage,
    __window: windowStub,
  });
  scopeStorage.saveCustomScope(1, { scopeKeys: ["循环/子批次A", "阻抗"], directKeys: [] }, storage);

  const engineStub = {
    DISPLAY_MAX_POINTS: 100,
    engineCommand: async (cmd, payload = {}) => {
      if (cmd === "hub.load") {
        calls.load.push(payload);
        // Simulate mockHub returning null for rootId: null before folderWatch.init() finishes
        return {
          ok: true,
          data: {
            rootId: payload.rootId ?? null,
            rootKey: "r1",
            schemes: [],
            samples: [],
            refs: [],
            xrdLinks: [],
            ecLinks: [],
            ignores: [],
            xrdTagsByDatasetId: {},
            resolvedEcByFileId: {},
            migratedLegacyGroupCount: 0,
          },
        };
      }
      if (cmd === "hub.unlinked_count") {
        calls.count.push(payload);
        const scoped = Boolean(payload.scopeKey || (payload.scopeKeys?.length && payload.scopeKeys[0] !== "") || payload.directKeys?.length);
        const n = scoped ? 2 : 12;
        return {
          ok: true,
          data: {
            rootId: payload.rootId ?? 1,
            rootPath: "D:\\科研汇总",
            physicalPendingEcCount: n,
            shaDupSkippedCount: 0,
            totalPendingEcCount: n,
            noDischargePendingCount: 0,
            deadPendingCount: 0,
            snapshotDupPendingCount: 0,
            snapshotDupAllPendingCount: 0,
            strictValidPendingEcCount: n,
            validPendingEcCount: n,
            pendingXrdCount: 0,
            ignoredEcCount: 0,
          },
        };
      }
      return { ok: true, data: {} };
    },
  };

  const stores = loader.load("stores/index.ts", {
    "../services/engine": engineStub,
    "../i18n": { t: { trash: { toastDeleted: () => "", toastRestored: () => "", toastPurged: "", toastEmptied: "" } } },
    __window: windowStub,
    __localStorage: storage,
  });
  const hubApi = loader.load("services/hubApi.ts", { "./engine": engineStub, __window: windowStub, __localStorage: storage });
  let watchRoot = null;
  const folderWatchStub = {
    useEcFolderWatchStore: { getState: () => ({ root: watchRoot }) },
    ecOverviewFolders: async (rid) => {
      calls.folders.push(rid);
      return {
        ok: true,
        data: {
          rootId: rid,
          rootName: "科研汇总",
          version: 3,
          rootDirectCounts: { total: 1, cex: 1, cv: 0, eis: 0 },
          totalCounts: { total: 12, cex: 10, cv: 1, eis: 1 },
          folders: [
            { key: "循环", name: "循环", parent: "", depth: 1, directCounts: { total: 2, cex: 2, cv: 0, eis: 0 }, subtreeCounts: { total: 4, cex: 4, cv: 0, eis: 0 } },
            { key: "循环/子批次A", name: "子批次A", parent: "循环", depth: 2, directCounts: { total: 2, cex: 2, cv: 0, eis: 0 }, subtreeCounts: { total: 2, cex: 2, cv: 0, eis: 0 } },
            { key: "阻抗", name: "阻抗", parent: "", depth: 1, directCounts: { total: 2, cex: 0, cv: 0, eis: 2 }, subtreeCounts: { total: 2, cex: 0, cv: 0, eis: 2 } },
          ],
        },
      };
    },
  };
  const hubStoreMod = loader.load("features/hub/store.ts", {
    "../echem/folderWatch": folderWatchStub,
    "../echem/overview/scopeStorage": scopeStorage,
    "../echem/overview/scopeTree": scopeTree,
    "../../services/hubApi": hubApi,
    "../../stores": stores,
    "../copy": loader.load("features/hub/copy.ts"),
    __window: windowStub,
    __localStorage: storage,
  });

  const hub = hubStoreMod.useHubStore;
  const sel = stores.useSelectionStore;

  await hub.getState().loadHub();
  await new Promise((r) => setTimeout(r, 25));

  assert.equal(hub.getState().rootId, 1);
  assert.deepEqual([...hub.getState().inboxScopeKeys].sort(), ["循环/子批次A", "阻抗"].sort());
  assert.deepEqual([...sel.getState().overviewTarget.scopeKeys].sort(), ["循环/子批次A", "阻抗"].sort());
  assert.equal(hub.getState().unlinkedCount.validPendingEcCount, 2);

  // Now folderWatch.init() resolves and invokes setWatchRoot(1, { reload: true })
  watchRoot = { id: 1, path: "D:\\科研汇总", version: 3 };
  hub.getState().setWatchRoot(1, { reload: true });
  await new Promise((r) => setTimeout(r, 25));

  assert.deepEqual([...hub.getState().inboxScopeKeys].sort(), ["循环/子批次A", "阻抗"].sort());
  assert.deepEqual([...sel.getState().overviewTarget.scopeKeys].sort(), ["循环/子批次A", "阻抗"].sort());
  assert.equal(hub.getState().unlinkedCount.validPendingEcCount, 2);
});

test("Item 24: multi-scope legacy fallback in hub/inbox/model.ts filters accurately", () => {
  const loader = createModuleLoader();
  const model = loader.load("features/hub/inbox/model.ts");
  const inbox = {
    rootId: 1,
    scopeKey: "",
    ecItems: [
      { itemKey: "ec:1", digest: "1", folderPath: "循环/子批次A", relativePath: "循环/子批次A/a.cex", fileName: "a.cex", state: "pending", kind: "cex" },
      { itemKey: "ec:2", digest: "2", folderPath: "循环/子批次A/复测", relativePath: "循环/子批次A/复测/b.cex", fileName: "b.cex", state: "pending", kind: "cex" },
      { itemKey: "ec:3", digest: "3", folderPath: "阻抗", relativePath: "阻抗/c.txt", fileName: "c.txt", state: "pending", kind: "EIS" },
      { itemKey: "ec:4", digest: "4", folderPath: "伏安", relativePath: "伏安/d.txt", fileName: "d.txt", state: "pending", kind: "CV" },
    ],
    ecClusters: [],
    xrdItems: [],
  };
  const packs = model.inboxPacks({
    rootId: 1,
    inbox,
    inboxPool: "ec",
    inboxState: "pending",
    inboxSearch: "",
    inboxOnlyConflict: false,
    inboxOnlyValid: false,
    inboxScopeKey: "",
    inboxScopeKeys: ["阻抗"],
    inboxDirectKeys: ["循环/子批次A"],
  });
  const keys = packs.flatMap((p) => p.keys).sort();
  assert.deepEqual(keys, ["ec:1", "ec:3"]);
});

test("Item 24: modified files follow hygiene rules (no Object.hasOwn, no console.log, no forbidden clock text)", () => {
  const files = [
    "stores/index.ts",
    "features/hub/store.ts",
    "features/hub/SampleDetailPane.tsx",
    "features/hub/inbox/InboxToolbar.tsx",
    "features/hub/inbox/OverviewFloatPopover.tsx",
    "features/hub/inbox/model.ts",
    "features/echem/EcFolderSidebar.tsx",
    "features/echem/overview/ScopePickerPopover.tsx",
    "features/echem/overview/Panel.tsx",
    "features/echem/overview/store.ts",
  ];
  for (const rel of files) {
    const src = readFileSync(path.join(__dirname, "../src", rel), "utf8");
    assert.equal(src.includes("Object.hasOwn"), false, `${rel} must not use Object.hasOwn`);
    assert.equal(/\bconsole\.log\s*\(/.test(src), false, `${rel} must not call console.log`);
    assert.equal(src.includes("时钟异常"), false, `${rel} must not contain Clock Anomaly UI text`);
  }
});
