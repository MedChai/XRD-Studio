const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const ts = require('typescript');

function loadTs(relPath, mocks = {}) {
  const fullPath = path.join(__dirname, '../src', relPath);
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
  const fakeRequire = (id) => {
    if (Object.prototype.hasOwnProperty.call(mocks, id)) return mocks[id];
    if (id.endsWith('package.json')) return { version: '0.7.1' };
    if (id.startsWith('.')) {
      const base = path.resolve(path.dirname(fullPath), id);
      for (const candidate of [base, `${base}.ts`, `${base}.tsx`, path.join(base, 'index.ts')]) {
        try {
          readFileSync(candidate, 'utf8');
          const relFromSrc = path.relative(path.join(__dirname, '../src'), candidate).replace(/\\/g, '/');
          return loadTs(relFromSrc, mocks);
        } catch {
          // continue probing candidates
        }
      }
    }
    return require(id);
  };
  new Function('require', 'module', 'exports', outputText)(fakeRequire, mod, mod.exports);
  return mod.exports;
}

function loadSlim() {
  const model = loadTs('features/echem/overview/model.ts');
  const replicates = loadTs('features/echem/overview/replicates.ts', { './model': model });
  const slim = loadTs('features/hub/performance/slimOverviewModel.ts', {
    '../../echem/overview/model': model,
    '../../echem/overview/replicates': replicates,
  });
  return { slim, model, replicates };
}

function makeCex(fileId, overrides = {}) {
  const s = overrides.summary ?? {};
  return {
    fileId,
    path: `C:\\root\\${overrides.relativePath ?? `循环/f${fileId}.cex`}`,
    relativePath: overrides.relativePath ?? `循环/f${fileId}.cex`,
    folderPath: overrides.folderPath ?? '循环',
    fileName: overrides.fileName ?? `f${fileId}.cex`,
    kind: 'cex',
    digest: overrides.digest ?? `d-${fileId}`,
    size: 1000,
    mtimeNs: 1000 + fileId,
    state: overrides.state ?? 'ok',
    stale: false,
    changeKind: overrides.changeKind ?? 'seen',
    prevCycleCount: overrides.prevCycleCount,
    hasNoDischarge: overrides.hasNoDischarge ?? false,
    summary: {
      programType: s.programType ?? 'cycling',
      programLabel: s.programLabel ?? '常规循环',
      totalCycles: s.totalCycles ?? 100,
      baseCycle: s.baseCycle !== undefined ? s.baseCycle : 4,
      endCycle: s.endCycle !== undefined ? s.endCycle : 100,
      cutoffReached: s.cutoffReached,
      massMg: s.massMg !== undefined ? s.massMg : 2,
      plannedRateC: s.plannedRateC !== undefined ? s.plannedRateC : 0.2,
      plannedRateLabel: s.plannedRateLabel ?? '0.2C',
      voltageWindow: s.voltageWindow ?? '2.7–4.3V',
      measuredVoltageWindow: s.measuredVoltageWindow ?? '',
      firstSqDischarge: s.firstSqDischarge !== undefined ? s.firstSqDischarge : 198,
      endSqDischarge: s.endSqDischarge !== undefined ? s.endSqDischarge : 180,
      ice: s.ice !== undefined ? s.ice : 89.5,
      retention: s.retention !== undefined ? s.retention : 91.0,
      startTime: s.startTime ?? `2026-12-01 09:${String(fileId % 60).padStart(2, '0')}:00`,
      channel: s.channel ?? `00${fileId}`,
      rateStages: s.rateStages ?? [],
      activationCount: s.activationCount ?? 0,
    },
  };
}

