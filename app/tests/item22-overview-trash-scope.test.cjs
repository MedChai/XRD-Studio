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
      if (name === "./scopeTree" || name === "../features/echem/overview/scopeTree") {
        return loadTs("features/echem/overview/scopeTree.ts");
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

const i18n = loadTs("i18n/zh.ts", { "../../package.json": require("../package.json") });
const model = loadTs("features/echem/overview/model.ts", { "../../../i18n": i18n });
const rep = loadTs("features/echem/overview/replicates.ts", { "./model": model });
const scopeTree = loadTs("features/echem/overview/scopeTree.ts");
const scopeStorage = loadTs("features/echem/overview/scopeStorage.ts", { "./scopeTree": scopeTree });

function makeMemoryStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(k, String(v)); },
    removeItem: (k) => { map.delete(k); },
  };
}

function makeFoldersFixture() {
  return {
    rootId: 1,
    rootName: "科研汇总",
    version: 3,
    rootDirectCounts: { total: 2, cex: 1, cv: 1, eis: 0 },
    totalCounts: { total: 10, cex: 8, cv: 1, eis: 1 },
    folders: [
      { key: "AM10", name: "AM10", parent: "", depth: 1, directCounts: { total: 0, cex: 0, cv: 0, eis: 0 }, subtreeCounts: { total: 2, cex: 2, cv: 0, eis: 0 } },
      { key: "AM10/B1", name: "B1", parent: "AM10", depth: 2, directCounts: { total: 2, cex: 2, cv: 0, eis: 0 }, subtreeCounts: { total: 2, cex: 2, cv: 0, eis: 0 } },
      { key: "Nb1", name: "Nb1", parent: "", depth: 1, directCounts: { total: 0, cex: 0, cv: 0, eis: 0 }, subtreeCounts: { total: 6, cex: 5, cv: 0, eis: 1 } },
      // 混合目录：自身有 4 个直属文件 + 1 个子目录 NewSub（2 个文件）
      { key: "Nb1/Mix", name: "Mix", parent: "Nb1", depth: 2, directCounts: { total: 4, cex: 3, cv: 0, eis: 1 }, subtreeCounts: { total: 6, cex: 5, cv: 0, eis: 1 } },
      { key: "Nb1/Mix/NewSub", name: "NewSub", parent: "Nb1/Mix", depth: 3, directCounts: { total: 2, cex: 2, cv: 0, eis: 0 }, subtreeCounts: { total: 2, cex: 2, cv: 0, eis: 0 } },
      // 空目录：0 文件
      { key: "Nb1/Empty", name: "Empty", parent: "Nb1", depth: 2, directCounts: { total: 0, cex: 0, cv: 0, eis: 0 }, subtreeCounts: { total: 0, cex: 0, cv: 0, eis: 0 } },
    ],
  };
}

function makeCexRow(fileId, overrides = {}) {
  const summary = {
    channel: `00${(fileId % 9) + 1}`,
    barcode: `BC${fileId}`,
    batch: "B1",
    startTime: `2026-12-01 09:${String(fileId % 60).padStart(2, "0")}:00`,
    endTime: "2026-12-10 09:00:00",
    massMg: 2.0,
    totalCycles: 100,
    cutoffCycle: null,
    cutoffReached: null,
    cutoffNote: null,
    excludeLastCycle: false,
    lastCycleExcluded: false,
    lastCycleMayBeRunning: false,
    baseCycle: 4,
    autoBaseCycle: 4,
    isBaseAuto: true,
    baseReason: "auto",
    endCycle: 100,
    firstQCharge: 0.4,
    firstQDischarge: 0.36,
    firstSqCharge: 200,
    firstSqDischarge: 180,
    ice: 90,
    firstV50: 3.8,
    activationCount: 3,
    activationRange: "1-3",
    activationLastDischargeSq: 180,
    activationLastDischargeQ: 0.36,
    activationAvgDischargeSq: 180,
    activationAvgDischargeQ: 0.36,
    activationAvgCe: 90,
    programType: "cycling",
    programTypeLabel: "常规循环",
    plannedRateC: 0.5,
    plannedRateLabel: "0.5C",
    voltageWindow: "2.7–4.3V",
    healthFlag: "ok",
    healthReasons: [],
    baseSqDischarge: 175,
    baseQDischarge: 0.35,
    endSqDischarge: 155,
    endQDischarge: 0.31,
    retention: 88.5,
    meanEfficiency: 99.6,
    ceCount: 97,
    baseV50: 3.8,
    lastV50: 3.7,
    voltageDecayMv: 100,
    baseMeanDischargeVoltage: 3.77,
    lastMeanDischargeVoltage: 3.67,
    rateStages: [{ stageIndex: 1, rateKey: "0.5C#1", label: "0.5C", currentMa: 0.2, specificCurrentMaG: 100, cRate: 0.5, startCycle: 4, endCycle: 100, cycleCount: 97, meanDischargeSq: 165, meanDischargeQ: 0.33, stdDischargeSq: 5 }],
    mixedCycles: [],
    warnings: [],
    ...(overrides.summary ?? {}),
  };
  return {
    fileId,
    path: `D:\\data\\${overrides.relativePath ?? `AM10/cell_${fileId}.cex`}`,
    relativePath: overrides.relativePath ?? `AM10/cell_${fileId}.cex`,
    folderPath: overrides.folderPath ?? "AM10",
    fileName: overrides.fileName ?? `cell_${fileId}.cex`,
    kind: overrides.kind ?? "cex",
    digest: overrides.digest ?? `d${String(fileId).padStart(63, "0")}`,
    size: 100000,
    mtimeNs: 1000000,
    state: overrides.state ?? "ok",
    stale: false,
    summary,
  };
}

