const assert = require("node:assert/strict");
const test = require("node:test");
const path = require("node:path");
const { readFileSync, existsSync } = require("node:fs");
const ts = require("typescript");
const React = require("react");
const { renderToStaticMarkup } = require("react-dom/server");

// Use the real selection/creation store. Record IPC arguments without opening any folder or library.
const calls = [];
let responses;
const fakeApi = new Proxy({}, { get: (_, command) => async args => {
  calls.push({ command, args });
  const data = { undoOps: [], ignored: [], links: [], results: [], ok: false };
  if (command === "hubCreateAndLink") Object.assign(data, { conflict: "duplicate_sample_name", existingSample: { id: 7, name: "A", ecCount: 3, xrdCount: 1 } });
  return { ok: true, data: responses[command] ?? data };
} });
const cache = new Map();
function load(file) {
  if (cache.has(file)) return cache.get(file);
  const source = readFileSync(path.join(__dirname, "../src/features/hub", file), "utf8");
  const compiled = ts.transpileModule(source, { fileName: file, compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.ReactJSX,
  } }).outputText;
  const exports = {};
  cache.set(file, exports);
  new Function("require", "exports", compiled)(name => {
    if (name.endsWith("package.json")) return { version: "0.0.0-test" };
    if (name.endsWith("/i18n")) return load("../../i18n/zh.ts");
    if (name.endsWith("/services/engine")) return { isTauri: false };
    if (name.endsWith("/hubApi")) return fakeApi;
    if (name.endsWith("/stores")) {
      return { useSelectionStore: (select) => select({ activeWorkspace: "hub" }), useUiStore: { getState: () => ({ showToast() {}, dismissToast() {}, toast: null }) } };
    }
    if (name.endsWith("/folderWatch")) return { useEcFolderWatchStore: (select = s => s) => select({ root: null }), ecOverviewFolders: async () => ({ ok: false, error: "mock" }) };
    if (name.endsWith("/echem/open") || name.endsWith("/Toast")) return {};
    if (name.includes("echem/overview/ScopePickerPopover")) return { ScopePickerPopover: () => null };
    if (name.endsWith("/controls")) return { Button: "button" };
    if (!name.startsWith(".")) return require(name);
    const base = path.posix.join(path.posix.dirname(file), name);
    // Zustand SSR normally reads the initial empty state. Render this test's live store snapshot.
    if (base === "store" && file.endsWith(".tsx")) {
      return { ...load("store.ts"), useHubStore: Object.assign((select = s => s) => select(hub.getState()), hub) };
    }
    return load(`${base}.${existsSync(path.join(__dirname, "../src/features/hub", `${base}.tsx`)) ? "tsx" : "ts"}`);
  }, exports);
  return exports;
}
const model = load("inbox/model.ts");
const hubMod = load("store.ts");
const hub = hubMod.useHubStore;
const { ClusterCard } = load("inbox/ClusterCard.tsx");
const items = ["ok", "ok", "dead", "ok"].map((healthFlag, i) => ({
  itemKey: `ec:${i}`, digest: String(i), clusterKey: "pack", kind: "cex", state: "pending",
  fileName: `A-${i}.cex`, path: `C:/data/A-${i}.cex`, relativePath: `data/A-${i}.cex`, folderPath: "data",
  summary: { programType: i < 2 ? "cycling" : "rate_test", healthFlag, channel: `CH${i}`, firstSqDischarge: 952.7 },
  snapshotRole: i === 3 ? "duplicate" : null,
}));
const inbox = {
  rootId: 1, ecItems: items,
  ecClusters: [{ title: "A", clusterKey: "pack", itemKeys: items.map(i => i.itemKey), validCount: 2,
    deadOrEmptyCount: 1, snapshotDupCount: 1, programCounts: { cycling: 2, rate_test: 2 } }],
  xrdItems: [7, 8].map(id => ({ itemKey: `xrd:${id}`, state: "pending", datasetId: id, name: "oxide",
    legacyProjectName: "P", legacySampleName: "S", legacyBatchName: `batch-${id}`, originalFilename: `raw-${id}.xy` })),
};
const state = () => hub.getState();
test.beforeEach(() => {
  calls.length = 0;
  responses = {};
  hub.setState({ ...hub.getInitialState(), rootId: 1, inbox, syncAfterMutation: async () => {} });
});