function makeHubContext() {
  return {
    schemes: [
      { id: 1, name: '方案A', note: '', color: '#007aff', sortOrder: 0, createdAt: '', updatedAt: '' },
      { id: 2, name: '方案B', note: '', color: '#34c759', sortOrder: 1, createdAt: '', updatedAt: '' },
    ],
    samples: [
      { id: 10, schemeId: 1, name: 'S1', formula: '', processNote: '', color: null, sortOrder: 0, createdAt: '', updatedAt: '' },
      { id: 20, schemeId: 2, name: 'S2对照', formula: '', processNote: '', color: null, sortOrder: 0, createdAt: '', updatedAt: '' },
    ],
    refs: [{ schemeId: 1, sampleId: 20, refLabel: '对照', sortOrder: 0, addedAt: '' }],
    resolvedEcByFileId: {
      1: { fileId: 1, digest: 'd-1', sampleId: 10, sampleName: 'S1', schemeId: 1, schemeName: '方案A' },
      2: { fileId: 2, digest: 'd-2', sampleId: 10, sampleName: 'S1', schemeId: 1, schemeName: '方案A' },
      3: { fileId: 3, digest: 'd-3', sampleId: 20, sampleName: 'S2对照', schemeId: 2, schemeName: '方案B' },
      4: { fileId: 4, digest: 'd-4', sampleId: 10, sampleName: 'S1', schemeId: 1, schemeName: '方案A' },
    },
  };
}

function makeMeta(annotationsByDigest = {}) {
  return { rootId: 1, rootKey: 'root', annotationsByDigest, resolvedByFileId: {}, groups: [], groupPrefs: {} };
}

test('Item 26 Phase 2: default view mode follows entry point strictly', () => {
  const { slim } = loadSlim();
  assert.equal(slim.resolveDefaultSlimViewMode('folder_menu', 'cycling', 3).mode, 'cell');
  assert.equal(slim.resolveDefaultSlimViewMode('hub', 'cycling', 3).mode, 'sample');
  assert.equal(slim.resolveDefaultSlimViewMode('archive', 'cycling', 2).mode, 'sample');
  assert.equal(slim.resolveDefaultSlimViewMode('scheme', 'cycling', 1).mode, 'sample');
  const emptyRes = slim.resolveDefaultSlimViewMode('hub', 'cycling', 0);
  assert.equal(emptyRes.mode, 'cell');
  assert.match(emptyRes.reason, /看单颗/);
  assert.equal(slim.resolveDefaultSlimViewMode('hub', 'cv', 0).mode, 'cell');
});

test('Item 26 Phase 2: 4 filters include cross-scheme ref samples, unlinked, conditions, and single-box search', () => {
  const { slim } = loadSlim();
  const hub = makeHubContext();
  const sampleMap = slim.resolveSampleInfoByFileId(hub);
  const rows = [
    makeCex(1, { summary: { channel: '011', plannedRateC: 0.2, voltageWindow: '2.7–4.3V' } }),
    makeCex(2, { summary: { channel: '012', plannedRateC: 1.0, voltageWindow: '2.7–4.3V' } }),
    makeCex(3, { summary: { channel: '013', plannedRateC: 0.2, voltageWindow: '2.7–4.3V' } }), // ref in scheme 1!
    makeCex(4, { digest: 'd-4', summary: { channel: '014', plannedRateC: 0.2, voltageWindow: '2.7–4.3V' } }),
    makeCex(5, { fileName: 'unlinked.cex', summary: { channel: '099', plannedRateC: 0.2, voltageWindow: '2.7–4.3V' } }),
  ];
  const meta = makeMeta({ 'd-4': { digest: 'd-4', excluded: true, starred: false, excludeReason: '短路', note: '' } });

  // Scheme 1 includes S1 (file 1, 2) + ref S2对照 (file 3), excludes d-4!
  const f1 = slim.filterSlimRows({
    rows, meta, sampleMap, testFilter: 'cycling', schemeFilter: 1, sampleFilter: 'all', search: '',
  });
  assert.deepEqual(f1.activeRows.map((r) => r.fileId), [1, 2, 3]);
  assert.equal(f1.excludedCount, 1);

  // Unlinked only returns file 5
  const fUnlinked = slim.filterSlimRows({
    rows, meta, sampleMap, testFilter: 'cycling', schemeFilter: 'unlinked', sampleFilter: 'all', search: '',
  });
  assert.deepEqual(fUnlinked.activeRows.map((r) => r.fileId), [5]);

  // Single-box search finds by scheme name, sample name, or channel
  const fChan = slim.filterSlimRows({
    rows, meta, sampleMap, testFilter: 'cycling', schemeFilter: 'all', sampleFilter: 'all', search: '013',
  });
  assert.deepEqual(fChan.activeRows.map((r) => r.fileId), [3]);

  // Condition filter isolates 1C vs 0.2C
  const conds = slim.listCyclingConditions(rows);
  assert.equal(conds.length, 2);
  const fCond = slim.filterSlimRows({
    rows, meta, sampleMap, testFilter: 'cycling', schemeFilter: 'all', sampleFilter: 'all', conditionKey: '1C||2.7–4.3V', search: '',
  });
  assert.deepEqual(fCond.activeRows.map((r) => r.fileId), [2]);
});