function makeAnn(digest, overrides = {}) {
  return {
    digest,
    starred: false,
    starredAt: null,
    excluded: false,
    excludeReason: "",
    excludedAt: null,
    restoredAt: null,
    excludeHistory: [],
    note: "",
    canonicalRelPath: null,
    lastRelPath: "AM10/cell.cex",
    lastFileName: "cell.cex",
    updatedAt: "2026-12-22T00:00:00Z",
    ...overrides,
  };
}

test("Item 22 scopeTree: tri-state, mixed folder directKeys, root direct files, and ancestor dedup", () => {
  const resp = makeFoldersFixture();
  const tree = scopeTree.buildScopeTree(resp);

  // Root direct files leaf exists at top
  assert.equal(tree.roots[0].id, scopeTree.ROOT_DIRECT_LEAF_ID);
  assert.equal(tree.roots[0].directCounts.total, 2);

  const nb1Node = tree.nodeMap.get("folder:Nb1");
  const mixNode = tree.nodeMap.get("folder:Nb1/Mix");
  const newSubNode = tree.nodeMap.get("folder:Nb1/Mix/NewSub");
  const emptyNode = tree.nodeMap.get("folder:Nb1/Empty");
  assert.ok(mixNode.children.some((c) => c.kind === "direct" && c.name === "本层直属文件" && c.directCounts.total === 4));
  assert.equal(emptyNode.children.length, 0);

  // Check whole Mix -> uncheck NewSub -> Mix is indeterminate, directKeys keeps Nb1/Mix!
  let selected = scopeTree.toggleNodeSelection(mixNode, new Set());
  assert.equal(scopeTree.computeCheckState(mixNode, selected), "checked");
  assert.equal(scopeTree.computeCheckState(nb1Node, selected), "indeterminate");

  selected = scopeTree.toggleNodeSelection(newSubNode, selected);
  assert.equal(scopeTree.computeCheckState(mixNode, selected), "indeterminate");
  const reduced = scopeTree.reduceSelectionToScopeParams(resp, selected);
  assert.deepEqual(reduced.scopeKeys, []);
  assert.deepEqual(reduced.directKeys, ["Nb1/Mix"]);
  assert.equal(reduced.totalFiles, 4);
  assert.equal(reduced.isWholeRoot, false);

  // Add root direct files + AM10 -> exact minimal params & matchesScopeFilter
  selected = scopeTree.toggleNodeSelection(tree.roots[0], selected);
  selected = scopeTree.toggleNodeSelection(tree.nodeMap.get("folder:AM10"), selected);
  const reduced2 = scopeTree.reduceSelectionToScopeParams(resp, selected);
  assert.deepEqual(reduced2.scopeKeys, ["AM10"]);
  assert.deepEqual(reduced2.directKeys, ["", "Nb1/Mix"]);
  assert.equal(reduced2.totalFiles, 8);

  assert.equal(scopeTree.matchesScopeFilter("", reduced2), true);
  assert.equal(scopeTree.matchesScopeFilter("AM10/B1", reduced2), true);
  assert.equal(scopeTree.matchesScopeFilter("Nb1/Mix", reduced2), true);
  assert.equal(scopeTree.matchesScopeFilter("Nb1/Mix/NewSub", reduced2), false);

  // Round-trip expandScopeToLeaves
  const roundTrip = scopeTree.expandScopeToLeaves(resp, reduced2);
  assert.deepEqual([...roundTrip].sort(), [...selected].sort());

  // Ancestor deduplication
  assert.deepEqual(scopeTree.normalizeMultiScope(["AM10/B1", "AM10"], ["AM10/B1"]), {
    scopeKeys: ["AM10"],
    directKeys: [],
  });
  assert.deepEqual(scopeTree.normalizeMultiScope(["AM10", ""], ["Nb1/Mix"]), {
    scopeKeys: [""],
    directKeys: [],
  });

  // Order-independent encoding
  const k1 = scopeTree.encodeScopeKey({ scopeKey: "", scopeKeys: ["Nb1", "AM10"], directKeys: ["", "Nb1/Mix"] });
  const k2 = scopeTree.encodeScopeKey({ scopeKey: "", scopeKeys: ["AM10", "Nb1"], directKeys: ["Nb1/Mix", ""] });
  assert.equal(k1, k2);
  assert.equal(scopeTree.formatScopeLabel({ scopeKey: "", scopeName: "", scopeKeys: ["AM10"], directKeys: [] }), "AM10");
  assert.match(scopeTree.formatScopeLabel({ scopeKey: "", scopeName: "", scopeKeys: ["AM10"], directKeys: ["Nb1/Mix"] }), /AM10 等 2 项/);

  // Filter tree: search auto-expands ancestors; onlyWithFiles hides empty folder
  const filteredSearch = scopeTree.filterScopeTree(tree.roots, "NewSub", true);
  assert.equal(filteredSearch.autoExpandIds.has("folder:Nb1"), true);
  assert.equal(filteredSearch.autoExpandIds.has("folder:Nb1/Mix"), true);
  const filteredNonEmpty = scopeTree.filterScopeTree(tree.roots, "", true);
  const nb1Filtered = filteredNonEmpty.nodes.find((n) => n.key === "Nb1");
  assert.equal(nb1Filtered.children.some((c) => c.key === "Nb1/Empty"), false);

  // pruneDeletedScopes drops missing dirs and falls back to whole root when all deleted
  const prunedPartial = scopeTree.pruneDeletedScopes(resp, { scopeKeys: ["AM10", "Deleted"], directKeys: ["Nb1/Mix", "Gone"] });
  assert.deepEqual(prunedPartial.scopeKeys, ["AM10"]);
  assert.deepEqual(prunedPartial.directKeys, ["Nb1/Mix"]);
  assert.equal(prunedPartial.prunedCount, 2);
  assert.equal(prunedPartial.fellBackToRoot, false);

  const prunedAll = scopeTree.pruneDeletedScopes(resp, { scopeKeys: ["Gone1", "Gone2"], directKeys: [] });
  assert.deepEqual(prunedAll.scopeKeys, [""]);
  assert.deepEqual(prunedAll.directKeys, []);
  assert.equal(prunedAll.fellBackToRoot, true);
});