test("four files filtered to two recompute all front-card counts, labels and mixed selection", () => {
  state().setSelectedItemKeys(["ec:0", "ec:2", "ec:3"]);
  assert.equal(state().setInboxOnlyValid(true), 2);
  const [pack] = model.inboxPacks(state());
  assert.deepEqual(pack.keys, ["ec:0", "ec:1"]);
  assert.deepEqual(pack.counts, { valid: 2, dead: 0, no_discharge: 0, old: 0 });
  assert.deepEqual(pack.tags, ["常规循环 2"]);
  const selected = new Set(state().selectedItemKeys);
  const html = renderToStaticMarkup(React.createElement(ClusterCard, { pack, selected, index: 0 }));
  assert.match(html, /aria-checked="mixed"/);
  assert.match(html, /选 1\/2/);
  assert.doesNotMatch(html, /倍率|异常|旧版|952\.7/);
  assert.deepEqual(model.selectedPacks([pack], selected)[0].keys, ["ec:0"]);
  assert.deepEqual(model.singleFiles([pack]).map(p => p.key), pack.keys);
});

test("only explicit visible unique keys reach assignment, ignore, drag and creation", async () => {
  const [pack] = model.inboxPacks(state());
  const files = model.singleFiles([pack]);
  state().setInboxOnlyValid(true);
  const visible = model.inboxPacks(state())[0].keys;
  const keys = model.explicitKeys(["ec:0", "ec:0", "ec:3", "ec:2"], visible);
  assert.deepEqual(keys, ["ec:0"]);
  assert.deepEqual(model.dragKeys(pack, keys), keys);
  assert.deepEqual(model.dragKeys(files[1], keys), ["ec:1"]);
  assert.deepEqual(model.dragKeys(files[0], visible), visible);
  await state().assignItemKeysToSample([], 1);
  await state().ignoreExplicitItemKeys([]);
  assert.equal(calls.length, 0);
  await state().assignItemKeysToSample(keys, 1);
  // Optimistic removal immediately moves ec:0 out of pending; restore mock inbox before independent checks.
  hub.setState({ inbox });
  await state().ignoreExplicitItemKeys(keys);
  hub.setState({ inbox });
  const conflict = await state().createAndLinkItems({ schemeId: 2, pool: "ec", sampleName: "A", itemKeys: keys });
  assert.equal(conflict.conflict, "duplicate_sample_name");
  assert.equal(conflict.existingSample.ecCount, 3);
  await state().createAndLinkItems({ schemeId: 2, pool: "ec", sampleName: "A", itemKeys: keys, reuseExisting: true });
  assert.equal(calls[3].args.reuseExisting, true);
  for (const { args } of calls) assert.deepEqual(args.items.map(i => i.digest), ["0"]);
});

test("channel search and filters stay within the current pool and state", () => {
  state().setInboxSearch("ch2");
  assert.deepEqual(model.inboxPacks(state())[0].keys, ["ec:2"]);
  state().setInboxOnlyValid(true);
  state().setInboxState("ignored");
  assert.equal(state().inboxOnlyValid, false);
  assert.equal(state().inboxSearch, "");
  state().setInboxState("pending");
  assert.equal(state().inboxSearch, "ch2");
  state().setInboxPool("xrd");
  assert.equal(state().inboxSearch, "");
  assert.equal(state().inboxOnlyValid, false);
});