test('Item 26 Phase 2: cutoff cycle alignment never substitutes unreached cells into retention average', () => {
  const { slim, model } = loadSlim();
  const hub = makeHubContext();
  const rows = [
    makeCex(1, { summary: { baseCycle: 4, endCycle: 100, cutoffReached: true, firstSqDischarge: 196, ice: 89, retention: 90 } }),
    makeCex(2, { summary: { baseCycle: 4, endCycle: 100, cutoffReached: true, firstSqDischarge: 200, ice: 90, retention: 92 } }),
    makeCex(3, { summary: { baseCycle: 4, endCycle: 40, cutoffReached: false, firstSqDischarge: 204, ice: 91, retention: 97 } }),
  ];
  hub.resolvedEcByFileId[3] = { fileId: 3, digest: 'd-3', sampleId: 10, sampleName: 'S1', schemeId: 1, schemeName: '方案A' };

  const withoutCutoff = slim.buildSlimCyclingBuckets({ rows, meta: makeMeta(), hub, options: { ...model.DEFAULT_OVERVIEW_OPTIONS, cutoffCycle: null } });
  assert.equal(withoutCutoff.buckets[0].retentionAligned, false);
  assert.match(withoutCutoff.buckets[0].retentionLabel, /40–100 圈，分开看/);

  const withCutoff = slim.buildSlimCyclingBuckets({ rows, meta: makeMeta(), hub, options: { ...model.DEFAULT_OVERVIEW_OPTIONS, cutoffCycle: 100 } });
  assert.equal(withCutoff.buckets[0].retentionAligned, true);
  assert.equal(withCutoff.buckets[0].bucket.stats.firstSqDischarge.n, 3);
  assert.equal(withCutoff.buckets[0].bucket.stats.retention.n, 2);
  assert.match(withCutoff.buckets[0].retentionLabel, /91\.0 ± 1\.4% \(2 颗\)/);
});

test('Item 26 Phase 2: default export completely excludes removed records in both sample and cell modes', () => {
  const { slim, model } = loadSlim();
  const hub = makeHubContext();
  const sampleMap = slim.resolveSampleInfoByFileId(hub);
  const rows = [
    makeCex(1, { fileName: 'good1.cex', digest: 'd-1' }),
    makeCex(2, { fileName: 'bad_excl.cex', digest: 'd-2' }),
  ];
  const meta = makeMeta({ 'd-2': { digest: 'd-2', excluded: true, starred: false, excludeReason: '短路', note: '' } });
  const filt = slim.filterSlimRows({ rows, meta, sampleMap, testFilter: 'cycling', schemeFilter: 'all', sampleFilter: 'all', search: '' });
  const bucketRes = slim.buildSlimCyclingBuckets({ rows: filt.activeRows, meta, hub, options: model.DEFAULT_OVERVIEW_OPTIONS, excludedBySampleId: filt.excludedBySampleId });

  const sampleExport = slim.buildSlimExportPayload({
    mode: 'sample', testFilter: 'cycling', buckets: bucketRes.buckets, rows: filt.activeRows, meta, sampleMap, rateStageKey: '', cutoffCycle: null,
  });
  assert.equal(sampleExport.rows.length, 1);
  assert.equal(sampleExport.rows[0][3], 1); // 有效颗数 = 1
  assert.equal(sampleExport.rows[0][4], 1); // 已剔除说明计数 = 1

  const cellExport = slim.buildSlimExportPayload({
    mode: 'cell', testFilter: 'cycling', buckets: [], rows, meta, sampleMap, rateStageKey: '', cutoffCycle: null,
  });
  assert.equal(cellExport.rows.length, 1);
  assert.equal(cellExport.rows[0][1], 'good1.cex');
});