test("Item 22 scopeStorage persists per rootId and clears on whole root", () => {
  const storage = makeMemoryStorage();
  scopeStorage.saveCustomScope(1, { scopeKeys: ["AM10"], directKeys: ["Nb1/Mix"] }, storage);
  scopeStorage.saveCustomScope(2, { scopeKeys: ["Nb1"], directKeys: [] }, storage);

  assert.deepEqual(scopeStorage.readSavedCustomScope(1, storage), { scopeKeys: ["AM10"], directKeys: ["Nb1/Mix"] });
  assert.deepEqual(scopeStorage.readSavedCustomScope(2, storage), { scopeKeys: ["Nb1"], directKeys: [] });
  assert.equal(scopeStorage.readSavedCustomScope(99, storage), null);

  scopeStorage.saveCustomScope(1, { scopeKeys: [""], directKeys: [] }, storage);
  assert.equal(scopeStorage.readSavedCustomScope(1, storage), null);
  scopeStorage.clearSavedCustomScope(2, storage);
  assert.equal(scopeStorage.readSavedCustomScope(2, storage), null);
});

test("Item 22 exclusion: cex/CV/EIS all excluded cleanly, replicate never includes excluded, export keeps traceability", () => {
  const d1 = "1".repeat(64);
  const d2 = "2".repeat(64);
  const d3 = "3".repeat(64);
  const dCv = "c".repeat(64);
  const dEis = "e".repeat(64);
  const dOffline = "f".repeat(64);

  const rows = [
    makeCexRow(1, { digest: d1, fileName: "good_05c.cex", summary: { plannedRateC: 0.5, plannedRateLabel: "0.5C", endSqDischarge: 160 } }),
    makeCexRow(2, { digest: d2, fileName: "bad_05c.cex", summary: { plannedRateC: 0.5, plannedRateLabel: "0.5C", endSqDischarge: 50 } }),
    // 整个 1C 桶全被剔除：不应塞回 0.5C 桶 members，但要保留在 excludedCount & 导出明细！
    makeCexRow(3, { digest: d3, fileName: "bad_1c.cex", summary: { plannedRateC: 1.0, plannedRateLabel: "1C", endSqDischarge: 30 } }),
    { fileId: 4, path: "D:\\cv.txt", relativePath: "伏安/cv.txt", folderPath: "伏安", fileName: "cv.txt", kind: "CV", digest: dCv, size: 100, mtimeNs: 1, state: "ok", stale: false },
    { fileId: 5, path: "D:\\eis.txt", relativePath: "阻抗/eis.txt", folderPath: "阻抗", fileName: "eis.txt", kind: "EIS", digest: dEis, size: 100, mtimeNs: 1, state: "ok", stale: false },
  ];

  const meta = {
    rootId: 1,
    rootKey: "d:\\data",
    annotationsByDigest: {
      [d2]: makeAnn(d2, { excluded: true, excludeReason: "短路/漏液", lastFileName: "bad_05c.cex", lastKind: "cex" }),
      [d3]: makeAnn(d3, { excluded: true, excludeReason: "容量异常", lastFileName: "bad_1c.cex", lastKind: "cex" }),
      [dCv]: makeAnn(dCv, { excluded: true, excludeReason: "接触不良", lastFileName: "cv.txt", lastRelPath: "伏安/cv.txt", lastKind: "CV" }),
      [dEis]: makeAnn(dEis, { excluded: true, excludeReason: "测试中断", lastFileName: "eis.txt", lastRelPath: "阻抗/eis.txt" }),
      [dOffline]: makeAnn(dOffline, { excluded: true, excludeReason: "旧数据", lastFileName: "old_gone.cex", lastRelPath: "其他/old_gone.cex" }),
    },
    resolvedByFileId: {},
    groups: [],
    groupPrefs: {},
  };

  assert.equal(rep.isRowExcluded(rows[0], meta), false);
  assert.equal(rep.isRowExcluded(rows[1], meta), true);
  assert.equal(rep.isRowExcluded(rows[3], meta), true);
  assert.equal(rep.isRowExcluded(rows[4], meta), true);
  assert.equal(rep.inferAnnotationKind(meta.annotationsByDigest[dEis]), "EIS");
  assert.equal(rep.inferAnnotationKind(meta.annotationsByDigest[dCv]), "CV");

  // Replicate stats: even with includeExcluded:true, excluded cells NEVER enter denominator
  const hubContext = {
    schemes: [{ id: 1, uuid: "s1", name: "方案一", color: "#2563eb", note: "", sortOrder: 0, createdAt: "", updatedAt: "" }],
    samples: [{ id: 10, uuid: "p1", schemeId: 1, name: "AM10", formula: "", processNote: "", color: "#2563eb", sortOrder: 0, createdAt: "", updatedAt: "" }],
    refs: [],
    resolvedEcByFileId: {
      1: { fileId: 1, digest: d1, matchedDigest: d1, matchSource: "digest", sampleId: 10, ignored: false },
      2: { fileId: 2, digest: d2, matchedDigest: d2, matchSource: "digest", sampleId: 10, ignored: false },
      3: { fileId: 3, digest: d3, matchedDigest: d3, matchSource: "digest", sampleId: 10, ignored: false },
    },
  };
  const stats = rep.computeReplicateStats(rows.slice(0, 3), meta, {
    options: model.DEFAULT_OVERVIEW_OPTIONS,
    hubContext,
    includeExcluded: true,
  });
  assert.equal(stats.buckets.length, 1);
  const bucket = stats.buckets[0];
  assert.equal(bucket.n, 1);
  assert.equal(bucket.stats.endSqDischarge.mean, 160);
  assert.equal(bucket.excludedCount, 2);
  assert.equal(bucket.members.some((m) => m.row.fileId === 3), false, "all-excluded bucket must NOT be stuffed back into active bucket members");
  assert.equal(stats.excludedOnlyMembers.length, 1);
  assert.equal(stats.excludedOnlyMembers[0].member.row.fileId, 3);

  const exported = rep.buildReplicateExportPayload(stats, {
    scopeName: "AM10",
    tableRate: "",
    programTypeFilter: "all",
    isolateProgramInReplicate: true,
    splitByRate: true,
    includeExcluded: false,
    options: model.DEFAULT_OVERVIEW_OPTIONS,
    exportedAt: "2026-12-22T00:00:00Z",
  });
  assert.equal(exported.summarySheet.rows.length, 1);
  assert.equal(exported.detailSheet.rows.length, 3, "detail sheet must retain all excluded cells for traceability");
  assert.ok(exported.metaSheet.rows.some(([k, v]) => k === "已剔除总数" && v === 2));

  // ExclusionBinDialog entry builder: current vs all
  const emptyMod = new Proxy({}, { get: () => () => null });
  const binMod = loadTs("features/echem/overview/ExclusionBinDialog.tsx", {
    "@radix-ui/react-dialog": emptyMod,
    "lucide-react": emptyMod,
    "../../../components/cn": { cn: (...xs) => xs.filter(Boolean).join(" ") },
    "../../../components/controls": emptyMod,
    "../../../stores": emptyMod,
    "./model": model,
    "./replicates": rep,
    "./store": emptyMod,
  });
  const binCurrent = binMod.buildExclusionBinEntries({ rows, meta, sampleNameByFileId: new Map([[2, "AM10"]]), scope: "current" });
  assert.equal(binCurrent.currentCount, 4);
  assert.equal(binCurrent.allCount, 5);
  assert.equal(binCurrent.entries.length, 4);
  assert.equal(binCurrent.entries.find((e) => e.digest === d2).sampleName, "AM10");
  assert.equal(binCurrent.entries.find((e) => e.digest === dEis).kind, "EIS");

  const binAll = binMod.buildExclusionBinEntries({ rows, meta, sampleNameByFileId: new Map(), scope: "all" });
  assert.equal(binAll.entries.length, 5);
  const offline = binAll.entries.find((e) => e.digest === dOffline);
  assert.equal(offline.availability, "out_of_scope");
});

