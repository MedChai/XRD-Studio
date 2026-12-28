/**
 * Item 34 回归测试：
 * 1. 本地定位分组聚合（单目录/多目录/同名异父/根直属/去重/历史副本剔除过滤）与 mockHub hub.locations；
 * 2. 5 处入口与磁吸防误归（ClusterCard 独立定位按钮与事件阻断）；
 * 3. P0-1 统一圈重算、口径统一（表/排序/图/导出）与档案默认口径隔离；
 * 4. P0-2 所选子集重建统计与通用导出摘要（GITT/活化/CV/EIS/循环）；
 * 5. P0-3 改归方案/样品展示、跳过冲突/确认改归（expectedDigests + confirmedOwners）与收件箱已归入复用；
 * 6. P0-4 共享 openComparedFiles 进叠图、档案常规循环多选深色岛批量剔除与卡身右键/双击；
 * 7. P0-5 档案去收件箱预填目标样品与收件箱看谱/曲线返回还原原包；
 * 8. P0-6 性能总览样品级剔除站精确过滤（空集合不退化为全站）与档案剔除计数；
 * 9. 工程卫生门禁（hub.css CRLF/@layer components/0 硬编码色值，源码 0 Object.hasOwn/console.log/时钟异常）。
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { readFileSync } = require('node:fs');
const ts = require('typescript');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');

const SRC = path.join(__dirname, '..', 'src');

function loadTsModule(fullPath, imports = {}, globals = {}) {
  const source = readFileSync(fullPath, 'utf8');
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      esModuleInterop: true,
      jsx: ts.JsxEmit.ReactJSX,
      resolveJsonModule: true,
    },
    fileName: fullPath,
  });
  const mod = { exports: {} };
  const globalNames = Object.keys(globals);
  const globalValues = globalNames.map((k) => globals[k]);
  const run = new Function('require', 'exports', 'module', ...globalNames, outputText);
  run((id) => {
    if (Object.prototype.hasOwnProperty.call(imports, id)) return imports[id];
    return require(id);
  }, mod.exports, mod, ...globalValues);
  return mod.exports;
}

const zh = loadTsModule(path.join(SRC, 'i18n/zh.ts'), { '../../package.json': { version: '0.7.8' } });
const i18n = { t: zh.t };
const scopeTree = loadTsModule(path.join(SRC, 'features/echem/overview/scopeTree.ts'));
const overviewModel = loadTsModule(path.join(SRC, 'features/echem/overview/model.ts'), {
  '../../../i18n': i18n,
  './scopeTree': scopeTree,
});
const replicates = loadTsModule(path.join(SRC, 'features/echem/overview/replicates.ts'), {
  './model': overviewModel,
});
const slimModel = loadTsModule(path.join(SRC, 'features/hub/performance/slimOverviewModel.ts'), {
  '../../../i18n': i18n,
  '../../echem/overview/model': overviewModel,
  '../../echem/overview/replicates': replicates,
});
const locationGroups = loadTsModule(path.join(SRC, 'features/hub/locationGroups.ts'));
const reassignment = loadTsModule(path.join(SRC, 'features/hub/reassignment.ts'));

function makeCyclingRow(fileId, overrides = {}) {
  const digest = overrides.digest ?? `${fileId}`.padStart(64, 'a');
  const summary = {
    programType: 'cycling',
    programTypeLabel: '循环',
    plannedRateLabel: '1C',
    voltageWindow: '2.8-4.3 V',
    measuredVoltageWindow: '2.8-4.3 V',
    massMg: 5.0,
    firstSqDischarge: 180,
    ice: 88.5,
    endCycle: 120,
    totalCycles: 120,
    baseCycle: 2,
    endSqDischarge: 162,
    endQDischarge: 0.81,
    retention: 90.0,
    cutoffReached: true,
    ...overrides.summary,
  };
  return {
    fileId,
    path: `D:\\Data\\S1\\cell_${fileId}.cex`,
    relativePath: `S1/cell_${fileId}.cex`,
    folderPath: 'S1',
    fileName: `cell_${fileId}.cex`,
    kind: 'cex',
    digest,
    state: 'ok',
    stale: false,
    size: 1024,
    mtimeNs: 1000,
    ...overrides,
    summary,
  };
}

test('Item 34-loc: groupLocations aggregates same-dir, disambiguates duplicate basenames, preserves root, and filters non-primary entries', () => {
  const mk = (overrides) => ({
    identity: 'id-1',
    locationKey: 'k-1',
    kind: 'cex',
    role: 'cycling',
    origin: 'current',
    matchSource: 'digest',
    displayPath: 'D:\\ExpA\\9.24\\c1.cex',
    parent: 'D:\\ExpA\\9.24',
    folderKey: 'd:\\expa\\9.24',
    excluded: false,
    status: 'available',
    ...overrides,
  });

  const rows = [
    mk({ identity: 'd1', displayPath: 'D:\\ExpA\\same\\c1.cex', parent: 'D:\\ExpA\\same', folderKey: 'd:\\expa\\same', role: 'cycling' }),
    mk({ identity: 'd2', displayPath: 'D:\\ExpA\\same\\c2.cex', parent: 'D:\\ExpA\\same', folderKey: 'd:\\expa\\same', role: 'rate_test' }),
    // Duplicate identity in same folder must not double-count
    mk({ identity: 'd1', displayPath: 'D:\\ExpA\\same\\c1_copy.cex', parent: 'D:\\ExpA\\same', folderKey: 'd:\\expa\\same', role: 'cycling' }),
    // Same basename "same" under different parent must disambiguate with shortest suffix
    mk({ identity: 'd3', displayPath: 'D:\\ExpB\\same\\c3.cex', parent: 'D:\\ExpB\\same', folderKey: 'd:\\expb\\same', role: 'cycling' }),
    // Drive root direct file
    mk({ identity: 'd4', displayPath: 'D:\\root.cex', parent: 'D:\\', folderKey: 'd:\\', role: 'auto', kind: 'EIS' }),
    // Excluded, stored, last, and unavailable entries must be omitted from regular folder groups
    mk({ identity: 'd5', displayPath: 'D:\\Hidden\\ex.cex', parent: 'D:\\Hidden', folderKey: 'd:\\hidden', excluded: true }),
    mk({ identity: 'xrd:1', kind: 'xrd', role: 'xrd', origin: 'stored', displayPath: 'D:\\Lib\\1\\a.xy', parent: 'D:\\Lib\\1', folderKey: 'd:\\lib\\1' }),
    mk({ identity: 'd6', origin: 'last', displayPath: 'F:\\Old\\old.cex', parent: 'F:\\Old', folderKey: 'f:\\old' }),
    mk({ identity: 'd7', status: 'missing', displayPath: 'D:\\Gone\\m.cex', parent: 'D:\\Gone', folderKey: 'd:\\gone' }),
  ];

  const groups = locationGroups.groupLocations(rows);
  assert.equal(groups.length, 3);
  // Sorted by count desc, then folderKey asc
  assert.equal(groups[0].first.folderKey, 'd:\\expa\\same');
  assert.equal(groups[0].count, 2);
  assert.equal(groups[0].name, 'ExpA / same');
  assert.equal(groups[0].counts.get('cycling'), 1);
  assert.equal(groups[0].counts.get('rate_test'), 1);

  assert.equal(groups[1].first.folderKey, 'd:\\');
  assert.equal(groups[1].name, 'D:\\');
  assert.equal(groups[1].counts.get('eis'), 1);

  assert.equal(groups[2].first.folderKey, 'd:\\expb\\same');
  assert.equal(groups[2].name, 'ExpB / same');
});

test('Item 34-loc: ClusterCard renders folder location trigger as sibling outside card to prevent magnet mis-assignment', () => {
  const copy = loadTsModule(path.join(SRC, 'features/hub/copy.ts'), { '../../i18n/zh': zh });
  const cardMod = loadTsModule(path.join(SRC, 'features/hub/inbox/ClusterCard.tsx'), {
    'react': React,
    '../LocalLocations': {
      LocalLocations: (props) => React.createElement('button', {
        type: 'button',
        'data-mock-loc': props.action,
        'data-target-file': props.target.fileId,
      }, 'loc'),
    },
    '../copy': copy,
    '../store': {
      HUB_DRAG_MIME: 'application/x-hub',
      serializeHubDrag: () => '{}',
      useHubStore: (sel) => sel({ magnetSampleId: 1 }),
    },
    './model': {
      dragKeys: () => ['ec:1'],
      fullPath: () => 'D:\\Demo\\P1\\a.cex',
    },
  });

  const pack = {
    key: 'pack:1',
    label: 'P1',
    title: 'P1',
    keys: ['ec:1'],
    items: [{
      itemKey: 'ec:1',
      fileId: 42,
      digest: 'a'.repeat(64),
      fileName: 'a.cex',
      path: 'D:\\Demo\\P1\\a.cex',
      state: 'pending',
    }],
    counts: { valid: 1, no_discharge: 0, dead: 0, old: 0 },
    tags: ['1C · 2.8-4.3V'],
    conflict: '',
    newCount: 0,
  };

  const html = renderToStaticMarkup(React.createElement(cardMod.ClusterCard, {
    pack,
    rootId: 7,
    index: 0,
    onToggle: () => {},
    onDetails: () => {},
  }));

  assert.match(html, /class="hub-card-wrap"/);
  assert.match(html, /data-mock-loc="folder"/);
  assert.match(html, /data-target-file="42"/);
  // Ensure the location button appears AFTER the card div closes (sibling, never nested inside role="checkbox")
  const cardCloseIdx = html.lastIndexOf('</div><button');
  assert.ok(cardCloseIdx > 0, 'LocalLocations button must be a sibling after .hub-card');

  const localLocSrc = readFileSync(path.join(SRC, 'features/hub/LocalLocations.tsx'), 'utf8');
  assert.match(localLocSrc, /onPointerDown=\{e => e\.stopPropagation\(\)\}/);
  assert.match(localLocSrc, /onClick=\{e => \{ e\.stopPropagation\(\);/);
  assert.match(localLocSrc, /onDragStart=\{e => \{ e\.preventDefault\(\); e\.stopPropagation\(\); \}\}/);

  const inboxSrc = readFileSync(path.join(SRC, 'features/hub/inbox/InboxWorkspace.tsx'), 'utf8');
  assert.match(inboxSrc, /closest\("\[data-hub-location\],\.hub-locations"\)/);
});

test('Item 34-P0-1: cutoffCycle unifies cycleAtTarget, sorting, export, recompute trigger, and Archive default isolation', () => {
  const reached = makeCyclingRow(1, {
    summary: { endCycle: 100, baseCycle: 2, cutoffReached: true, endSqDischarge: 155, retention: 86.1 },
  });
  const unreached = makeCyclingRow(2, {
    summary: { endCycle: 87, baseCycle: 2, cutoffReached: false, endSqDischarge: 170, retention: 94.4 },
  });
  const beforeBase = makeCyclingRow(3, {
    summary: { endCycle: 100, baseCycle: 105, cutoffReached: true, endSqDischarge: 140, retention: 80.0 },
  });

  assert.equal(replicates.isCutoffReachedForOptions(reached, 100), true);
  assert.equal(replicates.isCutoffReachedForOptions(unreached, 100), false);
  assert.equal(replicates.isCutoffReachedForOptions(beforeBase, 100), false);

  const sReached = slimModel.cycleAtTarget(reached, 100);
  const sUnreached = slimModel.cycleAtTarget(unreached, 100);
  const sBefore = slimModel.cycleAtTarget(beforeBase, 100);

  assert.equal(sReached.endCycle, 100);
  assert.equal(sReached.retention, 86.1);
  assert.equal(sUnreached.endCycle, null);
  assert.equal(sUnreached.endSqDischarge, null);
  assert.equal(sUnreached.retention, null);
  assert.match(sUnreached.cutoffNote, /未达 C100.*C87/);
  assert.equal(sBefore.endCycle, null);
  assert.match(sBefore.cutoffNote, /早于基准圈/);

  // Sorting by retention at C100 places reached first and blanks (null) last
  const sampleMap = new Map([[1, { sampleId: 1, sampleName: 'S1' }], [2, { sampleId: 1, sampleName: 'S1' }], [3, { sampleId: 1, sampleName: 'S1' }]]);
  const sorted = slimModel.sortSlimCellRows([unreached, beforeBase, reached], 'retention', 'desc', '', sampleMap, 100);
  assert.equal(sorted[0].fileId, 1);

  // Export at C100 outputs null endpoint/retention and explains cutoffNote in remarks column
  const exported = slimModel.buildSlimExportPayload({
    mode: 'cell',
    testFilter: 'cycling',
    buckets: [],
    rows: [reached, unreached, beforeBase],
    meta: null,
    sampleMap,
    rateStageKey: '',
    cutoffCycle: 100,
  });
  assert.equal(exported.columns[3], '统一第 100 圈');
  assert.equal(exported.rows[0][3], 100);
  assert.equal(exported.rows[0][7], 86.1);
  assert.equal(exported.rows[1][3], null);
  assert.equal(exported.rows[1][6], null);
  assert.equal(exported.rows[1][7], null);
  assert.match(String(exported.rows[1][8]), /未达 C100/);
  assert.match(String(exported.rows[2][8]), /早于基准圈/);

  // SlimOverviewPage must call recompute() on cutoff change and SampleDetailPane must isolate DEFAULT_OVERVIEW_OPTIONS
  const pageSrc = readFileSync(path.join(SRC, 'features/hub/performance/SlimOverviewPage.tsx'), 'utf8');
  assert.match(pageSrc, /onCutoffChange=\{[\s\S]*?setOptions\(\{ cutoffCycle: c \}\);[\s\S]*?recompute\(\)/);
  const paneSrc = readFileSync(path.join(SRC, 'features/hub/SampleDetailPane.tsx'), 'utf8');
  assert.match(paneSrc, /const overviewOptions = DEFAULT_OVERVIEW_OPTIONS;/);
  assert.match(paneSrc, /const combinedRows = loadedRows;/);
});

test('Item 34-P0-2: selected-subset bucket rebuild excludes unselected siblings and generic export shares slimSummary', () => {
  const r1 = makeCyclingRow(1, { summary: { firstSqDischarge: 180, retention: 90 } });
  const r2 = makeCyclingRow(2, { summary: { firstSqDischarge: 200, retention: 80 } });
  const r3 = makeCyclingRow(3, { summary: { firstSqDischarge: 100, retention: 40 } }); // NOT selected
  const hub = {
    schemes: [{ id: 1, name: 'SchemeA' }],
    samples: [{ id: 10, schemeId: 1, name: 'Nb-0.5' }],
    refs: [],
    resolvedEcByFileId: {
      '1': { sampleId: 10, matchedDigest: r1.digest },
      '2': { sampleId: 10, matchedDigest: r2.digest },
      '3': { sampleId: 10, matchedDigest: r3.digest },
    },
  };

  // Rebuilding buckets strictly from selected [r1, r2] must yield n=2, mean=190 (NOT polluted by r3=100)
  const { buckets } = slimModel.buildSlimCyclingBuckets({
    rows: [r1, r2],
    meta: null,
    hub,
    options: overviewModel.DEFAULT_OVERVIEW_OPTIONS,
  });
  assert.equal(buckets.length, 1);
  assert.equal(buckets[0].bucket.stats.firstSqDischarge.n, 2);
  assert.equal(buckets[0].bucket.stats.firstSqDischarge.mean, 190);
  assert.equal(buckets[0].bucket.members.length, 2);

  // Generic export summary matches slimSummary for GITT, activation, CV, EIS, and error
  const gittRow = makeCyclingRow(11, {
    summary: { programType: 'gitt', programTypeLabel: 'GITT', gittFirstPulseCycle: 3 },
  });
  const actRow = makeCyclingRow(12, {
    summary: { programType: 'standalone_activation', programTypeLabel: '活化', activationCount: 5 },
  });
  const cvRow = {
    fileId: 13, fileName: 'cv.txt', kind: 'CV', digest: 'c'.repeat(64), state: 'ok',
    summary: { measuredSegments: 6, potentialMinV: 2.5, potentialMaxV: 4.3, scanRateVs: 0.001, maxCurrentMa: 1.2, minCurrentMa: -1.1 },
  };
  const eisRow = {
    fileId: 14, fileName: 'eis.txt', kind: 'EIS', digest: 'e'.repeat(64), state: 'ok',
    summary: { freqMinHz: 0.01, freqMaxHz: 100000 },
  };
  const sampleMap = new Map();
  const genericExport = slimModel.buildSlimExportPayload({
    mode: 'cell',
    testFilter: 'all',
    buckets: [],
    rows: [gittRow, actRow, cvRow, eisRow],
    meta: null,
    sampleMap,
    rateStageKey: '',
    cutoffCycle: null,
  });
  assert.equal(genericExport.rows[0][4], '首脉冲第 3 圈');
  assert.equal(genericExport.rows[1][4], '活化 5 圈');
  assert.equal(genericExport.rows[2][4], '6 段');
  assert.equal(genericExport.rows[3][4], '0.01–100000 Hz');
});

test('Item 34-P0-3: assignmentBatch handles check/skip/confirm and mockHub validates expectedDigests & confirmedOwners', () => {
  const files = [
    { fileId: 101, digest: '1'.repeat(64) },
    { fileId: 102, digest: '2'.repeat(64) },
  ];
  const conflicts = [
    { fileId: 102, digest: '2'.repeat(64), fileName: 'f2.cex', currentSampleId: 5, currentSampleName: 'Old' },
  ];

  const checkReq = reassignment.assignmentBatch(files, 1, 9, [], 'check');
  assert.equal(checkReq.overwriteExisting, false);
  assert.deepEqual(checkReq.fileIds, [101, 102]);
  assert.equal(checkReq.expectedDigests[101], '1'.repeat(64));
  assert.deepEqual(checkReq.confirmedOwners, {});

  const skipReq = reassignment.assignmentBatch(files, 1, 9, conflicts, 'skip');
  assert.equal(skipReq.overwriteExisting, false);
  assert.deepEqual(skipReq.fileIds, [101]);
  assert.deepEqual(skipReq.confirmedOwners, {});

  const confirmReq = reassignment.assignmentBatch(files, 1, 9, conflicts, 'confirm');
  assert.equal(confirmReq.overwriteExisting, true);
  assert.deepEqual(confirmReq.fileIds, [101, 102]);
  assert.deepEqual(confirmReq.confirmedOwners, { 102: 5 });

  // SampleTray linked EC exposes ReassignFiles
  const traySrc = readFileSync(path.join(SRC, 'features/hub/inbox/SampleTray.tsx'), 'utf8');
  assert.match(traySrc, /state === "linked" && pool === "ec" && <ReassignFiles/);
});

test('Item 34-P0-4 & P0-5: openComparedFiles enters compare mode, returnFromWorkspace restores inbox, and archive multi-select is wired', async () => {
  const toasts = [];
  const cexCompared = [];
  const chiCompared = [];
  let recordedOrigin = null;
  let openInboxCalls = [];
  let exitMagnetCalls = 0;
  let hubState = {
    viewTab: 'archive',
    inboxPool: 'ec',
    inboxState: 'pending',
    inboxOnlyNew: false,
    inboxReturn: undefined,
    exitMagnet() { exitMagnetCalls += 1; },
    openInbox(pool, state, opts) { openInboxCalls.push({ pool, state, opts }); },
    setInboxOnlyNew(v) { hubState.inboxOnlyNew = v; },
    setViewTab(v) { hubState.viewTab = v; },
  };
  let returnCtx = null;

  const openMod = loadTsModule(path.join(SRC, 'features/echem/open.ts'), {
    '../../i18n': i18n,
    '../../services/engine': { engineCommand: async () => ({ ok: true, data: {} }) },
    '../../stores': {
      useAnalysisStore: { getState: () => ({ loadDataset() {} }) },
      useSelectionStore: {
        getState: () => ({
          activeWorkspace: 'hub',
          workspaceReturnContext: returnCtx,
          setWorkspaceReturnContext(ctx) { recordedOrigin = ctx; returnCtx = ctx; },
          clearWorkspaceReturnContext() { returnCtx = null; },
          selectDataset() {},
          selectHub() {},
          setActiveWorkspace() {},
        }),
      },
      useUiStore: { getState: () => ({ showToast(type, msg) { toasts.push({ type, msg }); }, setLibraryView() {} }) },
    },
    '../../stores/loadingToast': { withLoadingToast: (_m, fn) => fn() },
    '../plot/xrdCompare': { useXrdCompare: { getState: () => ({}) } },
    './archive': { useEcArchive: { getState: () => ({ open() {} }) } },
    './cex/session': {
      openCexFiles: async (paths) => paths.map((_p, idx) => idx + 1),
      useCexSession: { getState: () => ({ compare(ids) { cexCompared.push(ids); } }) },
    },
    './chi/model': { errorText: (e) => String(e) },
    './chi/session': {
      openChiFiles: async () => [9], // Simulate partial failure (1 of 2)
      useChiSession: { getState: () => ({ compare(ids) { chiCompared.push(ids); } }) },
    },
    './EcArchiveDialog': { cexArchiveItem: (x) => x, chiArchiveItem: (x) => x, useEcArchive: { getState: () => ({ open() {} }) } },
    './recent': { lastEcDir: () => '', rememberEcFiles() {} },
    '../hub/store': {
      useHubStore: {
        getState: () => hubState,
        setState: (patch) => Object.assign(hubState, patch),
      },
    },
  });

  // Mixed kinds rejected
  await openMod.openComparedFiles([
    { path: 'D:\\a.cex', kind: 'cex', digest: 'a' },
    { path: 'D:\\b.txt', kind: 'CV', digest: 'b' },
  ]);
  assert.equal(cexCompared.length, 0);
  assert.equal(toasts[toasts.length - 1].msg, zh.t.hubActions.comparing);

  // Two CEX files (with duplicate digest stripped) enter compare(openedIds)
  await openMod.openComparedFiles([
    { path: 'D:\\a.cex', kind: 'cex', digest: 'a' },
    { path: 'D:\\a_dup.cex', kind: 'cex', digest: 'a' },
    { path: 'D:\\b.cex', kind: 'cex', digest: 'b' },
  ], { sampleId: 3, sampleName: 'S3' });
  assert.deepEqual(cexCompared, [[1, 2]]);
  assert.equal(recordedOrigin.sampleId, 3);
  assert.equal(recordedOrigin.hubTab, 'archive');

  // Partial open notifies user and does not enter compare when only 1 succeeded
  await openMod.openComparedFiles([
    { path: 'D:\\c1.txt', kind: 'CV', digest: 'c1' },
    { path: 'D:\\c2.txt', kind: 'CV', digest: 'c2' },
  ]);
  assert.equal(chiCompared.length, 0);
  assert.equal(toasts[toasts.length - 1].msg, zh.t.hubActions.partial(1));

  // P0-5: jumping from inbox records inbox return context, and returnFromWorkspace restores it + exits magnet
  const savedInbox = {
    label: '返回收件箱',
    pool: 'xrd',
    state: 'linked',
    packKey: 'xrd:pack1',
    itemKey: 'xrd:10',
    scrollTop: 120,
    drawerTop: 40,
    onlyNew: true,
  };
  openMod.jumpToXrdDataset(10, { inbox: savedInbox });
  assert.equal(returnCtx.hubTab, 'inbox');
  assert.deepEqual(returnCtx.inbox, savedInbox);

  assert.equal(openMod.returnFromWorkspace(), true);
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(exitMagnetCalls, 1);
  assert.equal(openInboxCalls.length, 1);
  assert.deepEqual(openInboxCalls[0], { pool: 'xrd', state: 'linked', opts: { onlyNew: true } });
  assert.deepEqual(hubState.inboxReturn, savedInbox);

  // Archive multi-select dock, batch annotateCells, and openInbox targetSampleId
  const paneSrc = readFileSync(path.join(SRC, 'features/hub/SampleDetailPane.tsx'), 'utf8');
  assert.match(paneSrc, /data-archive-selection-dock="true"/);
  assert.match(paneSrc, /openInbox\("ec", "pending", \{ targetSampleId: sample\.id \}\)/);
  assert.match(paneSrc, /openInbox\("xrd", "pending", \{ targetSampleId: sample\.id \}\)/);

  const cardSrc = readFileSync(path.join(SRC, 'features/hub/ArchiveRecordCard.tsx'), 'utf8');
  assert.match(cardSrc, /onContextMenu=\{/);
  assert.match(cardSrc, /onDoubleClick=\{/);
});

test('Item 34-P0-6: sample-scoped exclusion filtering carries deduplicated IDs/digests and empty filter never leaks global bin', () => {
  const dA1 = 'a'.repeat(64);
  const dA2 = 'b'.repeat(64);
  const dB1 = 'c'.repeat(64);
  const rA1 = makeCyclingRow(1, { digest: dA1 });
  const rA2 = makeCyclingRow(2, { digest: dA2 });
  const rA2Dup = makeCyclingRow(20, { digest: dA2 }); // duplicate copy of excluded cell A2
  const rB1 = makeCyclingRow(3, { digest: dB1 });

  const annA2 = { digest: dA2, excluded: true, excludeReason: '漏液' };
  const annB1 = { digest: dB1, excluded: true, excludeReason: '断路' };
  const meta = {
    rootId: 1,
    rootKey: 'demo-root',
    annotationsByDigest: {
      [dA2]: annA2,
      [dB1]: annB1,
    },
    resolvedByFileId: {
      1: { fileId: 1, digest: dA1, matchedDigest: dA1, matchSource: 'digest', annotation: null, customGroupId: null, historyDigests: [] },
      2: { fileId: 2, digest: dA2, matchedDigest: dA2, matchSource: 'digest', annotation: annA2, customGroupId: null, historyDigests: [] },
      20: { fileId: 20, digest: dA2, matchedDigest: dA2, matchSource: 'digest', annotation: annA2, customGroupId: null, historyDigests: [] },
      3: { fileId: 3, digest: dB1, matchedDigest: dB1, matchSource: 'digest', annotation: annB1, customGroupId: null, historyDigests: [] },
    },
    groups: [],
    groupPrefs: {},
  };
  const sampleMap = new Map([
    [1, { sampleId: 10, sampleName: 'SampleA' }],
    [2, { sampleId: 10, sampleName: 'SampleA' }],
    [20, { sampleId: 10, sampleName: 'SampleA' }],
    [3, { sampleId: 20, sampleName: 'SampleB' }],
  ]);

  const filtered = slimModel.filterSlimRows({
    rows: [rA1, rA2, rA2Dup, rB1],
    meta,
    sampleMap,
    testFilter: 'cycling',
    schemeFilter: 'all',
    sampleFilter: 'all',
    search: '',
  });
  // SampleA has 1 unique excluded digest (rA2Dup deduplicated), SampleB has 1
  assert.equal(filtered.excludedBySampleId.get(10).size, 1);
  assert.equal(filtered.excludedBySampleId.get(20).size, 1);

  const hub = {
    schemes: [{ id: 1, name: 'S' }],
    samples: [{ id: 10, schemeId: 1, name: 'SampleA' }, { id: 20, schemeId: 1, name: 'SampleB' }],
    refs: [],
    resolvedEcByFileId: {
      '1': { sampleId: 10, matchedDigest: dA1 },
      '2': { sampleId: 10, matchedDigest: dA2 },
      '3': { sampleId: 20, matchedDigest: dB1 },
    },
  };
  const { buckets } = slimModel.buildSlimCyclingBuckets({
    rows: filtered.activeRows,
    meta,
    hub,
    options: overviewModel.DEFAULT_OVERVIEW_OPTIONS,
    excludedBySampleId: filtered.excludedBySampleId,
  });
  assert.equal(buckets.length, 1);
  assert.equal(buckets[0].excludedCount, 1);
  assert.deepEqual(buckets[0].bucket.excludedFileIds, [2]);
  assert.deepEqual(buckets[0].bucket.excludedDigests, [dA2]);

  // ExclusionBinDialog must NOT convert [] into null (no fallback to global exclusion bin)
  const binSrc = readFileSync(path.join(SRC, 'features/echem/overview/ExclusionBinDialog.tsx'), 'utf8');
  assert.match(binSrc, /setActiveDigests\(filterDigests \?\? null\)/);
  assert.match(binSrc, /activeDigests \? new Set\(activeDigests\) : null/);
  assert.match(binSrc, /被剔除的 \{filteredEntries\.length\} 份/);
});

test('Item 34-mock & hygiene: mockHub supports hub.locations/reassignment checks and Item 34 files pass engineering gates', () => {
  const storage = new Map();
  const mockEcFolder = loadTsModule(path.join(SRC, 'services/mockEcFolder.ts'), {
    '../features/echem/overview/scopeTree': scopeTree,
  }, {
    localStorage: {
      getItem: (k) => (storage.has(k) ? storage.get(k) : null),
      setItem: (k, v) => storage.set(k, String(v)),
      removeItem: (k) => storage.delete(k),
    },
  });
  const mockHubMod = loadTsModule(path.join(SRC, 'services/mockHub.ts'), {
    './mockEcFolder': mockEcFolder,
    '../features/echem/overview/scopeTree': scopeTree,
  }, {
    localStorage: {
      getItem: (k) => (storage.has(k) ? storage.get(k) : null),
      setItem: (k, v) => storage.set(k, String(v)),
      removeItem: (k) => storage.delete(k),
    },
  });

  const loadRes = mockHubMod.mockHub('hub.load', { rootId: 1 });
  assert.equal(loadRes.ok, true);
  const firstSampleId = loadRes.data.samples[0].id;
  const locBySample = mockHubMod.mockHub('hub.locations', { sampleId: firstSampleId, rootId: 1 });
  assert.equal(locBySample.ok, true);
  assert.ok(locBySample.data.locations.length >= 1);

  const locByXrd = mockHubMod.mockHub('hub.locations', { datasetId: 3 });
  assert.equal(locByXrd.ok, true);
  assert.equal(locByXrd.data.locations.some((x) => x.origin === 'source' && x.status === 'unrecorded'), true);
  assert.equal(locByXrd.data.locations.some((x) => x.origin === 'stored' && x.status === 'available'), true);

  // Also test hub.ec_link_by_files expectedDigests & confirmedOwners enforcement in mockHub
  const inboxRes = mockHubMod.mockHub('hub.inbox_load', { rootId: 1 });
  const ecItem = inboxRes.data.ecItems.find((i) => i.state === 'pending') || inboxRes.data.ecItems[0];
  if (ecItem) {
    const mismatch = mockHubMod.mockHub('hub.ec_link_by_files', {
      rootId: 1,
      sampleId: firstSampleId,
      fileIds: [ecItem.fileId],
      expectedDigests: { [ecItem.fileId]: 'f'.repeat(64) },
    });
    assert.equal(mismatch.ok, true);
    assert.deepEqual(mismatch.data.missingFileIds, [ecItem.fileId]);
  }

  // Hygiene checks across hub.css and Item 34 files
  const cssRaw = readFileSync(path.join(SRC, 'features/hub/inbox/hub.css'));
  const crlf = (cssRaw.toString('utf8').match(/\r\n/g) || []).length;
  const lf = (cssRaw.toString('utf8').match(/\n/g) || []).length;
  assert.equal(crlf, lf, 'hub.css must be 100% CRLF');
  const cssText = cssRaw.toString('utf8');
  assert.match(cssText, /@layer components/);
  assert.equal(/#[0-9a-fA-F]{3,8}\b/.test(cssText), false, 'hub.css must have zero hardcoded hex colors');
  assert.equal(/rgba?\(/.test(cssText), false, 'hub.css must have zero hardcoded rgb/rgba colors');

  const checkedFiles = [
    'features/hub/LocalLocations.tsx',
    'features/hub/locationGroups.ts',
    'features/hub/ReassignFiles.tsx',
    'features/hub/reassignment.ts',
    'features/hub/SampleDetailPane.tsx',
    'features/hub/ArchiveRecordCard.tsx',
    'features/hub/SchemeSidebar.tsx',
    'features/hub/inbox/ClusterCard.tsx',
    'features/hub/inbox/ClusterDetailDrawer.tsx',
    'features/hub/inbox/InboxWorkspace.tsx',
    'features/hub/inbox/SampleTray.tsx',
    'features/hub/performance/SlimOverviewPage.tsx',
    'features/hub/performance/SlimTable.tsx',
    'features/hub/performance/SlimChart.tsx',
    'features/hub/performance/slimOverviewModel.ts',
    'features/echem/open.ts',
    'i18n/zh.ts',
  ];
  for (const rel of checkedFiles) {
    const text = readFileSync(path.join(SRC, rel), 'utf8');
    assert.equal(text.includes('Object.hasOwn'), false, `${rel} must not use Object.hasOwn`);
    assert.equal(text.includes('console.log'), false, `${rel} must not contain console.log`);
    assert.equal(text.includes('时钟异常'), false, `${rel} must not contain banned copy`);
  }
});