test('Item 26 Phase 2: new data preview partitions active vs excluded/ignored cleanly', () => {
  const { slim } = loadSlim();
  const rows = [
    makeCex(1, { digest: 'd-new-ok', changeKind: 'new' }),
    makeCex(2, { digest: 'd-upd-ok', changeKind: 'updated', prevCycleCount: 10, summary: { totalCycles: 100 } }),
    makeCex(3, { digest: 'd-new-excl', changeKind: 'new' }),
    makeCex(4, { digest: 'd-upd-ign', changeKind: 'updated' }),
    makeCex(5, { digest: 'd-seen', changeKind: 'seen' }),
  ];
  const meta = makeMeta({ 'd-new-excl': { digest: 'd-new-excl', excluded: true, starred: false, excludeReason: '', note: '' } });
  const ignores = [{ itemKey: 'ec:d-upd-ign', itemKind: 'ec', digest: 'd-upd-ign', reasonCode: 'manual', createdAt: '' }];

  const all = slim.buildNewDataPartitions({ rows, meta, ignores, tab: 'all' });
  assert.equal(all.totalCount, 4);
  assert.equal(all.newCount, 2);
  assert.equal(all.updatedCount, 2);
  assert.deepEqual(all.active.map((r) => r.fileId), [1, 2]);
  assert.deepEqual(all.excludedOrIgnored.map((r) => r.fileId), [3, 4]);

  const onlyUpd = slim.buildNewDataPartitions({ rows, meta, ignores, tab: 'updated' });
  assert.deepEqual(onlyUpd.active.map((r) => r.fileId), [2]);
  assert.deepEqual(onlyUpd.excludedOrIgnored.map((r) => r.fileId), [4]);
});

test('Item 26 Phase 2: sorting puts nulls/NaN last and rate revisit stages stay distinct', () => {
  const { slim } = loadSlim();
  const sampleMap = slim.resolveSampleInfoByFileId(makeHubContext());
  const rows = [
    makeCex(1, { summary: { ice: null } }),
    makeCex(2, { summary: { ice: 92 } }),
    makeCex(3, { summary: { ice: 85 } }),
  ];
  assert.deepEqual(slim.sortSlimCellRows(rows, 'ice', 'asc', '', sampleMap).map((r) => r.fileId), [3, 2, 1]);
  assert.deepEqual(slim.sortSlimCellRows(rows, 'ice', 'desc', '', sampleMap).map((r) => r.fileId), [2, 3, 1]);

  const rateRow = makeCex(10, {
    summary: {
      programType: 'rate_test',
      massMg: 2,
      rateStages: [
        { stageIndex: 1, cRate: 0.2, currentMa: 0.08, meanDischargeSq: 195 },
        { stageIndex: 2, cRate: 1.0, currentMa: 0.4, meanDischargeSq: 176 },
        { stageIndex: 3, cRate: 0.2, currentMa: 0.08, meanDischargeSq: 191 },
      ],
    },
  });
  const opts = slim.collectRateStageOptions([rateRow]);
  assert.deepEqual(opts.map((o) => o.label), ['0.2C', '回到 0.2C', '1C']);
  assert.equal(slim.readRateStageSq(rateRow, '0.2C#1'), 195);
  assert.equal(slim.readRateStageSq(rateRow, '0.2C#2'), 191);
});