test("Item 22 mocks: ec.overview_folders, multi-scope overview_list/meta_load, lastKind, and excluded unlinked deduction", () => {
  const storage = makeMemoryStorage();
  const prevStorage = global.localStorage;
  global.localStorage = storage;
  try {
    const ecMod = loadTs("services/mockEcFolder.ts", {}, { localStorage: storage });
    const hubMod = loadTs("services/mockHub.ts", { "./mockEcFolder": ecMod }, { localStorage: storage });

    const sel = ecMod.mockEcFolder("ec.watch_select", { path: "D:\\DemoRoot" });
    assert.equal(sel.ok, true);
    const rootId = sel.data.root.id;

    // 1. ec.overview_folders includes mixed folder (循环/子批次A) and empty folder (循环/空目录)
    const foldersRes = ecMod.mockEcFolder("ec.overview_folders", { rootId });
    assert.equal(foldersRes.ok, true);
    const mix = foldersRes.data.folders.find((f) => f.key === "循环/子批次A");
    const empty = foldersRes.data.folders.find((f) => f.key === "循环/空目录");
    assert.ok(mix && mix.directCounts.total > 0 && mix.subtreeCounts.total > mix.directCounts.total);
    assert.ok(empty && empty.directCounts.total === 0 && empty.subtreeCounts.total === 0);

    // 2. Multi-scope directKeys vs scopeKeys
    const listDirect = ecMod.mockEcFolder("ec.overview_list", { rootId, scopeKeys: [], directKeys: ["循环/子批次A"] });
    assert.equal(listDirect.ok, true);
    assert.equal(listDirect.data.items.length, 1);
    assert.equal(listDirect.data.items[0].fileId, 20);

    const listCombo = ecMod.mockEcFolder("ec.overview_list", { rootId, scopeKeys: ["阻抗"], directKeys: ["循环/子批次A"] });
    assert.equal(listCombo.ok, true);
    // id: 7 在 mock 中 introduced=2，watch_select 初始 version=0 时仅可见 id: 8 与 id: 20
    const ids = listCombo.data.items.map((x) => x.fileId).sort((a, b) => a - b);
    assert.deepEqual(ids, [8, 20]);

    // 3. lastKind inferred & saved on CV/EIS annotate
    const annCv = ecMod.mockEcFolder("ec.replicate_annotate", {
      rootId,
      items: [{ digest: "demo-cv-01", excluded: true, excludeReason: "接触不良", fileName: "CV01.txt" }],
    });
    assert.equal(annCv.ok, true);
    assert.equal(annCv.data.updated[0].lastKind, "CV");

    // 4. hub.unlinked_count deducts excluded unlinked EC files and respects multi-scope
    const before = hubMod.mockHub("hub.unlinked_count", { rootId, scopeKeys: ["AlMg-10"] });
    assert.equal(before.ok, true);
    const beforeTotal = before.data.totalPendingEcCount;

    // hub-demo-am10-05c-1 已归属样品，应不影响待归类数；未归类的 hub-demo-am10-gitt-1 剔除后应扣减并在恢复后回归
    ecMod.mockEcFolder("ec.replicate_annotate", {
      rootId,
      items: [{ digest: "hub-demo-am10-gitt-1", excluded: true, excludeReason: "短路/漏液", fileName: "AM10-10_GITT_004_2.cex" }],
    });
    const after = hubMod.mockHub("hub.unlinked_count", { rootId, scopeKeys: ["AlMg-10"] });
    assert.equal(after.ok, true);
    assert.equal(after.data.totalPendingEcCount, beforeTotal - 1);
    assert.equal(after.data.excludedUnlinkedEcCount, 1);

    ecMod.mockEcFolder("ec.replicate_annotate", {
      rootId,
      items: [{ digest: "hub-demo-am10-gitt-1", excluded: false }],
    });
    const restored = hubMod.mockHub("hub.unlinked_count", { rootId, scopeKeys: ["AlMg-10"] });
    assert.equal(restored.ok, true);
    assert.equal(restored.data.totalPendingEcCount, beforeTotal);
    assert.equal(restored.data.excludedUnlinkedEcCount, 0);
  } finally {
    global.localStorage = prevStorage;
  }
});