test("subfolder fallback and warning counts cannot include hidden files or sibling folders", () => {
  const scoped = items.map((item, i) => ({ ...item,
    folderPath: i < 2 ? "1.20Li" : "1.20Li-other", fileName: i === 3 ? "1.10Li.cex" : item.fileName,
    relativePath: `${i < 2 ? "1.20Li" : "1.20Li-other"}/${item.fileName}`,
  }));
  const cluster = { ...inbox.ecClusters[0], hasConflictHint: true, conflictHint: "check" };
  hub.setState({ inboxScopeKey: "1.20li", inbox: { ...inbox, ecItems: scoped, ecClusters: [cluster] } });
  const [pack] = model.inboxPacks(state());
  assert.deepEqual(pack.keys, ["ec:0", "ec:1"]);
  assert.equal(pack.conflict, "");
  assert.equal(model.bucket({ ...items[2], snapshotRole: "duplicate" }), "dead");
});

test("XRD without an EC folder supports original filename, batch, assignment and creation", async () => {
  hub.setState({ rootId: null, inbox: { ...inbox, rootId: null } });
  assert.equal(model.canSort("ec", null), false);
  assert.equal(model.canSort("xrd", null), true);
  state().setInboxPool("xrd");
  assert.deepEqual(model.inboxPacks(state(), "RAW-7")[0].keys, ["xrd:7"]);
  const [pack] = model.inboxPacks(state(), "batch-8");
  await state().assignItemKeysToSample(pack.keys, 5);
  hub.setState({ inbox: { ...inbox, rootId: null } });
  await state().createAndLinkItems({ pool: "xrd", newSchemeName: "one", sampleName: "S", itemKeys: pack.keys });
  assert.deepEqual(calls.map(c => c.args.datasetIds), [[8], [8]]);
  assert.equal(calls[1].args.newSchemeName, "one");
});

test("sample drafts rehydrate original fields and use the clicked second scheme on each new opening", () => {
  const schemes = [{ id: 1 }, { id: 2 }];
  for (const schemeId of [1,2]) {
    const sample = { name: `S${schemeId}`, schemeId, formula: "Li", processNote: "750 ℃", color: schemeId === 1 ? null : "#ab1234" };
    const draft = model.sampleDraft(sample, 1, schemes);
    assert.deepEqual(draft, sample);
    draft.name = "cancelled";
    assert.deepEqual(model.sampleDraft(sample, 2, schemes), sample);
  }
  const blank = model.sampleDraft(null, 2, schemes);
  assert.equal(blank.schemeId, 2);
  assert.equal(blank.name + blank.formula + blank.processNote, "");
});

test("single and batch name checks respect scheme boundaries and retain only failed checked groups", () => {
  const samples = [{ schemeId: 1, name: "A" }];
  assert.equal(model.duplicate(samples, 1, " A "), samples[0]);
  assert.equal(model.duplicate(samples, 2, "A"), undefined);
  assert.equal(model.validName("   "), false);
  assert.equal(model.validName("x".repeat(81)), false);
  const rows = ["one", "two", "off"].map(key => ({ pack: { key }, checked: key !== "off", schemeId: 2, name: "A" }));
  assert.deepEqual(model.validateRows(rows, samples, "").map(Boolean), [true,true,false]);
  rows[1].name = "B";
  assert.deepEqual(model.validateRows(rows, samples, ""), ["", "", ""]);
  const failed = model.failedRows(rows, { results: [{ clientKey: "one", ok: true }, { clientKey: "two", ok: false, error: "failed" }] });
  assert.equal(failed.length, 1);
  assert.equal(failed[0].pack.key, "two");
  assert.equal(failed[0].error, "failed");
  rows[0].schemeId = null;
  assert.ok(model.validateRows(rows, samples, "")[0]);
  assert.equal(model.validateRows(rows, samples, "new")[0], "");
});

const { InboxWorkspace } = load("inbox/InboxWorkspace.tsx");
const renderInbox = () => renderToStaticMarkup(React.createElement(InboxWorkspace, { navigation: null }));
const sample = { id: 12, name: "Nb-12", schemeId: 1, color: "#123456" };