test('Item 26 Phase 2: navigation converges to three-tab hub and Alt+Left restores overview/preview without reverting scope', async () => {
  const copy = loadTs('features/hub/copy.ts');
  assert.deepEqual(copy.HUB_COPY.tabs, { archive: '档案', overview: '性能总览', inbox: '收件箱' });

  // CexWorkspace must stop mounting duplicate ElectrochemOverviewPanel
  const cexSrc = readFileSync(path.join(__dirname, '../src/features/echem/cex/CexWorkspace.tsx'), 'utf8');
  assert.equal(cexSrc.includes('<ElectrochemOverviewPanel'), false);

  // SampleHubWorkspace mounts all 3 tabs
  const hubWsSrc = readFileSync(path.join(__dirname, '../src/features/hub/SampleHubWorkspace.tsx'), 'utf8');
  assert.match(hubWsSrc, /\["archive", "overview", "inbox"\]/);
  assert.match(hubWsSrc, /<SlimOverviewPage/);

  // openHubOverview routes into Hub overview tab
  let selState = { activeWorkspace: 'ec', workspaceReturnContext: null };
  let capturedIntent = null;
  let capturedTab = 'archive';
  const mockHubStore = {
    getState: () => ({
      viewTab: capturedTab,
      applyScope: () => {},
      openOverview: (intent) => { capturedIntent = intent; capturedTab = 'overview'; },
      setViewTab: (t) => { capturedTab = t; },
      openSample: () => { capturedTab = 'archive'; },
    }),
  };
  const { openHubOverview } = loadTs('features/hub/performance/openHubOverview.ts', {
    '../../../stores': {
      useSelectionStore: {
        getState: () => ({
          ...selState,
          selectHub: () => { selState.activeWorkspace = 'hub'; },
        }),
      },
    },
    '../store': { useHubStore: mockHubStore },
  });
  openHubOverview({ entry: 'folder_menu', testFilter: 'all' });
  assert.equal(selState.activeWorkspace, 'hub');
  assert.equal(capturedIntent.entry, 'folder_menu');
  assert.equal(capturedIntent.testFilter, 'all');

  // returnFromWorkspace honors hubTab='overview', newDataPreview, and focusFileId
  let returnCleared = false;
  selState = {
    activeWorkspace: 'ec',
    workspaceReturnContext: {
      fromWorkspace: 'hub',
      label: '返回新数据预览',
      hubTab: 'overview',
      newDataPreview: true,
      focusFileId: 42,
    },
    selectHub: () => { selState.activeWorkspace = 'hub'; },
    clearWorkspaceReturnContext: () => { returnCleared = true; selState.workspaceReturnContext = null; },
  };
  const { returnFromWorkspace } = loadTs('features/echem/open.ts', {
    '../../stores': {
      useSelectionStore: { getState: () => selState },
      useAnalysisStore: { getState: () => ({}) },
      useUiStore: { getState: () => ({ setLibraryView: () => {}, showToast: () => {} }) },
    },
    '../hub/store': { useHubStore: mockHubStore },
    './cex/session': { openCexFiles: async () => {}, useCexSession: { getState: () => ({}) } },
    './chi/session': { openChiFiles: async () => {}, useChiSession: { getState: () => ({}) } },
    './EcArchiveDialog': { cexArchiveItem: () => ({}), chiArchiveItem: () => ({}), useEcArchive: { getState: () => ({}) } },
    '../../services/engine': { engineCommand: async () => ({ ok: true, data: {} }) },
    '../../stores/loadingToast': { withLoadingToast: async (_t, _d, fn) => fn() },
    './chi/model': { errorText: String },
    './recent': { lastEcDir: () => '', rememberEcFiles: () => {} },
  });
  assert.equal(returnFromWorkspace(), true);
  assert.equal(returnCleared, true);
  assert.equal(selState.activeWorkspace, 'hub');
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(capturedIntent.newDataPreview, true);
  assert.equal(capturedIntent.focusFileId, 42);
});