test("Item 22 B1: shouldLoadOverviewTarget reloads across root <-> multi-scope and multi-scope A <-> B", () => {
  const { shouldLoadOverviewTarget, overviewTargetKey } = loadTs("features/echem/overview/store.ts", {
    "../../../services/engine": {},
    "./model": model,
    "./scopeTree": scopeTree,
  });

  const rootTarget = { rootId: 1, scopeKey: "", scopeName: "整个总文件夹", version: 3, scopeKeys: [""], directKeys: [], customScope: false };
  const multiA = { rootId: 1, scopeKey: "", scopeName: "阻抗 等 2 项", version: 3, scopeKeys: ["阻抗"], directKeys: ["循环/子批次A"], customScope: true };
  const multiB = { rootId: 1, scopeKey: "", scopeName: "伏安 等 2 项", version: 3, scopeKeys: ["伏安"], directKeys: ["循环/子批次A"], customScope: true };
  const multiASame = { rootId: 1, scopeKey: "", scopeName: "阻抗 等 2 项", version: 3, scopeKeys: ["阻抗"], directKeys: ["循环/子批次A"], customScope: true };

  // Root -> Multi A (both have scopeKey === "") MUST reload!
  assert.equal(
    shouldLoadOverviewTarget(multiA, {
      loadedTargetKey: overviewTargetKey(rootTarget),
      target: rootTarget,
      snapshotVersion: 3,
      hasLoaded: true,
    }),
    true,
  );
  // Multi A -> Root MUST reload!
  assert.equal(
    shouldLoadOverviewTarget(rootTarget, {
      loadedTargetKey: overviewTargetKey(multiA),
      target: multiA,
      snapshotVersion: 3,
      hasLoaded: true,
    }),
    true,
  );
  // Multi A -> Multi B MUST reload!
  assert.equal(
    shouldLoadOverviewTarget(multiB, {
      loadedTargetKey: overviewTargetKey(multiA),
      target: multiA,
      snapshotVersion: 3,
      hasLoaded: true,
    }),
    true,
  );
  // Multi A -> identical Multi A skips reload
  assert.equal(
    shouldLoadOverviewTarget(multiASame, {
      loadedTargetKey: overviewTargetKey(multiA),
      target: multiA,
      snapshotVersion: 3,
      hasLoaded: true,
    }),
    false,
  );
});