test("resting dock hides empty and stale shortcuts without renumbering a single bound sample", () => {
  assert.match(renderInbox(), /新建第一个样品/);
  hub.setState({ samples: [sample], traySlots: [null, null, 404] });
  assert.match(renderInbox(), /绑定或新建样品/);
  state().setSlotSample(6, sample.id);
  const html = renderInbox();
  assert.match(html, /data-tray="idle"/);
  assert.match(html, /data-floating-dock="top"/);
  assert.match(html, /data-floating-dock="bottom"/);
  assert.doesNotMatch(html, /空槽|点击放样品|<footer|hub-rail/);
  assert.deepEqual(html.match(/data-slot="\d"/g), ['data-slot="7"']);
  assert.match(html, /<kbd>7<\/kbd>/);
});

test("selection shows a dark island, assignment shows the exact undo entry and new selection dismisses it", async () => {
  hub.setState({ samples: [sample], traySlots: [sample.id] });
  state().setSelectedItemKeys(["ec:0"]);
  const active = renderInbox();
  assert.match(active, /data-tray="active"/);
  assert.match(active, /capsule-glass-dark/);
  assert.match(active, /新建并归入/);
  const op = { kind: "unlink_ec", sampleId: 12, digest: "0" };
  // A successful link triggers the same feedback path as a real IPC response.
  responses.hubEcLink = { undoOps: [op] };
  responses.hubUndoBatch = { failed: [], succeededCount: 1 };
  await state().assignItemKeysToSample(["ec:0"], 12);
  state().reconcileSelection(["ec:1", "ec:2", "ec:3"]);
  const completed = renderInbox();
  assert.match(completed, /data-tray="completed"/);
  assert.match(completed, /capsule-glass-success/);
  assert.match(completed, /撤销/);
  assert.equal(state().dockFeedback.undoEntryId, state().undoStack[0].id);
  await state().undoEntry(state().dockFeedback.undoEntryId);
  assert.deepEqual(calls.at(-1).args.ops, [op]);
  assert.match(renderInbox(), /已撤销刚才的操作/);
  state().setSelectedItemKeys(["ec:1"]);
  assert.equal(state().dockFeedback, null);
  assert.match(renderInbox(), /data-tray="active"/);
});

test("ledger categories are exclusive and type plus search limit selection, drag and submitted keys", async () => {
  const more = { ...items[0], itemKey: "ec:4", digest: "4", fileName: "A-4.cex", snapshotRole: "duplicate",
    summary: { healthFlag: "no_discharge", programType: "gitt" } };
  const list = [...items, more];
  hub.setState({ inbox: { ...inbox, ecItems: list, ecClusters: [{ ...inbox.ecClusters[0], itemKeys: list.map(i => i.itemKey) }] } });
  state().setInboxSearch("A-");
  const all = model.inboxPacks(state());
  const ledger = model.pendingLedger([...all, ...all]);
  assert.deepEqual(Object.fromEntries(Object.entries(ledger.files).map(([k, v]) => [k, v.length])),
    { valid: 2, no_discharge: 1, dead: 1, old: 1 });
  assert.equal(ledger.total, 5);
  assert.equal(ledger.issues, 3);
  for (const [key, expected] of Object.entries({ valid: [0,1], no_discharge: [4], dead: [2], old: [3] })) {
    assert.deepEqual(model.filterPacks(all, key)[0].keys, expected.map(n => `ec:${n}`));
  }
  assert.equal(model.filterPacks(all, "old", "gitt").length, 0);
  assert.deepEqual(model.filterPacks(all, "all", "gitt")[0].keys, ["ec:4"]);
  const visible = model.filterPacks(all, "old", "rate_test");
  state().selectAllVisible(all[0].keys);
  assert.equal(state().reconcileSelection(visible[0].keys), 4);
  assert.deepEqual(state().selectedItemKeys, ["ec:3"]);
  assert.deepEqual(model.dragKeys(visible[0], state().selectedItemKeys), ["ec:3"]);
  await state().ignoreExplicitItemKeys(state().selectedItemKeys);
  assert.deepEqual(calls[0].args.items.map(i => i.digest), ["3"]);
  state().setInboxSearch("ch2");
  assert.equal(model.pendingLedger(model.inboxPacks(state())).files.old.length, 0);
});