test('Item 26 Phase 2 hygiene: zero Object.hasOwn, console.log, or forbidden clock text', () => {
  const files = [
    'types/hub.ts',
    'features/hub/copy.ts',
    'features/hub/SampleHubWorkspace.tsx',
    'features/hub/SampleDetailPane.tsx',
    'features/hub/store.ts',
    'features/hub/performance/slimOverviewModel.ts',
    'features/hub/performance/openHubOverview.ts',
    'features/hub/performance/SlimFilters.tsx',
    'features/hub/performance/SlimTable.tsx',
    'features/hub/performance/SlimChart.tsx',
    'features/hub/performance/NewDataPreviewBar.tsx',
    'features/hub/performance/SlimOverviewPage.tsx',
    'features/echem/EcFolderSidebar.tsx',
    'features/echem/cex/CexWorkspace.tsx',
    'features/echem/chi/ChiWorkspace.tsx',
    'features/echem/open.ts',
    'components/StatusBar.tsx',
  ];
  for (const rel of files) {
    const src = readFileSync(path.join(__dirname, '../src', rel), 'utf8');
    assert.equal(src.includes('Object.hasOwn'), false, `${rel} must not use Object.hasOwn`);
    assert.equal(/\bconsole\.log\s*\(/.test(src), false, `${rel} must not call console.log`);
    assert.equal(src.includes('时钟异常'), false, `${rel} must not contain forbidden clock text`);
  }
});

test('Item 26 polish M1-M8: scope guard, store snapshot, chart sizing, sidebar hover, GITT copy, and mock fields', () => {
  // M2: resolvedEcByFileId type includes sampleName & linkId
  const hubTypes = readFileSync(path.join(__dirname, '../src/types/hub.ts'), 'utf8');
  assert.match(hubTypes, /sampleName\?:\s*string\s*\|\s*null/);
  assert.match(hubTypes, /linkId\?:\s*string\s*\|\s*null/);

  // M3: SampleDetailPane validates encodeScopeKey equality before reusing overviewRows
  const detailSrc = readFileSync(path.join(__dirname, '../src/features/hub/SampleDetailPane.tsx'), 'utf8');
  assert.match(detailSrc, /encodeScopeKey\(overviewTarget\)\s*===\s*encodeScopeKey\(fullRootTarget\)/);

  // M4: newDataSnapshot lives in useHubStore and SlimOverviewPage persists/restores scrollTop
  const hubStoreSrc = readFileSync(path.join(__dirname, '../src/features/hub/store.ts'), 'utf8');
  assert.match(hubStoreSrc, /newDataSnapshot:/);
  assert.match(hubStoreSrc, /consumeNewDataSnapshot:/);
  const slimPageSrc = readFileSync(path.join(__dirname, '../src/features/hub/performance/SlimOverviewPage.tsx'), 'utf8');
  assert.match(slimPageSrc, /tableScrollRef\.current\?\.scrollTop/);
  assert.match(slimPageSrc, /tableScrollRef\.current\.scrollTop\s*=\s*snap\.scrollTop/);

  // M5 & M8: SlimChart guards zero-size init and supports bottomInset clearance
  const chartSrc = readFileSync(path.join(__dirname, '../src/features/hub/performance/SlimChart.tsx'), 'utf8');
  assert.match(chartSrc, /el\.clientWidth\s*<=\s*0\s*\|\|\s*el\.clientHeight\s*<=\s*0/);
  assert.match(chartSrc, /bottomInset\s*\?/);

  // M6: SchemeSidebar reveals 看同方案 on hover/focus-within so scheme names stay crisp
  const sidebarSrc = readFileSync(path.join(__dirname, '../src/features/hub/SchemeSidebar.tsx'), 'utf8');
  assert.match(sidebarSrc, /group-hover\/scheme:inline-flex/);

  // M8: SlimTable never displays 生硬 '首脉冲第 ? 圈' (i18n consolidated into zh.ts)
  const tableSrc = readFileSync(path.join(__dirname, '../src/features/hub/performance/SlimTable.tsx'), 'utf8');
  const zhSrc = readFileSync(path.join(__dirname, '../src/i18n/zh.ts'), 'utf8');
  assert.equal(tableSrc.includes('首脉冲第 ${sCex.gittFirstPulseCycle ?? "?"} 圈'), false);
  assert.match(tableSrc, /slimSummary\(row, cutoffCycle\)/);
  assert.match(readFileSync(path.join(__dirname, '../src/features/hub/performance/slimOverviewModel.ts'), 'utf8'), /gittFirstPulseCycle\s*!=\s*null\s*\?\s*tt\.gittFirstPulse\(sCex\.gittFirstPulseCycle\)\s*:\s*tt\.pendingCheck/);
  assert.match(zhSrc, /gittFirstPulse:\s*\(n:\s*number\)\s*=>\s*`首脉冲第 \$\{n\} 圈`/);
  assert.match(zhSrc, /pendingCheck:\s*"待核对"/);
});