test("Item 22 B2: annotateCells refreshes Hub with Hub's own scope and uses latest target after await", async () => {
  const hubCalls = [];
  const metaCalls = [];
  let resolveAnnotate;
  const annotatePromise = new Promise((resolve) => { resolveAnnotate = resolve; });

  const { useOverviewStore } = loadTs("features/echem/overview/store.ts", {
    "../../../services/engine": {
      ecOverviewList: async () => ({ ok: true, data: { version: 1, rootId: 1, scopeKey: "", total: 0, items: [], next: null } }),
      ecOverviewBatch: async () => ({ ok: true, data: { rootId: 1, version: 1, stale: false, items: [] } }),
      ecOverviewPrewarm: async () => null,
      ecReplicateMetaLoad: async (params) => {
        metaCalls.push(params);
        return { ok: true, data: { rootId: params.rootId, rootKey: "", annotationsByDigest: {}, resolvedByFileId: {}, groups: [], groupPrefs: {} } };
      },
      ecReplicateAnnotate: () => annotatePromise,
      engineCommand: async () => ({ ok: true, data: { rootId: 1, totalPendingEcCount: 0, validPendingEcCount: 0, pendingXrdCount: 0, ignoredEcCount: 0 } }),
    },
    "../../hub/store": {
      useHubStore: {
        getState: () => ({
          rootId: 1,
          inboxScopeKey: "hub-own-scope",
          inboxScopeKeys: ["hub-sub-a"],
          inboxDirectKeys: ["hub-dir-b"],
          viewTab: "inbox",
          inbox: { rootId: 1 },
          refreshUnlinkedCount: (...args) => { hubCalls.push(["unlinked", ...args]); },
          loadInbox: (...args) => { hubCalls.push(["inbox", ...args]); },
        }),
      },
    },
    "./model": model,
    "./scopeTree": scopeTree,
  });

  // Start annotate while on narrow overview target A
  const targetA = { rootId: 1, scopeKey: "narrow-a", scopeName: "A", version: 1, scopeKeys: ["narrow-a"], directKeys: [] };
  const targetB = { rootId: 1, scopeKey: "other-b", scopeName: "B", version: 1, scopeKeys: ["other-b"], directKeys: [] };
  useOverviewStore.setState({ target: targetA });
  const task = useOverviewStore.getState().annotateCells([{ digest: "d1", excluded: true }]);

  // Simulate user switching overview target to B before annotate IPC finishes
  useOverviewStore.setState({ target: targetB });
  resolveAnnotate({ ok: true, data: { updated: [] } });
  const res = await task;
  assert.equal(res.ok, true);

  // Wait a microtask for dynamic import("../../hub/store")
  await new Promise((r) => setTimeout(r, 10));

  // Overview meta refresh used latest target B, NOT stale target A
  assert.equal(metaCalls.length, 1);
  assert.equal(metaCalls[0].scopeKey, "other-b");

  // Hub refresh used Hub's own scope, NOT overview's narrow-a
  const unlinkedCall = hubCalls.find((c) => c[0] === "unlinked");
  const inboxCall = hubCalls.find((c) => c[0] === "inbox");
  assert.deepEqual(unlinkedCall, ["unlinked", 1, "hub-own-scope", { scopeKeys: ["hub-sub-a"], directKeys: ["hub-dir-b"] }]);
  assert.deepEqual(inboxCall, ["inbox", 1, "hub-own-scope", { scopeKeys: ["hub-sub-a"], directKeys: ["hub-dir-b"] }]);
});