test("reviewed creation groups cannot shrink after refresh, but failed-only retries remain available", () => {
  const [pack] = model.inboxPacks(state());
  const files = model.singleFiles([pack]);
  assert.equal(model.selectionChanged([pack], pack.keys.slice(1)), true);
  assert.equal(model.selectionChanged(files.slice(1), pack.keys.slice(1)), false);
  assert.equal(model.selectionChanged([], []), false);
});

test("folded mappings retain their numbers, and a partial undo offers a targeted retry", async () => {
  const samples = Array.from({ length: 7 }, (_, i) => ({ ...sample, name: `S-${i}`, id: i + 1 }));
  hub.setState({ samples, traySlots: [1, null, 2, 3, 4, null, 5, 6, 7] });
  const html = renderInbox();
  assert.equal(html.match(/data-slot=/g).length, 5);
  assert.match(html, /更多 \+2/);
  assert.equal(load("store.ts").getBoundTraySlots(state().traySlots, samples).at(-1).keyNumber, 9);
  state().pushUndo({ id: "part", rootId: 1, undoOps: [{ kind: "restore_ignore", itemKey: "ec:1" }] });
  responses.hubUndoBatch = { failed: [{ index: 0, reason: "文件已变化" }], succeededCount: 0 };
  await state().undoEntry("part");
  const warning = renderInbox();
  assert.match(warning, /文件已变化/);
  assert.match(warning, /重试撤销/);
  assert.equal(state().dockFeedback.undoEntryId, "part");
});

test("XRD renders without EC root and ignored or linked selections offer only permitted actions", () => {
  hub.setState({ rootId: null, inbox: { ...inbox, rootId: null } });
  assert.match(renderInbox(), /去选择电化学文件夹/);
  state().setInboxPool("xrd");
  assert.match(renderInbox(), /raw-7.xy/);
  assert.doesNotMatch(renderInbox(), /去选择电化学文件夹|单文件/);
  for (const status of ["ignored", "linked"]) {
    hub.setState({ inbox: { ...inbox, rootId: null, xrdItems: inbox.xrdItems.map(i => ({ ...i, state: status })) } });
    state().setInboxState(status);
    state().setSelectedItemKeys(["xrd:8"]);
    const html = renderInbox();
    assert.match(html, /data-tray="active"/);
    assert.doesNotMatch(html, /新建并归入|data-slot=/);
    assert.equal(html.includes("恢复待归类"), status === "ignored");
  }
});

test("Item 28: onlyNew narrows visible keys and guards assignment/submitted keys", async () => {
  const kinds = ["new", "updated", "new", "new"];
  const ecItems = items.map((it, i) => ({ ...it, changeKind: kinds[i] }));
  hub.setState({ ...hub.getState(), inbox: { ...inbox, ecItems } });
  state().setInboxOnlyNew(true);
  assert.equal(state().inboxOnlyNew, true);
  assert.deepEqual(hubMod.visibleInboxItemKeys(state()), ["ec:0", "ec:2", "ec:3"]);
  // A stale selection holding an updated file is reconciled when onlyNew turns on.
  state().setSelectedItemKeys(["ec:0", "ec:1"]);
  assert.equal(state().setInboxOnlyNew(true), 1);
  assert.deepEqual(state().selectedItemKeys, ["ec:0"]);
  // Hidden updated file is dropped before reaching the engine.
  assert.equal(await state().assignItemKeysToSample(["ec:0", "ec:1"], 1), true);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].args.items.map((i) => i.digest), ["0"]);
  // A hidden file alone submits nothing.
  calls.length = 0;
  assert.equal(await state().assignItemKeysToSample(["ec:1"], 1), false);
  assert.equal(calls.length, 0);
  // Turning onlyNew off restores remaining pending files (ec:0 was optimistically linked above).
  state().setInboxOnlyNew(false);
  assert.deepEqual(hubMod.visibleInboxItemKeys(state()), ["ec:1", "ec:2", "ec:3"]);
});