test("Item 22 B3: ReplicateTable forwards scopeKeys and directKeys on both jumpToHubInbox calls", () => {
  const src = readFileSync(path.join(__dirname, "../src/features/echem/overview/ReplicateTable.tsx"), "utf8");
  const matches = src.match(/jumpToHubInbox\("ec",[\s\S]*?\}\s*:\s*undefined\)/g) ?? [];
  assert.equal(matches.length, 2);
  for (const call of matches) {
    assert.match(call, /scopeKeys:\s*target\.scopeKeys/);
    assert.match(call, /directKeys:\s*target\.directKeys/);
  }
});

test("Item 22 M2: case-insensitive pruneDeletedScopes, matching, and dedup for lowercase Windows keys", () => {
  const lowerResp = {
    rootId: 1,
    rootName: "科研汇总",
    version: 2,
    rootDirectCounts: { total: 0, cex: 0, cv: 0, eis: 0 },
    totalCounts: { total: 6, cex: 6, cv: 0, eis: 0 },
    folders: [
      { key: "almg比例筛选_mo固定/am00-20", name: "AM00-20", parent: "", depth: 2, directCounts: { total: 2, cex: 2, cv: 0, eis: 0 }, subtreeCounts: { total: 2, cex: 2, cv: 0, eis: 0 } },
      { key: "nb体相掺杂/n91-nb1/11.22-nb-1.20li", name: "11.22-Nb-1.20Li", parent: "", depth: 3, directCounts: { total: 2, cex: 2, cv: 0, eis: 0 }, subtreeCounts: { total: 4, cex: 4, cv: 0, eis: 0 } },
      { key: "nb体相掺杂/n91-nb1/11.22-nb-1.20li/new11.22-nb-1.20li", name: "New11.22-Nb-1.20Li", parent: "nb体相掺杂/n91-nb1/11.22-nb-1.20li", depth: 4, directCounts: { total: 2, cex: 2, cv: 0, eis: 0 }, subtreeCounts: { total: 2, cex: 2, cv: 0, eis: 0 } },
    ],
  };

  const pruned = scopeTree.pruneDeletedScopes(lowerResp, {
    scopeKeys: ["AlMg比例筛选_Mo固定/AM00-20", "已删除目录"],
    directKeys: ["Nb体相掺杂/N91-Nb1/11.22-Nb-1.20Li"],
  });
  assert.deepEqual(pruned.scopeKeys, ["almg比例筛选_mo固定/am00-20"]);
  assert.deepEqual(pruned.directKeys, ["nb体相掺杂/n91-nb1/11.22-nb-1.20li"]);
  assert.equal(pruned.prunedCount, 1);
  assert.equal(pruned.fellBackToRoot, false);

  assert.equal(
    scopeTree.matchesScopeFilter("AlMg比例筛选_Mo固定/AM00-20", { scopeKeys: ["almg比例筛选_mo固定/am00-20"], directKeys: [] }),
    true,
  );
  assert.equal(
    scopeTree.encodeScopeKey({ scopeKey: "", scopeKeys: ["AM10"], directKeys: [] }),
    scopeTree.encodeScopeKey({ scopeKey: "", scopeKeys: ["am10"], directKeys: [] }),
  );
  assert.deepEqual(scopeTree.normalizeMultiScope(["AM10", "am10/Sub"], ["AM10/sub"]), {
    scopeKeys: ["AM10"],
    directKeys: [],
  });
});

test("Item 22 M3 & M9: ExclusionBinDialog availability badges with lastRootKey & mockHub default excluded sync", () => {
  const emptyMod = new Proxy({}, { get: () => () => null });
  const binMod = loadTs("features/echem/overview/ExclusionBinDialog.tsx", {
    "@radix-ui/react-dialog": emptyMod,
    "lucide-react": emptyMod,
    "../../../components/cn": { cn: (...xs) => xs.filter(Boolean).join(" ") },
    "../../../components/controls": emptyMod,
    "../../../stores": emptyMod,
    "./model": model,
    "./replicates": rep,
    "./store": emptyMod,
  });

  const meta = {
    rootId: 1,
    rootKey: "e:/data/roota",
    annotationsByDigest: {
      ["a".repeat(64)]: makeAnn("a".repeat(64), { excluded: true, lastRootKey: "E:\\Data\\RootA", lastRelPath: "sub/out.cex", lastFileName: "out.cex" }),
      ["b".repeat(64)]: makeAnn("b".repeat(64), { excluded: true, lastRootKey: "e:/data/rootb", lastRelPath: "sub/other.cex", lastFileName: "other.cex" }),
      ["c".repeat(64)]: makeAnn("c".repeat(64), { excluded: true, lastRootKey: "e:/data/roota", lastRelPath: "", lastFileName: "gone.cex" }),
    },
    resolvedByFileId: {},
    groups: [],
    groupPrefs: {},
  };
  const built = binMod.buildExclusionBinEntries({ rows: [], meta, sampleNameByFileId: new Map(), scope: "all" });
  const byDigest = new Map(built.entries.map((e) => [e.digest, e]));
  assert.equal(byDigest.get("a".repeat(64)).availability, "out_of_scope");
  assert.equal(byDigest.get("b".repeat(64)).availability, "other_root");
  assert.equal(byDigest.get("c".repeat(64)).availability, "offline");

  // M9: fresh empty localStorage still deducts MOCK_DEFAULT_EXCLUDED_DIGESTS in mockHub
  const freshStorage = makeMemoryStorage();
  const prevStorage = global.localStorage;
  global.localStorage = freshStorage;
  try {
    const ecMod = loadTs("services/mockEcFolder.ts", {}, { localStorage: freshStorage });
    const hubMod = loadTs("services/mockHub.ts", { "./mockEcFolder": ecMod }, { localStorage: freshStorage });
    const sel = ecMod.mockEcFolder("ec.watch_select", { path: "D:\\FreshMock" });
    assert.equal(freshStorage.getItem("xrd-mock-ec-replicates"), null);
    const countBeforeWrite = hubMod.mockHub("hub.unlinked_count", { rootId: sel.data.root.id });
    assert.ok(countBeforeWrite.ok);
    assert.ok(countBeforeWrite.data.excludedUnlinkedEcCount >= 1);
  } finally {
    global.localStorage = prevStorage;
  }
});
