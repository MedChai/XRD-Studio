const assert = require('node:assert/strict');
const test = require('node:test');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const ts = require('typescript');

function loadTs(relative, imports = {}) {
  const { outputText } = ts.transpileModule(
    readFileSync(join(__dirname, '../src/features', relative), 'utf8'),
    { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } },
  );
  const exports = {};
  const resolve = (name) => {
    if (Object.prototype.hasOwnProperty.call(imports, name)) return imports[name];
    if (name === './scopeTree') return loadTs('echem/overview/scopeTree.ts');
    return require(name);
  };
  new Function('exports', 'require', outputText)(exports, resolve);
  return exports;
}

const i18n = loadTs('../i18n/zh.ts', { '../../package.json': require('../package.json') });
const model = loadTs('echem/overview/model.ts', { '../../../i18n': i18n });
const columnsMod = loadTs('echem/overview/columns.ts', { './model': model, '../../../i18n': i18n });

function makeCexRow(fileId, overrides = {}) {
  const summary = {
    channel: '001_1',
    barcode: 'BC1',
    batch: 'B1',
    startTime: '',
    endTime: '',
    massMg: 2.0,
    totalCycles: 50,
    excludeLastCycle: false,
    lastCycleExcluded: false,
    lastCycleMayBeRunning: true,
    baseCycle: 4,
    autoBaseCycle: 4,
    isBaseAuto: true,
    baseReason: 'auto',
    endCycle: 50,
    firstQCharge: 0.4,
    firstQDischarge: 0.36,
    firstSqCharge: 200,
    firstSqDischarge: 180,
    ice: 90,
    firstV50: 3.8,
    activationCount: 3,
    activationRange: '1-3',
    activationLastDischargeSq: 190,
    activationLastDischargeQ: 0.38,
    activationAvgDischargeSq: 185,
    activationAvgDischargeQ: 0.37,
    activationAvgCe: 95,
    activationCycles: [],
    baseSqDischarge: 170,
    baseQDischarge: 0.34,
    endSqDischarge: 155,
    endQDischarge: 0.31,
    retention: 91.2,
    meanEfficiency: 99.1,
    ceCount: 47,
    baseV50: 3.7,
    lastV50: 3.62,
    voltageDecayMv: 80,
    baseMeanDischargeVoltage: 3.68,
    lastMeanDischargeVoltage: 3.6,
    rateStages: [],
    mixedCycles: [],
    warnings: [],
    ...overrides.summary,
  };
  return {
    fileId,
    path: `C:\\data\\f${fileId}.cex`,
    relativePath: overrides.relativePath ?? `sub/f${fileId}.cex`,
    folderPath: overrides.folderPath ?? 'sub',
    fileName: overrides.fileName ?? `f${fileId}.cex`,
    kind: overrides.kind ?? 'cex',
    digest: overrides.digest ?? `d${fileId}`,
    size: 100,
    mtimeNs: 1,
    state: overrides.state ?? 'ok',
    stale: overrides.stale ?? false,
    summary: overrides.state === 'error' ? undefined : summary,
    error: overrides.error,
  };
}

test('dynamic rate columns align strictly by rateKey preserving revisit order', () => {
  const rowA = makeCexRow(1, {
    summary: {
      rateStages: [
        { stageIndex: 1, rateKey: '0.1C#1', label: '0.1C', currentMa: 0.04, specificCurrentMaG: 20, cRate: 0.1, startCycle: 1, endCycle: 5, cycleCount: 5, meanDischargeSq: 180, stdDischargeSq: 1, meanDischargeQ: 0.36 },
        { stageIndex: 2, rateKey: '1C#1', label: '1C', currentMa: 0.4, specificCurrentMaG: 200, cRate: 1, startCycle: 6, endCycle: 10, cycleCount: 5, meanDischargeSq: 145, stdDischargeSq: 2, meanDischargeQ: 0.29 },
        { stageIndex: 3, rateKey: '0.1C#2', label: '0.1C (回访2)', currentMa: 0.04, specificCurrentMaG: 20, cRate: 0.1, startCycle: 11, endCycle: 15, cycleCount: 5, meanDischargeSq: 174, stdDischargeSq: 1, meanDischargeQ: 0.348 },
      ],
    },
  });
  const rowB = makeCexRow(2, {
    summary: {
      rateStages: [
        { stageIndex: 1, rateKey: '1C#1', label: '1C', currentMa: 0.4, specificCurrentMaG: 200, cRate: 1, startCycle: 1, endCycle: 5, cycleCount: 5, meanDischargeSq: 140, stdDischargeSq: 1, meanDischargeQ: 0.28 },
      ],
    },
  });
  const rateCols = model.collectRateColumns([rowA, rowB]);
  // Should expose exact unique keys; no false alignment of rowB's stage 1 with rowA's 0.1C#1
  assert.deepEqual(rateCols.map((c) => c.rateKey), ['0.1C#1', '1C#1', '0.1C#2']);
  const c01First = columnsMod.makeRateColumn(rateCols[0]);
  const c1 = columnsMod.makeRateColumn(rateCols[1]);
  assert.equal(c01First.format(rowA), '180.0');
  assert.equal(c01First.format(rowB), '-');
  assert.equal(c1.format(rowB), '140.0');
});

test('stable sorting always places nulls/missing/NaN last in both asc and desc', () => {
  const rows = [
    makeCexRow(1, { summary: { retention: 90 } }),
    makeCexRow(2, { summary: { retention: null } }),
    makeCexRow(3, { summary: { retention: 95 } }),
    makeCexRow(4, { summary: { retention: NaN } }),
    makeCexRow(5, { summary: { retention: 90 } }),
  ];
  const getVal = (r) => r.summary?.retention;
  const asc = model.sortOverviewRows(rows, { columnId: 'retention', direction: 'asc' }, getVal);
  const desc = model.sortOverviewRows(rows, { columnId: 'retention', direction: 'desc' }, getVal);
  assert.deepEqual(asc.map((r) => r.fileId), [1, 5, 3, 2, 4]);
  assert.deepEqual(desc.map((r) => r.fileId), [3, 1, 5, 2, 4]);
});

test('filter, group by folder, and chartRowsForPlot respect visibility, errors, and selection', () => {
  const rows = [
    makeCexRow(1, { folderPath: 'batchA', fileName: 'dup.cex', relativePath: 'batchA/dup.cex' }),
    makeCexRow(2, { folderPath: 'batchB', fileName: 'dup.cex', relativePath: 'batchB/dup.cex' }),
    makeCexRow(3, { folderPath: '', fileName: 'root.cex', relativePath: 'root.cex' }),
    makeCexRow(4, { folderPath: 'batchA', fileName: 'bad.cex', state: 'error', error: 'broken' }),
    makeCexRow(5, { kind: 'CV', folderPath: 'cv', fileName: 'cv1.txt', relativePath: 'cv/cv1.txt' }),
  ];
  const rootOnly = model.filterOverviewRows(rows, { kind: 'cex', folder: '__ROOT__', search: '' });
  assert.deepEqual(rootOnly.map((r) => r.fileId), [3]);

  const dups = model.filterOverviewRows(rows, { kind: 'cex', folder: '', search: 'DUP' });
  assert.deepEqual(dups.map((r) => r.fileId), [1, 2]);

  const groups = model.groupOverviewRowsByFolder(dups);
  assert.deepEqual(groups.map((g) => g.label), ['batchA', 'batchB']);

  // No selection -> all OK visible rows
  assert.deepEqual(model.chartRowsForPlot(rows.slice(0, 4), new Set()).map((r) => r.fileId), [1, 2, 3]);
  // With selection -> ONLY selected OK visible rows (excludes error row 4)
  assert.deepEqual(model.chartRowsForPlot(rows.slice(0, 4), new Set([2, 4])).map((r) => r.fileId), [2]);
});

test('column preferences persist per kind and schema version while keeping fileName locked', () => {
  const mem = new Map();
  const fakeStorage = {
    getItem: (k) => mem.get(k) ?? null,
    setItem: (k, v) => mem.set(k, v),
  };
  const key = columnsMod.columnPrefsStorageKey('cex');
  assert.match(key, /^xrd-ec-overview-cols:v\d+:cex$/);

  columnsMod.saveVisibleColumnIds('cex', ['massMg', 'nonExistent', 'ice'], fakeStorage);
  const loaded = columnsMod.loadVisibleColumnIds('cex', fakeStorage);
  assert.deepEqual(loaded, ['fileName', 'massMg', 'ice']);
  // Other kind remains at defaults
  assert.equal(
    columnsMod.loadVisibleColumnIds('CV', fakeStorage).includes('scanRateVs'),
    true,
  );
  // Missing mass renders '-' for specific capacity while retaining absolute mAh
  const noMass = makeCexRow(9, { summary: { massMg: null, firstSqDischarge: null, firstQDischarge: 0.35 } });
  const sqCol = columnsMod.CEX_STATIC_COLUMNS.find((c) => c.id === 'firstSqDischarge');
  const qCol = columnsMod.CEX_STATIC_COLUMNS.find((c) => c.id === 'firstQDischarge');
  assert.equal(sqCol.format(noMass), '-');
  assert.equal(qCol.format(noMass), '0.3500');
});

test('buildExportPayload sanitizes non-finite numbers and preserves numeric scalars', () => {
  const rows = [makeCexRow(1, { summary: { retention: 92.5, voltageDecayMv: NaN, baseV50: null } })];
  const cols = [
    { id: 'fileName', header: '文件名' },
    { id: 'retention', header: '循环圈容量保持率 (%)' },
    { id: 'voltageDecayMv', header: '电压衰减 (mV)' },
    { id: 'baseV50', header: '首圈循环圈 V50 (V)' },
  ];
  const getVal = (r, id) => (id === 'fileName' ? r.fileName : r.summary[id]);
  const payload = model.buildExportPayload(rows, cols, getVal);
  assert.deepEqual(payload.columns, ['文件名', '循环圈容量保持率 (%)', '电压衰减 (mV)', '首圈循环圈 V50 (V)']);
  assert.deepEqual(payload.rows, [['f1.cex', 92.5, null, null]]);
});

test('validateBatchSize enforces empty selection and 64 session limit', () => {
  assert.equal(model.validateBatchSize(0, 64).ok, false);
  assert.equal(model.validateBatchSize(64, 64).ok, true);
  const over = model.validateBatchSize(65, 64);
  assert.equal(over.ok, false);
  assert.match(over.message, /64/);
});

test('overview store prioritizes active tab, cancels cleanly, and discards stale batch responses', async () => {
  let listCalls = 0;
  let batchCalls = [];
  let releaseFirst;
  const mockEngine = {
    ecOverviewPrewarm: async () => null,
    ecOverviewList: async ({ cursor }) => {
      if (cursor === 0) listCalls += 1;
      const version = listCalls <= 1 ? 1 : 2;
      return {
        ok: true,
        data: cursor === 0
          ? {
              version, rootId: 1, scopeKey: '', total: 3, next: null,
              items: [
                { fileId: 1, path: 'C:\\a.cex', relativePath: 'a.cex', folderPath: '', fileName: 'a.cex', kind: 'cex', digest: 'd1', size: 1, mtimeNs: 1 },
                { fileId: 2, path: 'C:\\b.txt', relativePath: 'b.txt', folderPath: '', fileName: 'b.txt', kind: 'CV', digest: 'd2', size: 1, mtimeNs: 1 },
                { fileId: 3, path: 'C:\\c.txt', relativePath: 'c.txt', folderPath: '', fileName: 'c.txt', kind: 'EIS', digest: 'd3', size: 1, mtimeNs: 1 },
              ],
            }
          : { version, rootId: 1, scopeKey: '', total: 3, next: null, items: [] },
      };
    },
    ecOverviewBatch: ({ ids, version }) => {
      batchCalls.push({ ids, version });
      if (batchCalls.length === 1) {
        return new Promise((resolve) => {
          releaseFirst = () => resolve({
            ok: true,
            data: { rootId: 1, version: 1, stale: false, items: ids.map((id) => ({ fileId: id, status: 'ok', stale: false, summary: { totalCycles: 99 } })) },
          });
        });
      }
      return Promise.resolve({
        ok: true,
        data: { rootId: 1, version: 2, stale: false, items: ids.map((id) => ({ fileId: id, status: 'ok', stale: false, summary: { totalCycles: 12 } })) },
      });
    },
  };
  const { useOverviewStore, __overviewStoreTest } = loadTs('echem/overview/store.ts', {
    '../../../services/engine': mockEngine,
    './model': model,
  });

  // Chunk order favors active tab
  const chunks = __overviewStoreTest.buildOrderedChunks(
    [
      { fileId: 1, kind: 'cex' },
      { fileId: 2, kind: 'CV' },
      { fileId: 3, kind: 'CV' },
      { fileId: 4, kind: 'EIS' },
    ],
    'CV',
  );
  assert.deepEqual(chunks, [[2, 3], [1], [4]]);

  const store = useOverviewStore.getState();
  store.setSelectedForIds([1], true);
  const firstLoad = store.loadTarget({ rootId: 1, scopeKey: '', scopeName: 'root', version: 1 }, { preserveSelection: true });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(batchCalls.length, 1);

  // Start newer load before first resolves -> first response must be discarded!
  const secondLoad = store.loadTarget({ rootId: 1, scopeKey: '', scopeName: 'root', version: 2 }, { preserveSelection: true });
  await secondLoad;
  releaseFirst();
  await new Promise((r) => setTimeout(r, 10));

  const finalState = useOverviewStore.getState();
  assert.equal(finalState.rows.find((r) => r.fileId === 1).summary.totalCycles, 12);
  assert.equal(finalState.selectedIds.has(1), true);

  // Cancel resets loading flags
  store.cancelLoading();
  assert.equal(useOverviewStore.getState().loadingBatch, false);
  assert.equal(useOverviewStore.getState().cancelled, true);
  void firstLoad;
});

test('CHI session compare(ids) tracks explicit selection and blocks opening over 64 sessions', async () => {
  const toasts = [];
  const selection = { cexActive: true, ecDocKind: 'chi', selectChi() {} };
  const tabsMod = loadTs('echem/tabs.ts');
  const loadingToastStub = { beginLoadingToast: () => ({ id: 1, update() {}, finish() {} }) };
  const { useChiSession, openChiFiles, MAX_CHI_SESSIONS } = loadTs('echem/chi/session.ts', {
    '../tabs': tabsMod,
    '../../../stores': {
      useSelectionStore: { getState: () => selection },
      useUiStore: { getState: () => ({ showToast: (k, m) => toasts.push({ k, m }) }) },
      useEcLibraryStore: { getState: () => ({ invalidate() {} }) },
      useProjectStore: { getState: () => ({ samples: [], setCurrentProject() {} }) },
    },
    '../../../stores/loadingToast': loadingToastStub,
    '../cex/session': { useCexSession: { getState: () => ({ active: null }) } },
    './model': {
      chiCommand: async (name, { path }) => (name === 'close' ? {} : { id: `id-${path}`, path, kind: 'CV' }),
      errorText: (e) => String(e),
    },
  });

  const manyPaths = Array.from({ length: MAX_CHI_SESSIONS + 1 }, (_, i) => `C:\\d\\f${i}.txt`);
  const blocked = await openChiFiles(manyPaths);
  assert.deepEqual(blocked, []);
  assert.equal(toasts.length, 1);
  assert.match(toasts[0].m, /64/);

  const opened = await openChiFiles(['a.txt', 'b.txt', 'c.txt']);
  assert.deepEqual(opened, ['id-a.txt', 'id-b.txt', 'id-c.txt']);
  useChiSession.getState().compare(['id-a.txt', 'id-c.txt']);
  assert.equal(useChiSession.getState().comparing, true);
  assert.deepEqual(useChiSession.getState().compareIds, ['id-a.txt', 'id-c.txt']);
});

test('empty folder and stale target.version do not re-trigger overview loads or double-fetch on refresh', async () => {
  let listCalls = 0;
  let serverVersion = 3;
  const mockEngine = {
    ecOverviewPrewarm: async () => null,
    ecOverviewList: async () => {
      listCalls += 1;
      return {
        ok: true,
        data: { version: serverVersion, rootId: 1, scopeKey: 'empty', total: 0, items: [], next: null },
      };
    },
    ecOverviewBatch: async () => {
      throw new Error('should not batch empty folder');
    },
  };
  const { useOverviewStore, shouldLoadOverviewTarget } = loadTs('echem/overview/store.ts', {
    '../../../services/engine': mockEngine,
    './model': model,
  });

  // 1. Empty folder with stale requested version=1, server returns version=3
  const reqTarget = { rootId: 1, scopeKey: 'empty', scopeName: 'empty', version: 1 };
  assert.equal(shouldLoadOverviewTarget(reqTarget, useOverviewStore.getState()), true);
  await useOverviewStore.getState().loadTarget(reqTarget);
  assert.equal(listCalls, 1);
  assert.equal(useOverviewStore.getState().rows.length, 0);
  assert.equal(useOverviewStore.getState().hasLoaded, true);
  assert.equal(useOverviewStore.getState().snapshotVersion, 3);
  // Neither the original stale target (v1) nor the resolved target (v3) should re-trigger loading!
  assert.equal(shouldLoadOverviewTarget(reqTarget, useOverviewStore.getState()), false);
  assert.equal(shouldLoadOverviewTarget({ ...reqTarget, version: 3 }, useOverviewStore.getState()), false);

  // 2. Refresh sets loadedTargetKey synchronously before await so effect never double-fetches
  serverVersion = 4;
  const nextTarget = { rootId: 1, scopeKey: 'empty', scopeName: 'empty', version: 4 };
  const pendingRefresh = useOverviewStore.getState().loadTarget(nextTarget, { preserveSelection: true });
  assert.equal(shouldLoadOverviewTarget(nextTarget, useOverviewStore.getState()), false);
  await pendingRefresh;
  assert.equal(listCalls, 2);
});

test('tooltip formatters escape HTML special characters in filenames and metric headers', () => {
  const malicious = '<img src=x onerror="alert(1)">&\'test\'';
  const escaped = model.escapeHtml(malicious);
  assert.equal(escaped.includes('<'), false);
  assert.equal(escaped.includes('>'), false);
  assert.equal(escaped.includes('"'), false);
  assert.equal(escaped.includes("'"), false);
  assert.equal(escaped, '&lt;img src=x onerror=&quot;alert(1)&quot;&gt;&amp;&#39;test&#39;');

  const barHtml = model.formatBarTooltip(malicious, '容量 <mAh/g>', 180.5);
  assert.match(barHtml, /&lt;img/);
  assert.match(barHtml, /&lt;mAh\/g&gt;/);
  assert.equal(barHtml.includes('<img'), false);

  const scatterHtml = model.formatScatterTooltip(malicious, 'X & A', 1.2, 'Y "B"', 3.4);
  assert.match(scatterHtml, /X &amp; A/);
  assert.match(scatterHtml, /Y &quot;B&quot;/);
  assert.equal(scatterHtml.includes('<img'), false);
});

test('showEcWorkspace preserves CEX and CHI compareIds subset selection', () => {
  const tabsMod = loadTs('echem/tabs.ts');
  const selectionState = {
    ecDocKind: 'cex',
    cexActive: true,
    selectCex() { this.cexActive = true; this.ecDocKind = 'cex'; },
    selectChi() { this.cexActive = true; this.ecDocKind = 'chi'; },
    selectOverview() { this.cexActive = true; this.ecDocKind = 'overview'; },
  };
  const uiStub = {
    setLibraryView() {},
    showToast() {},
  };
  const loadingToastStub = { beginLoadingToast: () => ({ id: 1, update() {}, finish() {} }) };
  const cexSessionMod = loadTs('echem/cex/session.ts', {
    '../tabs': tabsMod,
    './cache': { invalidateCexCache() {} },
    '../../../stores': {
      useSelectionStore: { getState: () => selectionState },
      useProjectStore: { getState: () => ({ samples: [], setCurrentProject() {} }) },
      useUiStore: { getState: () => uiStub },
    },
    '../../../stores/loadingToast': loadingToastStub,
    '../chi/session': { useChiSession: { getState: () => ({ active: null }) } },
    './model': { cexCommand: async () => ({}), errorText: String },
  });
  const chiSessionMod = loadTs('echem/chi/session.ts', {
    '../tabs': tabsMod,
    '../../../stores': {
      useSelectionStore: { getState: () => selectionState },
      useEcLibraryStore: { getState: () => ({ invalidate() {} }) },
      useProjectStore: { getState: () => ({ samples: [], setCurrentProject() {} }) },
      useUiStore: { getState: () => uiStub },
    },
    '../../../stores/loadingToast': loadingToastStub,
    '../cex/session': { useCexSession: cexSessionMod.useCexSession },
    './model': { chiCommand: async () => ({}), errorText: String },
  });
  const openMod = loadTs('echem/open.ts', {
    '../../services/engine': { engineCommand: async () => ({ ok: true, data: {} }) },
    '../../stores': {
      useSelectionStore: { getState: () => selectionState },
      useUiStore: { getState: () => uiStub },
      useAnalysisStore: { getState: () => ({ loadedDatasetId: null }) },
    },
    '../../stores/loadingToast': loadingToastStub,
    './cex/session': cexSessionMod,
    './chi/session': chiSessionMod,
    './chi/model': { errorText: String },
    './EcArchiveDialog': { cexArchiveItem: (x) => x, chiArchiveItem: (x) => x, useEcArchive: { getState: () => ({ open() {} }) } },
    './recent': { lastEcDir: () => null, rememberEcFiles() {} },
  });

  // CEX subset compare -> switch away -> showEcWorkspace() preserves compareIds & compareSeq
  cexSessionMod.useCexSession.setState({
    documents: [{ id: 'c1', path: 'c1.cex' }, { id: 'c2', path: 'c2.cex' }, { id: 'c3', path: 'c3.cex' }],
  });
  cexSessionMod.useCexSession.getState().compare(['c1', 'c3']);
  const cexSeq = cexSessionMod.useCexSession.getState().compareSeq;
  openMod.showEcWorkspace();
  assert.deepEqual(cexSessionMod.useCexSession.getState().compareIds, ['c1', 'c3']);
  assert.equal(cexSessionMod.useCexSession.getState().compareSeq, cexSeq);

  // CHI subset compare -> switch away -> showEcWorkspace() preserves compareIds & compareSeq
  chiSessionMod.useChiSession.setState({
    documents: [{ id: 'h1', path: 'h1.txt' }, { id: 'h2', path: 'h2.txt' }, { id: 'h3', path: 'h3.txt' }],
  });
  chiSessionMod.useChiSession.getState().compare(['h2']);
  const chiSeq = chiSessionMod.useChiSession.getState().compareSeq;
  selectionState.ecDocKind = 'chi';
  openMod.showEcWorkspace();
  assert.deepEqual(chiSessionMod.useChiSession.getState().compareIds, ['h2']);
  assert.equal(chiSessionMod.useChiSession.getState().compareSeq, chiSeq);
});

test('missing-mass dynamic rate column keeps display, sort, and export consistent', () => {
  const noMassRow = makeCexRow(10, {
    summary: {
      massMg: null,
      rateStages: [
        { stageIndex: 1, rateKey: '0.04 mA#1', label: '0.04 mA', currentMa: 0.04, specificCurrentMaG: null, cRate: null, startCycle: 1, endCycle: 5, cycleCount: 5, meanDischargeSq: null, stdDischargeSq: null, meanDischargeQ: 0.35 },
      ],
    },
  });
  const rateCol = columnsMod.makeRateColumn({ rateKey: '0.04 mA#1', label: '0.04 mA', minStageIndex: 1, sampleOrder: 0 });
  assert.equal(rateCol.format(noMassRow), '-');
  assert.equal(rateCol.getSortValue(noMassRow), null);
  assert.equal(rateCol.getExportValue(noMassRow), null);
  assert.equal(rateCol.defaultVisible, false);
  assert.equal(rateCol.group, '倍率阶梯');
});

test('column schema v2 migrates from v1 and enforces compact defaults (cex=8, CV=6, EIS=6)', () => {
  assert.equal(columnsMod.OVERVIEW_COLUMN_SCHEMA_VERSION, 2);
  const mem = new Map();
  const oldV1Cols = ['fileName', 'folderPath', 'totalCycles', 'firstSqCharge', 'firstSqDischarge', 'ice', 'baseV50'];
  mem.set('xrd-ec-overview-cols:v1:cex', JSON.stringify(oldV1Cols));
  const fakeStorage = {
    getItem: (k) => mem.get(k) ?? null,
    setItem: (k, v) => mem.set(k, v),
  };

  assert.equal(columnsMod.columnPrefsStorageKey('cex'), 'xrd-ec-overview-cols:v2:cex');
  const migrated = columnsMod.loadVisibleColumnIds('cex', fakeStorage);
  assert.deepEqual(migrated, [
    'fileName',
    'firstSqDischarge',
    'ice',
    'activationSummary',
    'baseSqDischarge',
    'endSqDischarge',
    'retention',
    'meanEfficiency',
  ]);
  assert.equal(migrated.length, 8);
  assert.equal(migrated.some((id) => id.startsWith('rate:')), false);

  const cvDefaults = columnsMod.getDefaultVisibleColumnIds('CV');
  assert.deepEqual(cvDefaults, [
    'fileName',
    'potentialRange',
    'scanRateVs',
    'measuredSegments',
    'maxCurrentMa',
    'minCurrentMa',
  ]);
  assert.equal(cvDefaults.length, 6);

  const eisDefaults = columnsMod.getDefaultVisibleColumnIds('EIS');
  assert.deepEqual(eisDefaults, [
    'fileName',
    'freqRange',
    'highFreqZRealOhm',
    'lowFreqZMagOhm',
    'maxNegZImagOhm',
    'fitSummary',
  ]);
  assert.equal(eisDefaults.length, 6);
});

test('presets, rate:* persistence, and column groups cover all columns cleanly', () => {
  const rateMetas = [
    { rateKey: '0.1C#1', label: '0.1C', minStageIndex: 1, sampleOrder: 0 },
    { rateKey: '1C#1', label: '1C', minStageIndex: 2, sampleOrder: 1 },
  ];
  const cexPresets = columnsMod.getColumnPresets('cex');
  assert.deepEqual(cexPresets.map((p) => p.id), ['compact', 'cycle_voltage', 'rate', 'all']);
  assert.deepEqual(columnsMod.getColumnPresets('CV').map((p) => p.id), ['compact', 'all']);
  assert.deepEqual(columnsMod.getColumnPresets('EIS').map((p) => p.id), ['compact', 'all']);

  const compactIds = columnsMod.resolvePresetColumnIds('cex', 'compact', rateMetas);
  assert.equal(compactIds.length, 8);
  assert.equal(compactIds.some((id) => id.startsWith('rate:')), false);
  assert.equal(columnsMod.detectActivePreset('cex', compactIds, rateMetas), 'compact');

  const cycleVoltageIds = columnsMod.resolvePresetColumnIds('cex', 'cycle_voltage', rateMetas);
  assert.equal(cycleVoltageIds.includes('baseV50'), true);
  assert.equal(cycleVoltageIds.includes('voltageDecayMv'), true);
  assert.equal(columnsMod.detectActivePreset('cex', cycleVoltageIds, rateMetas), 'cycle_voltage');

  const rateIds = columnsMod.resolvePresetColumnIds('cex', 'rate', rateMetas);
  assert.equal(rateIds.includes('rate:0.1C#1'), true);
  assert.equal(rateIds.includes('rate:1C#1'), true);
  assert.equal(columnsMod.detectActivePreset('cex', rateIds, rateMetas), 'rate');

  const allIds = columnsMod.resolvePresetColumnIds('cex', 'all', rateMetas);
  assert.equal(allIds.length, columnsMod.CEX_STATIC_COLUMNS.length + rateMetas.length);
  assert.equal(columnsMod.detectActivePreset('cex', allIds, rateMetas), 'all');

  // Dynamic rate:* selections survive save/load round-trip
  const mem = new Map();
  const fakeStorage = {
    getItem: (k) => mem.get(k) ?? null,
    setItem: (k, v) => mem.set(k, v),
  };
  columnsMod.saveVisibleColumnIds('cex', ['fileName', 'rate:1C#1', 'bogus'], fakeStorage);
  assert.deepEqual(columnsMod.loadVisibleColumnIds('cex', fakeStorage), ['fileName', 'rate:1C#1']);

  // Every column belongs to a declared group for its tab
  for (const kind of ['cex', 'CV', 'EIS']) {
    const groups = new Set(columnsMod.getColumnGroups(kind));
    const cols = columnsMod.getColumnsForKind(kind, kind === 'cex' ? rateMetas : []);
    for (const col of cols) {
      assert.equal(groups.has(col.group), true, `${kind}.${col.id} has unknown group ${col.group}`);
    }
  }
});

test('activation summary and EIS fit summary formatters handle all states', () => {
  const withAct = makeCexRow(1, { summary: { activationRange: '1-3', activationCount: 3, activationLastDischargeSq: 185.24 } });
  const noAct = makeCexRow(2, { summary: { activationRange: null, activationCount: 0, activationLastDischargeSq: null } });
  const noMassAct = makeCexRow(3, { summary: { activationRange: '1-2', activationCount: 2, activationLastDischargeSq: null, activationLastDischargeQ: 0.3456 } });
  assert.equal(columnsMod.formatActivationSummary(withAct.summary), '1-3圈 · 末185.2');
  assert.equal(columnsMod.formatActivationSummary(noAct.summary), '无活化');
  assert.equal(columnsMod.formatActivationSummary(noMassAct.summary), '1-2圈 · 末0.346mAh');

  assert.equal(columnsMod.formatEisFitSummary({ fitAmbiguous: false, fitModel: null }), '-');
  assert.equal(columnsMod.formatEisFitSummary({ fitAmbiguous: true, fitModel: 'Rs-RQ' }), '多条归档(未关联)');
  assert.equal(
    columnsMod.formatEisFitSummary({ fitAmbiguous: false, fitModel: 'R(QR)', fitRsOhm: 2.345, fitR1Ohm: 18.2 }),
    'R(QR) · Rs 2.35 · R1 18.2',
  );
});

test('chart helpers handle dataZoom threshold, stable folder colors, sorting, Top 15, truncation, and escaped folder tooltip', () => {
  assert.deepEqual(model.computeDataZoomWindow(12), { enabled: false, startValue: 0, endValue: 11 });
  assert.deepEqual(model.computeDataZoomWindow(13), { enabled: true, startValue: 0, endValue: 12 });
  assert.deepEqual(model.computeDataZoomWindow(40), { enabled: true, startValue: 0, endValue: 13 });

  const longName = '2026-12-19_NCM811_BatchA_Sample01.cex';
  const mid = model.truncateSampleLabel(longName, 22, 'middle');
  assert.equal(mid.length <= 22, true);
  assert.equal(mid.includes('…'), true);
  assert.equal(mid.endsWith('.cex'), true);
  const end = model.truncateSampleLabel(longName, 14, 'end');
  assert.equal(end.length, 14);
  assert.equal(end.endsWith('…'), true);

  const palette = ['#111', '#222', '#333'];
  const rows = Array.from({ length: 20 }, (_, i) => makeCexRow(i + 1, {
    folderPath: i % 3 === 0 ? '' : (i % 3 === 1 ? 'groupB' : 'groupA'),
    summary: { endSqDischarge: i === 19 ? null : 100 + i * 5 },
  }));
  const map1 = model.buildFolderColorMap(rows, palette);
  const map2 = model.buildFolderColorMap([...rows].reverse(), palette);
  assert.deepEqual([...map1.entries()], [...map2.entries()]);
  assert.equal(map1.get('(根目录)'), '#111');
  assert.equal(map1.get('groupA'), '#222');
  assert.equal(map1.get('groupB'), '#333');

  const getVal = (r) => r.summary?.endSqDischarge;
  const descTop = model.prepareChartPoints(rows, getVal, { sortMode: 'desc', rangeMode: 'top15' });
  assert.equal(descTop.totalValid, 19);
  assert.equal(descTop.points.length, 15);
  assert.equal(descTop.points[0].value, 190);
  assert.equal(descTop.points[14].value, 120);

  const ascAll = model.prepareChartPoints(rows, getVal, { sortMode: 'asc', rangeMode: 'all' });
  assert.equal(ascAll.points[0].value, 100);
  assert.equal(ascAll.points[ascAll.points.length - 1].value, 190);

  const tableOrder = model.prepareChartPoints(rows, getVal, { sortMode: 'table', rangeMode: 'all' });
  assert.equal(tableOrder.points[0].row.fileId, 1);

  const tipWithFolder = model.formatBarTooltip('a/<b>.cex', '末圈循环圈比容量 (mAh/g)', 155, 'dir<script>');
  assert.equal(tipWithFolder.includes('<script>'), false);
  assert.match(tipWithFolder, /dir&lt;script&gt;/);
  assert.match(tipWithFolder, /&lt;b&gt;\.cex/);
});


test('Top 15 selects the highest finite values before applying display order, even with checked rows', () => {
  const table = [4, 7, 1, 2, 11, 5, 19, 9, 10, 3, 14, 6, 8, 12, 18, 20, 13, 15, 17, 16];
  const rows = table.map(id => makeCexRow(id, { folderPath: `group${id % 3}`,
    summary: { firstSqDischarge: 180 + id / 1000 } })); // all round to 180.0 in the table
  rows.unshift(...[null, NaN, Infinity].map((v, i) => makeCexRow(21 + i, { summary: { firstSqDischarge: v } })));
  const col = columnsMod.CEX_STATIC_COLUMNS.find(c => c.id === 'firstSqDischarge');
  const eligible = model.chartRowsForPlot(rows, new Set([1, 2, 3]), 'top15');
  const desc = Array.from({length: 15}, (_, i) => 20 - i);
  for (const [sortMode, expected] of [['desc', desc], ['asc', [...desc].reverse()], ['table', table.filter(i => i >= 6)]]) {
    const result = model.prepareChartPoints(eligible, col.getSortValue, { sortMode, rangeMode: 'top15' });
    assert.equal(result.totalValid, 20);
    assert.deepEqual(result.points.map(p => p.row.fileId), expected);
  }
  // Equal values straddling the cutoff keep the earlier row in every display mode.
  const tied = rows.slice(3).map(r => makeCexRow(r.fileId, {summary: {firstSqDischarge: Math.max(6, r.fileId)}}));
  for (const sortMode of ['desc', 'asc', 'table']) {
    const { points } = model.prepareChartPoints(tied, col.getSortValue, { sortMode, rangeMode: 'top15' });
    assert.deepEqual(points.filter(p => p.value === 6).map(p => p.row.fileId), [4]);
  }
});

test('first discharge remains eligible without cycling data and with warnings, running tests or special protocols', () => {
  const rows = ['standalone_activation', 'special_activation', 'gitt', 'rate_test', 'cycling'].map((programType, i) =>
    makeCexRow(i + 1, { summary: { programType, baseCycle: null, baseSqDischarge: null, firstSqDischarge: 210 - i,
      lastCycleMayBeRunning: true, warnings: ['event'] } }));
  rows.push(makeCexRow(6, {summary: {firstSqDischarge: 0}}), makeCexRow(7, {state: 'loading'}), makeCexRow(8, {state: 'error'}));
  const visible = model.filterOverviewRows(rows, {kind: 'cex', ...model.DEFAULT_OVERVIEW_FILTERS, folder: ''});
  const candidates = model.filterByRate(visible, model.buildRateIndex(rows), '');
  for (const rangeMode of ['all', 'selected', 'top15']) {
    const scoped = model.chartRowsForPlot(candidates, new Set([1, 3, 7, 8]), rangeMode);
    const col = columnsMod.CEX_STATIC_COLUMNS.find(c => c.id === 'firstSqDischarge');
    const { points } = model.prepareChartPoints(scoped, col.getSortValue, {rangeMode, sortMode: 'desc'});
    assert.deepEqual(points.map(p => p.value), rangeMode === 'selected' ? [210, 208] : [210, 209, 208, 207, 206, 0]);
  }
});

test('scatter auto rank follows the chosen bar metric onto either axis and falls back to X', () => {
  assert.equal(model.scatterRankAxis('firstSqDischarge', 'retention', 'firstSqDischarge'), 'x');
  assert.equal(model.scatterRankAxis('endSqDischarge', 'firstSqDischarge', 'firstSqDischarge'), 'y');
  assert.equal(model.scatterRankAxis('ice', 'retention', 'firstSqDischarge'), 'x');
  assert.equal(model.scatterRankAxis('ice', 'retention', null), 'x');
});

test('scatter axis changes clear stale preferredMetric from bar mode without overriding explicit pin or Y comparison', () => {
  // Repro A: user picked retention in bar mode (stale preferredMetric='retention'), switched to scatter, then set X=firstSqDischarge
  const afterBarRetention = { xMetric: 'baseSqDischarge', yMetric: 'retention', preferredMetric: 'retention', pinnedAxis: null };
  const afterPickX = model.updateScatterAxisState(afterBarRetention, 'x', 'firstSqDischarge');
  assert.equal(afterPickX.preferredMetric, 'firstSqDischarge');
  assert.equal(model.scatterRankAxis(afterPickX.xMetric, afterPickX.yMetric, afterPickX.preferredMetric), 'x');

  // Repro B: after choosing X=firstSqDischarge, switching Y to retention/ice/endSqDischarge keeps ranking by X
  const afterPickY = model.updateScatterAxisState(afterPickX, 'y', 'retention');
  assert.equal(afterPickY.preferredMetric, 'firstSqDischarge');
  assert.equal(model.scatterRankAxis(afterPickY.xMetric, afterPickY.yMetric, afterPickY.preferredMetric), 'x');

  // Explicit pin stays locked even when user swaps X metric
  const pinnedY = { xMetric: 'endSqDischarge', yMetric: 'firstSqDischarge', preferredMetric: 'endSqDischarge', pinnedAxis: 'y' };
  const swappedX = model.updateScatterAxisState(pinnedY, 'x', 'baseSqDischarge');
  assert.equal(swappedX.pinnedAxis, 'y');
  assert.equal(swappedX.preferredMetric, 'endSqDischarge');
  assert.equal(swappedX.xMetric, 'baseSqDischarge');
});

test('scatter Top 15 reports exact skipped high-value samples missing the other axis', () => {
  // 18 rows: top two rank values (210, 185) are missing Y (e.g. GITT / standalone_activation), one (100) is missing X
  const rows = [
    makeCexRow(1, { fileName: 'gitt_high.cex', summary: { firstSqDischarge: 185.36, retention: null } }),
    makeCexRow(2, { fileName: 'act_top.cex', summary: { firstSqDischarge: 164.92, retention: null } }),
    makeCexRow(3, { fileName: 'missing_x.cex', summary: { firstSqDischarge: null, retention: 99 } }),
    ...Array.from({ length: 18 }, (_, i) => makeCexRow(10 + i, {
      fileName: `cyc_${i}.cex`,
      summary: { firstSqDischarge: 210 - i * 4, retention: 80 },
    })),
  ];
  const x = (r) => r.summary.firstSqDischarge;
  const y = (r) => r.summary.retention;
  const top = model.prepareScatterPoints(rows, x, y, 'x', { sortMode: 'desc', rangeMode: 'top15' });
  assert.equal(top.points.length, 15);
  assert.equal(top.points[0].xy[0], 210);
  assert.equal(top.totalValid, 18);
  assert.equal(top.missingRank, 1);
  assert.equal(top.missingOther, 2);
  assert.equal(top.skippedTopCount, 2);
  assert.equal(top.skippedTopMax, 185.36);
  assert.deepEqual(top.skippedTop.map((s) => s.fileName), ['gitt_high.cex', 'act_top.cex']);

  // Outside Top 15 mode, skippedTop stays empty
  const all = model.prepareScatterPoints(rows, x, y, 'x', { sortMode: 'desc', rangeMode: 'all' });
  assert.equal(all.missingOther, 2);
  assert.equal(all.skippedTopCount, 0);
  assert.equal(all.skippedTopMax, null);
});

test('scatter Top 15 ranks valid pairs globally by either axis before display sorting', () => {
  const rows = Array.from({ length: 30 }, (_, i) => makeCexRow(i + 1, {
    folderPath: `group${i % 4}`, summary: {firstSqDischarge: i + 1, retention: 100 - i,
      endSqDischarge: 100 - i, ice: 100 - i, baseCycle: null, programType: 'gitt'},
  }));
  const get = id => columnsMod.CEX_STATIC_COLUMNS.find(c => c.id === id).getSortValue;
  const first = get('firstSqDischarge');
  // The two top sets are disjoint, so accidental ranking by the other axis cannot pass.
  const scrambled = [...rows.slice(0, 25), ...rows.slice(25).reverse()];
  for (const otherId of ['retention', 'endSqDischarge', 'ice']) {
    const other = get(otherId);
    for (const [x, y, axis] of [[first, other, 'x'], [other, first, 'y']]) {
      for (const sortMode of ['table', 'asc', 'desc']) {
        const opts = {sortMode, rangeMode: 'top15'};
        const eligible = model.chartRowsForPlot(scrambled, new Set([1, 2]), 'top15');
        const result = model.prepareScatterPoints(eligible, x, y, axis, opts);
        const expected = scrambled.filter(r => r.fileId > 15);
        if (sortMode !== 'table') expected.sort((a,b) => sortMode === 'asc' ? a.fileId-b.fileId : b.fileId-a.fileId);
        assert.equal(result.totalValid, 30);
        assert.deepEqual(result.points.map(p => [p.row.fileId, p.value, ...p.xy]), expected.map(r => [r.fileId, first(r), x(r), y(r)]));
        const inverse = model.prepareScatterPoints(eligible, x, y, axis === 'x' ? 'y' : 'x', opts);
        assert.deepEqual(inverse.points.map(p => p.row.fileId).sort((a,b) => a-b), rows.slice(0,15).map(r => r.fileId));
      }
    }
  }
});

test('scatter excludes null and non-finite coordinates before ranking and counts missing samples once', () => {
  const rows = Array.from({ length: 23 }, (_, i) => makeCexRow(i + 1, {
    summary: {firstSqDischarge: i === 0 ? null : i, retention: i < 20 ? i : [null, NaN, Infinity][i-20]},
  }));
  const x = r => r.summary.firstSqDischarge;
  const y = r => r.summary.retention;
  const options = {sortMode: 'desc', rangeMode: 'top15'};
  for (const [a,b,axis] of [[x,y,'x'], [y,x,'y']]) {
    const result = model.prepareScatterPoints(rows, a, b, axis, options);
    assert.deepEqual([result.missingRank, result.missingOther, result.totalValid], [1,3,19]);
    assert.deepEqual(result.points.map(p => p.value), Array.from({length: 15}, (_, i) => 19-i));
  }
  const picked = model.chartRowsForPlot(rows, new Set([1,2,21]), 'selected');
  const short = model.prepareScatterPoints(picked, x, y, 'x', {...options, rangeMode: 'selected'});
  assert.deepEqual([short.missingRank, short.missingOther, short.totalValid], [1,1,1]);
  assert.deepEqual(short.points.map(p => p.xy), [[1,1]]);
  const none = model.prepareScatterPoints(rows, () => null, () => null, 'y', options);
  assert.deepEqual([none.points.length, none.missingRank, none.missingOther], [0,23,0]);
});

test('scatter preserves zero, exact duplicate coordinates, sample identity and tied cutoff across folders', () => {
  const rows = Array.from({length: 18}, (_, i) => makeCexRow(i+1, {fileName: 'same.cex', folderPath: `sub${i}`,
    summary: {firstSqDischarge: i < 14 ? 210 : 0, ice: i === 0 ? 80.000001 : 80}}));
  const x = r => r.summary.firstSqDischarge;
  const y = r => r.summary.ice;
  const top = model.prepareScatterPoints(rows, x, y, 'x', {sortMode:'desc', rangeMode:'top15'});
  assert.equal(top.points.length, 15);
  assert.equal(top.locations.size, 3);
  assert.equal(top.locations.get('210,80').length, 13);
  assert.equal(top.locations.get('0,80')[0].row.fileId, 15);
  const all = model.prepareScatterPoints(rows, x, y, 'x', {sortMode:'desc', rangeMode:'all'});
  assert.equal(all.locations.get('0,80').length, 4);
  const view = {kind:'cex', mode:'scatter', rangeMode:'top15', sortMode:'desc', legendEnabled:true};
  assert.notEqual(model.chartViewKey(top.points, {...view, metrics:['a','b','x']}),
    model.chartViewKey(top.points, {...view, metrics:['a','b','y']}));
});

test('ECharts keeps distinct bars for duplicate names, opens at the highest row and scrolls down one row', () => {
  const echarts = require('echarts');
  const rows = Array.from({length: 20}, (_, i) => makeCexRow(i + 1, {
    fileName: `same-long-prefix-${Math.floor(i / 2)}-same-tail.cex`, folderPath: `sub${i % 2}`,
    summary: {firstSqDischarge: 100 + i},
  }));
  const chart = echarts.init(null, null, {renderer: 'svg', ssr: true, width: 800, height: 260});
  try {
    for (const rangeMode of ['top15', 'all']) {
      const {points} = model.prepareChartPoints(rows, r => r.summary.firstSqDischarge, {sortMode: 'desc', rangeMode});
      for (const horizontal of [false, true]) {
        const {data, inverse, formatter} = model.barCategories(points, horizontal);
        assert.equal(new Set(data).size, points.length);
        assert.equal(new Set(data.map(formatter)).size, points.length);
        assert.deepEqual(data, points.map(p => String(p.row.fileId)));
        if (!horizontal) continue;
        const n = model.horizontalVisibleCount(168);
        const {startValue, endValue} = model.computeDataZoomWindow(points.length, n, n);
        chart.setOption({animation: false, xAxis: {type: 'value'}, yAxis: {type: 'category', data, inverse, axisLabel: {formatter}},
          dataZoom: [{type: 'inside', yAxisIndex: 0, startValue, endValue}],
          series: ['sub0', 'sub1'].map(name => ({name, type: 'bar', stack: 'folder',
            data: points.map(p => p.folderKey === name ? {value: p.value, fileId: p.row.fileId} : null)})),
        }, true);
        const screen = () => chart.getModel().getSeries().flatMap(series => {
          const d = series.getData();
          return Array.from({length: d.count()}, (_, i) => d.getRawDataItem(i) &&
            [d.getItemLayout(i).y, d.getRawDataItem(i).fileId]).filter(Boolean);
        }).sort((a, b) => a[0] - b[0]).map(item => item[1]);
        assert.deepEqual(screen(), [20, 19, 18, 17, 16, 15]);
        chart.dispatchAction({type: 'dataZoom', dataZoomIndex: 0, startValue: 1, endValue: 6});
        assert.deepEqual(screen(), [19, 18, 17, 16, 15, 14]);
      }
    }
  } finally { chart.dispose(); }
});

test('zoom and hidden legend groups only carry over for the same ordered sample list, metric and scope', () => {
  const view = {kind: 'cex', mode: 'hbar', metrics: ['firstSqDischarge'], sortMode: 'desc', rangeMode: 'top15', legendEnabled: true};
  const pts = Array.from({length: 15}, (_, i) => ({row: makeCexRow(i+1)}));
  const key = model.chartViewKey(pts, view);
  assert.equal(model.chartViewKey(structuredClone(pts), view), key);
  assert.notEqual(model.chartViewKey([{row: makeCexRow(16)}, ...pts.slice(1)], view), key);
  assert.notEqual(model.chartViewKey([...pts].reverse(), view), key);
  for (const patch of [{rangeMode: 'all'}, {metrics: ['ice']}, {mode: 'bar'}, {sortMode: 'asc'}, {legendEnabled: false}]) {
    assert.notEqual(model.chartViewKey(pts, {...view, ...patch}), key);
  }
});

test('overview uses identical cycling names in presets, chart axes/tooltips and numeric exports', () => {
  const cols = columnsMod.getColumnsForKind('cex').filter((col) => ['baseSqDischarge', 'endSqDischarge', 'retention'].includes(col.id));
  const headers = cols.map(columnsMod.columnHeader);
  assert.deepEqual(headers, ['首圈循环圈比容量 (mAh/g)', '末圈循环圈比容量 (mAh/g)', '循环圈容量保持率 (%)']);
  assert.ok(cols.every((col) => col.chartable && col.defaultVisible && !col.shortLabel));
  for (const col of cols) {
    assert.ok(columnsMod.getColumnPresets('cex')[0].description.includes(col.label));
    assert.ok(model.formatBarTooltip('demo', columnsMod.columnHeader(col), 1).includes(col.label));
    assert.ok(model.formatScatterTooltip('demo', columnsMod.columnHeader(col), 1, 'Y', 2).includes(col.label));
  }
  const rows = [makeCexRow(1, {summary: {cutoffCycle: 50, cutoffReached: true}}),
    makeCexRow(2, {summary: {cutoffCycle: 50, cutoffReached: false, cutoffNote: '不足 50 圈（实测 30 圈）'}})];
  const payload = model.buildExportPayload(rows, cols.map((col, i) => ({id: col.id, header: headers[i]})),
    (row, id) => cols.find((col) => col.id === id).getExportValue(row));
  assert.deepEqual(payload.columns, [...headers, '截止圈说明']);
  assert.deepEqual(payload.rows[0], [170, 155, 91.2, '已达到第 50 圈']);
  assert.equal(payload.rows[1][3], '不足 50 圈（实测 30 圈）');
});

function stage(startCycle, endCycle, value, unit, visit = 1) {
  return {startCycle, endCycle, cycleCount: endCycle - startCycle + 1, rateKey: `${value}${unit}#${visit}`,
    cRate: unit === 'C' ? value : null, specificCurrentMaG: unit === 'mA/g' ? value : null, currentMa: value};
}

test('formal rates intersect the cycling interval, isolate units, merge visits and split multi-rate samples', () => {
  const rows = [
    [stage(1, 3, 0.1, 'C'), stage(4, 30, 1, 'C'), stage(31, 50, 1, 'C', 2), stage(51, 200, 2, 'C')],
    [stage(1, 50, 199.8, 'mA/g')], [stage(1, 50, 200.1, 'mA/g')], [stage(1, 50, 200, 'mA')],
    [stage(1, 26, 0.5, 'C'), stage(27, 49, 1, 'C')], [stage(1, 3, 0.5, 'C')],
    [stage(1, 50, 0.5, 'C', 2)], [stage(1, 50, 0.5, 'C')],
  ].map((rateStages, i) => makeCexRow(i + 1, {summary: {rateStages}}));
  const index = model.buildRateIndex(rows);
  assert.deepEqual(rows.map((r) => index.get(r.fileId)), ['1C', '200 mA/g', '200 mA/g', '200 mA', '多倍率 · 1C', '未识别', '0.5C', '0.5C']);
  assert.equal(model.rateCounts(rows, index).get('200 mA/g'), 2);
  assert.deepEqual(model.filterByRate(rows, index, '1C'), [rows[0]]);
  assert.deepEqual(model.chartRowsForPlot(model.filterByRate(rows, index, '0.5C'), new Set([7])), [rows[6]]);
  const cutoff = {...rows[4].summary, endCycle: 26};
  assert.deepEqual(model.formalRate(cutoff), {unit: 'C', value: 0.5, multi: false});
});

test('base filters stack with search and folder, minimum cycles only applies to CEX', () => {
  const rows = [makeCexRow(1), makeCexRow(2, {summary: {totalCycles: 4}}), makeCexRow(3, {state: 'error'}),
    makeCexRow(4, {folderPath: 'other'}), makeCexRow(5, {kind: 'CV', summary: {totalCycles: 0}})];
  const filters = {kind: 'cex', folder: 'sub', search: 'f', hideErrors: true, minCycles: 5};
  assert.deepEqual(model.filterOverviewRows(rows, filters), [rows[0]]);
  assert.deepEqual(model.filterOverviewRows(rows, {...filters, hideErrors: false}), [rows[0], rows[2]]);
  assert.deepEqual(model.filterOverviewRows(rows, {...filters, kind: 'CV'}), [rows[4]]);
});

test('overview conditions omit defaults and remove only the active chip, including per-row overrides', () => {
  const defaults = {tab: 'cex', ...model.DEFAULT_OVERVIEW_FILTERS, options: model.DEFAULT_OVERVIEW_OPTIONS};
  assert.deepEqual(model.overviewChips(defaults), {filters: [], rules: []});
  const state = {...defaults, search: 'sample', folderFilter: 'A', groupByFolder: true, minCycles: 20, hideErrors: true,
    tableRate: '1C', chartRate: '1C', options: {baseCycle: 3, activationLimitMaG: 50, cutoffCycle: 80,
      excludeLastCycle: true, ref1cMaG: 180, rateTolerancePct: 8, baseCycleOverrides: {'A/f.cex': 5}}};
  const {filters, rules} = model.overviewChips(state);
  assert.deepEqual(filters.map(c => c.key).sort(), ['folderFilter', 'groupByFolder', 'hideErrors', 'minCycles', 'search', 'tableRate']);
  assert.deepEqual(rules.map(c => c.key).sort(), Object.keys(defaults.options).sort());
  for (const chip of [...filters, ...rules]) {
    const next = {...state, ...model.resetOverviewCondition(state, chip.key)};
    const remaining = model.overviewChips(next);
    assert.deepEqual([...remaining.filters, ...remaining.rules], [...filters, ...rules].filter(c => c !== chip));
  }
  assert.deepEqual(model.resetOverviewCondition(state, 'tableRate'), {tableRate: '', chartRate: ''});
  const independent = {...state, syncRates: false, chartRate: '2C'};
  assert.deepEqual(model.resetOverviewCondition(independent, 'tableRate'), {tableRate: ''});
  assert.deepEqual(model.resetOverviewCondition(independent, 'syncRates'), {syncRates: true, chartRate: '1C'});
  assert.deepEqual(model.resetOverviewCondition(state, 'filters'), model.DEFAULT_OVERVIEW_FILTERS);
  assert.deepEqual({...state, ...model.resetOverviewCondition(state, 'all')}, defaults);
  const cv = {...state, tab: 'CV'};
  assert.deepEqual(model.overviewChips(cv).rules, []);
  assert.equal(model.resetOverviewCondition(cv, 'all').options, undefined);
});

test('removing applied overview rules recomputes once, filter changes preserve calculations and selection', () => {
  const {useOverviewStore: store} = loadTs('echem/overview/store.ts', {
    './model': model, '../../../services/engine': {},
  });
  let calls = 0;
  store.setState({recompute: async () => { calls++; }});
  const s = store.getState();
  s.toggleSelected(3);
  s.setOptions({baseCycle: 4, baseCycleOverrides: {'a.cex': 8}, cutoffCycle: 100});
  s.setMinCycles(10);
  s.resetCondition('filters');
  assert.equal(calls, 0);
  s.resetCondition('baseCycleOverrides');
  assert.equal(calls, 1);
  assert.deepEqual(store.getState().options.baseCycleOverrides, {});
  assert.equal(store.getState().options.baseCycle, 4);
  s.resetCondition('all');
  assert.equal(calls, 2);
  assert.deepEqual(store.getState().options, model.DEFAULT_OVERVIEW_OPTIONS);
  assert.ok(store.getState().selectedIds.has(3));
});

test('horizontal zoom window fits actual grid height, even below four rows and below old threshold', () => {
  for (const [height, rows] of [[0, 1], [50, 1], [56, 2], [111, 3], [112, 4], [171, 6], [560, 20]]) {
    const count = model.horizontalVisibleCount(height);
    assert.equal(count, rows);
    for (const total of [1, 5, 12, 93]) {
      assert.deepEqual(model.computeDataZoomWindow(total, count, count), {
        enabled: total > count, startValue: 0, endValue: Math.min(total, rows) - 1,
      });
    }
  }
});

test('short chart legends use the shortest unique path suffix without changing series keys', () => {
  const paths = ['(根目录)', 'A/child', 'A/child', 'B/child', 'D/y/child', 'E/y/child', 'C\\\\folder\\\\unique'];
  const names = model.shortLegendNames(paths);
  assert.deepEqual([...names.values()], ['(根目录)', 'A/child', 'B/child', 'D/y/child', 'E/y/child', 'unique']);
  assert.deepEqual([...names.keys()], [...new Set(paths)]);
  assert.deepEqual([...model.shortLegendNames(['sub', 'A/sub']).values()], ['sub', 'A/sub']);
});

test('collapsed chart remembers the last dragged percentage across hidden and expanded states', () => {
  const dragged = model.chartSplitState({collapsed: false, percentage: 42}, {asPercentage: 33, inPixels: 213});
  const hidden = model.chartSplitState(dragged, {asPercentage: 5, inPixels: model.COLLAPSED_CHART_HEIGHT});
  assert.deepEqual(hidden, {collapsed: true, percentage: 33});
  assert.equal(model.chartSplitState(hidden, {asPercentage: 0, inPixels: 0}), hidden);
  assert.deepEqual(model.chartSplitState(hidden, {asPercentage: hidden.percentage, inPixels: 212}), dragged);
});

test('explicit chart ranges support empty selection, all rows and automatic selection', () => {
  const rows = [makeCexRow(1), makeCexRow(2)];
  assert.deepEqual(model.chartRowsForPlot(rows, new Set([1]), 'auto'), [rows[0]]);
  assert.deepEqual(model.chartRowsForPlot(rows, new Set([1]), 'all'), rows);
  assert.deepEqual(model.chartRowsForPlot(rows, new Set(), 'selected'), []);
  assert.deepEqual(model.chartRowsForPlot(rows, new Set([2]), 'selected'), [rows[1]]);
});

test('rate lock, locate versus hover, per-file recalculation and returning to the snapshot preserve state', async () => {
  const rows = [makeCexRow(1), makeCexRow(2)];
  const calls = [];
  const {useOverviewStore, shouldLoadOverviewTarget} = loadTs('echem/overview/store.ts', {
    './model': model,
    '../../../services/engine': {
      ecOverviewPrewarm: async () => null,
      ecOverviewList: async () => ({ok: true, data: {items: rows, version: 3, next: null}}),
      ecOverviewBatch: async ({ids, options}) => {
        calls.push(ids);
        return {ok: true, data: {version: 3, stale: false, items: ids.map((id) => ({fileId: id, status: 'ok', stale: false,
          summary: {...rows[id - 1].summary, baseCycle: options.baseCycleOverrides[rows[id - 1].relativePath] ?? 4}}))}};
      },
    },
  });
  const state = useOverviewStore.getState;
  const target = {rootId: 8, scopeKey: '', scopeName: 'demo', version: 3};
  await state().loadTarget(target);
  state().setRate('table', '1C');
  assert.equal(state().chartRate, '1C');
  state().setRate('chart', '0.5C');
  assert.equal(state().tableRate, '0.5C');
  state().toggleSync();
  state().setRate('table', '1C');
  state().setRate('chart', '2C');
  assert.equal(state().tableRate, '1C');
  state().setGroupByFolder(true);
  state().toggleFolderCollapsed('sub');
  state().setHighlightedId(1);
  assert.equal(state().focus, null);
  assert.ok(state().collapsedFolders.has('sub'));
  state().locate(1);
  assert.ok(!state().collapsedFolders.has('sub'));
  state().setHighlightedId(null);
  assert.equal(state().focus.fileId, 1);
  state().locate(1);
  assert.equal(state().focus.seq, 2);
  state().locate(null);
  assert.equal(state().focus, null);
  state().setSearch('f'); state().setFolderFilter('sub'); state().setMinCycles(10); state().setHideErrors(true);
  state().toggleSelected(2);
  state().setOptions({cutoffCycle: 30, activationLimitMaG: 22});
  const second = state().rows[1];
  await state().adjustBase(rows[0], 8);
  assert.deepEqual(calls, [[1, 2], [1]]);
  assert.equal(state().rows[0].summary.baseCycle, 8);
  assert.equal(state().rows[1], second);
  assert.equal(shouldLoadOverviewTarget(target, state()), false);
  assert.deepEqual([state().search, state().folderFilter, state().minCycles, state().hideErrors,
    state().tableRate, state().chartRate, state().syncRates, state().selectedIds.has(2),
    state().options.cutoffCycle, state().options.activationLimitMaG, state().options.baseCycleOverrides],
    ['f', 'sub', 10, true, '1C', '2C', false, true, 30, 22, {'sub/f1.cex': 8}]);
  await state().adjustBase(rows[0], null);
  assert.equal(state().rows[0].summary.baseCycle, 4);
  state().toggleSync();
  assert.equal(state().chartRate, '1C');
});

test('center scroll accounts for sticky header and viewport edges; double-click ignores controls and errors', () => {
  const before = {style: {}, offsetHeight: 0};
  const after = {style: {}, offsetHeight: 0};
  let scroll;
  const container = {clientHeight: 300, scrollTop: 40, getBoundingClientRect: () => ({top: 10}),
    querySelector: (s) => s === 'thead' ? {getBoundingClientRect: () => ({height: 20})} : s.includes('before') ? before : after,
    scrollTo: (arg) => { scroll = arg; }};
  const row = {getBoundingClientRect: () => ({top: 400, bottom: 440, height: 40}), closest: () => null};
  model.centerOverviewRow(container, row);
  assert.deepEqual(scroll, {top: 290, behavior: 'smooth'});
  assert.equal(after.style.height, '120px');
  for (const kind of ['cex', 'CV', 'EIS']) {
    const item = makeCexRow(1, {kind});
    assert.equal(model.overviewDetailPath(item, {closest: () => null}), item.path);
    for (const element of ['input', 'button', '[role=dialog]']) {
      assert.equal(model.overviewDetailPath(item, {closest: (sel) => sel.includes(element)}), null);
    }
  }
  assert.equal(model.overviewDetailPath(makeCexRow(2, {state: 'error'}), {closest: () => null}), null);
});

test('formatActivationSummary distinguishes anomaly half-cycle, standalone activation, abnormal GITT, and no-discharge', () => {
  const halfEx = makeCexRow(1, {
    summary: {
      programType: 'cycling',
      activationCount: 2,
      activationRange: '2-3',
      leadingAnomalyCycles: [1],
      activationLastDischargeSq: 185.4,
    },
  });
  assert.equal(columnsMod.formatActivationSummary(halfEx.summary), '排C1 · 2-3圈 · 末185.4');

  const pureAct = makeCexRow(2, {
    summary: {
      programType: 'standalone_activation',
      activationCount: 3,
      activationRange: '1-3',
      baseCycle: null,
    },
  });
  assert.equal(columnsMod.formatActivationSummary(pureAct.summary), '纯活化 1-3圈');

  const specialAct = makeCexRow(3, {
    summary: {
      programType: 'special_activation',
      activationCount: 1,
      activationRange: '1',
      baseCycle: null,
    },
  });
  assert.equal(columnsMod.formatActivationSummary(specialAct.summary), '专项激活 1圈');

  const badGitt = makeCexRow(4, {
    summary: {
      programType: 'gitt',
      gittQuality: 'abnormal',
      activationCount: 3,
      activationRange: '1-3',
      baseCycle: null,
    },
  });
  assert.equal(columnsMod.formatActivationSummary(badGitt.summary), '1-3圈 · 脉冲异常');

  const noDis = makeCexRow(5, {
    summary: {
      programType: 'rate_test',
      activationCount: 0,
      activationRange: null,
      baseCycle: null,
      endCycle: null,
      totalCycles: 1,
    },
  });
  assert.equal(columnsMod.formatActivationSummary(noDis.summary), '待放电');
});

test('procedureFormat keeps unverified condition codes raw and formats cycle labels clearly', () => {
  const fmt = loadTs('echem/cex/procedureFormat.ts');
  assert.equal(fmt.formatCycleNumbers([1, 2, 3]), 'C1–C3');
  assert.equal(fmt.formatCycleNumbers([2, 3]), 'C2–C3');
  assert.equal(fmt.formatCycleNumbers([]), '无');
  assert.equal(
    fmt.formatActivationLabel({ activationCycles: [2, 3], leadingAnomalyCycles: [1] }),
    'C2–C3（排除 C1 异常半圈）',
  );
  assert.equal(
    fmt.formatConditionText({ kindCode: 3, kindLabel: '条件码 3', comparisonCode: 0, value: 0.004, unit: null }),
    '原码 3 = 0.004（比较码 0，未验证单位）',
  );
  assert.equal(
    fmt.formatConditionText({ kindCode: 6, kindLabel: '全局计数', comparisonCode: 0, value: 202, unit: 'cycle_counter' }),
    '全局计数 202（比较码 0）',
  );
  assert.equal(
    fmt.formatEntryParameter({ kind: 2, parameter: 0.2, parameterUnit: 'C', mode: 0x75 }),
    '0.2C',
  );
  assert.equal(
    fmt.formatEntryParameter({ kind: 2, parameter: 0.01, parameterUnit: 'A', mode: 0x03 }),
    '10 mA',
  );
  assert.equal(
    fmt.formatEntryParameter({ kind: 11, target: 7 }),
    '→ 步 7',
  );
});

test('hover linkage helpers index bar locations, build lightweight scatter overlay, and coalesce rAF updates', () => {
  const rows = [
    makeCexRow(10, { folderPath: 'A', summary: { firstSqDischarge: 180 } }),
    makeCexRow(20, { folderPath: 'B', summary: { firstSqDischarge: 170 } }),
    makeCexRow(30, { folderPath: 'A', summary: { firstSqDischarge: 160 } }),
  ];
  const points = rows.map((row) => ({ row, value: row.summary.firstSqDischarge, folderKey: row.folderPath }));
  const index = model.buildBarHighlightIndex(points, ['A', 'B']);
  assert.deepEqual(index.get(10), { seriesIndex: 0, dataIndex: 0 });
  assert.deepEqual(index.get(20), { seriesIndex: 1, dataIndex: 1 });
  assert.deepEqual(index.get(30), { seriesIndex: 0, dataIndex: 2 });
  assert.equal(index.get(999), undefined);

  const emptyOverlay = model.buildScatterHoverOverlaySeries();
  assert.equal(emptyOverlay.id, model.SCATTER_HOVER_OVERLAY_ID);
  assert.equal(emptyOverlay.animation, false);
  assert.equal(emptyOverlay.silent, true);
  assert.equal(emptyOverlay.z, 10);
  assert.deepEqual(emptyOverlay.data, []);

  const hitOverlay = model.buildScatterHoverOverlaySeries({ xy: [170, 91.2] });
  assert.equal(hitOverlay.id, model.SCATTER_HOVER_OVERLAY_ID);
  assert.equal(hitOverlay.data.length, 1);
  assert.deepEqual(hitOverlay.data[0].value, [170, 91.2]);
  assert.equal(hitOverlay.data[0].symbolSize, 14);

  // Coalescer flushes only the latest value per animation frame and supports cancel()
  const applied = [];
  const queue = [];
  let nextId = 1;
  const coalescer = model.createRafCoalescer(
    (v) => applied.push(v),
    (cb) => { const id = nextId++; queue.push({ id, cb }); return id; },
    (id) => { const idx = queue.findIndex((q) => q.id === id); if (idx >= 0) queue.splice(idx, 1); },
  );
  coalescer.schedule(1);
  coalescer.schedule(2);
  coalescer.schedule(3);
  assert.equal(queue.length, 1);
  assert.deepEqual(applied, []);
  queue.shift().cb();
  assert.deepEqual(applied, [3]);

  coalescer.schedule(4);
  coalescer.cancel();
  assert.equal(queue.length, 0);
  assert.deepEqual(applied, [3]);
});

test('setHighlightedId skips duplicate writes and preserves non-hover state', () => {
  const { useOverviewStore } = loadTs('echem/overview/store.ts', {
    './model': model,
    '../../../services/engine': {},
  });
  let notifications = 0;
  const unsub = useOverviewStore.subscribe(() => { notifications += 1; });
  useOverviewStore.getState().setHighlightedId(null);
  assert.equal(notifications, 0);
  useOverviewStore.getState().setHighlightedId(7);
  assert.equal(notifications, 1);
  useOverviewStore.getState().setHighlightedId(7);
  assert.equal(notifications, 1);
  useOverviewStore.getState().setHighlightedId(null);
  assert.equal(notifications, 2);
  unsub();
});

test('changeFilter filters new, updated, and new_or_updated rows accurately', () => {
  const rows = [
    { ...makeCexRow(1), changeKind: 'new' },
    { ...makeCexRow(2), changeKind: 'updated' },
    { ...makeCexRow(3), changeKind: 'seen' },
    { ...makeCexRow(4) }, // undefined treated as seen
  ];
  const base = { kind: 'cex', folder: '', search: '' };
  assert.deepEqual(model.filterOverviewRows(rows, { ...base, changeFilter: 'all' }).map(r => r.fileId), [1, 2, 3, 4]);
  assert.deepEqual(model.filterOverviewRows(rows, { ...base, changeFilter: 'new' }).map(r => r.fileId), [1]);
  assert.deepEqual(model.filterOverviewRows(rows, { ...base, changeFilter: 'updated' }).map(r => r.fileId), [2]);
  assert.deepEqual(model.filterOverviewRows(rows, { ...base, changeFilter: 'new_or_updated' }).map(r => r.fileId), [1, 2]);
});

test('time filters support firstSeenAt, mtimeNs, startTime across presets and custom local bounds', () => {
  const now = new Date(2026, 11, 20, 15, 0, 0, 0); // 2026-12-20 15:00 local
  const localDayIso = (y, m, d, h = 10) => new Date(y, m - 1, d, h, 0, 0, 0).toISOString();
  const localDayNs = (y, m, d, h = 10) => new Date(y, m - 1, d, h, 0, 0, 0).getTime() * 1e6;
  const rows = [
    { ...makeCexRow(1, { summary: { startTime: '2026-12-20 08:30:00' } }), firstSeenAt: localDayIso(2026, 12, 20), mtimeNs: localDayNs(2026, 12, 20) },
    { ...makeCexRow(2, { summary: { startTime: '2026-12-18 09:00:00' } }), firstSeenAt: localDayIso(2026, 12, 18), mtimeNs: localDayNs(2026, 12, 18) },
    { ...makeCexRow(3, { summary: { startTime: '2026-12-14 09:00:00' } }), firstSeenAt: localDayIso(2026, 12, 14), mtimeNs: localDayNs(2026, 12, 14) },
    { ...makeCexRow(4, { summary: { startTime: '2026-11-25 09:00:00' } }), firstSeenAt: localDayIso(2026, 11, 25), mtimeNs: localDayNs(2026, 11, 25) },
    { ...makeCexRow(5, { summary: { startTime: '' } }), firstSeenAt: null, mtimeNs: localDayNs(2026, 11, 10) },
  ];
  const base = { kind: 'cex', folder: '', search: '', nowMs: now.getTime() };

  // When time filter is 'all', rows missing firstSeenAt remain visible
  assert.deepEqual(model.filterOverviewRows(rows, { ...base, timeField: 'firstSeenAt', timePreset: 'all' }).map(r => r.fileId), [1, 2, 3, 4, 5]);

  for (const field of ['firstSeenAt', 'mtimeNs', 'startTime']) {
    assert.deepEqual(model.filterOverviewRows(rows, { ...base, timeField: field, timePreset: 'today' }).map(r => r.fileId), [1]);
    assert.deepEqual(model.filterOverviewRows(rows, { ...base, timeField: field, timePreset: '3d' }).map(r => r.fileId), [1, 2]);
    assert.deepEqual(model.filterOverviewRows(rows, { ...base, timeField: field, timePreset: '7d' }).map(r => r.fileId), [1, 2, 3]);
    assert.deepEqual(model.filterOverviewRows(rows, { ...base, timeField: field, timePreset: '30d' }).map(r => r.fileId), [1, 2, 3, 4]);
    assert.deepEqual(model.filterOverviewRows(rows, { ...base, timeField: field, timePreset: 'custom', timeFrom: '2026-12-14', timeTo: '2026-12-18' }).map(r => r.fileId), [2, 3]);
    assert.deepEqual(model.filterOverviewRows(rows, { ...base, timeField: field, timePreset: 'custom', timeFrom: '2026-12-18', timeTo: '' }).map(r => r.fileId), [1, 2]);
    // Row 5 has valid mtimeNs (Nov 10 <= Dec 14), but missing firstSeenAt & startTime
    const expectedBefore = field === 'mtimeNs' ? [3, 4, 5] : [3, 4];
    assert.deepEqual(model.filterOverviewRows(rows, { ...base, timeField: field, timePreset: 'custom', timeFrom: '', timeTo: '2026-12-14' }).map(r => r.fileId), expectedBefore);
  }
  // mtimeNs matches row 5 when date spans Nov 10
  assert.deepEqual(model.filterOverviewRows(rows, { ...base, timeField: 'mtimeNs', timePreset: 'custom', timeFrom: '2026-11-01', timeTo: '2026-11-15' }).map(r => r.fileId), [5]);
  // firstSeenAt excludes row 5 (null)
  assert.deepEqual(model.filterOverviewRows(rows, { ...base, timeField: 'firstSeenAt', timePreset: 'custom', timeFrom: '2026-11-01', timeTo: '2026-11-15' }), []);
});

test('programType, terminalStatus, hideMissingMass, warningsOnly filters and chips stack cleanly', () => {
  const rows = [
    { ...makeCexRow(1, { summary: { programType: 'cycling', massMg: 2.0, warnings: [] } }), changeKind: 'new', terminalStatus: 'completed' },
    { ...makeCexRow(2, { summary: { programType: 'rate_test', massMg: null, warnings: ['缺质量'] } }), changeKind: 'updated', terminalStatus: 'protected_or_abnormal' },
    { ...makeCexRow(3, { summary: { programType: 'gitt', massMg: 1.5, warnings: ['脉冲异常'] } }), changeKind: 'new', terminalStatus: 'user_stopped' },
    { ...makeCexRow(4, { summary: { programType: 'standalone_activation', massMg: 1.8, warnings: [] } }), hasNoDischarge: true },
    { ...makeCexRow(5, { summary: { programType: 'special_activation', totalCycles: 0, endCycle: null, firstQDischarge: null, lastCycleMayBeRunning: false, warnings: [] } }) },
    { ...makeCexRow(6, { summary: { programType: undefined, massMg: 2.0, warnings: [] } }) },
    { ...makeCexRow(7, { kind: 'CV', summary: { warnings: ['跳过 1 行'] } }), changeKind: 'new' },
  ];
  const base = { kind: 'cex', folder: '', search: '' };
  assert.deepEqual(model.filterOverviewRows(rows, { ...base, programTypeFilter: 'rate_test' }).map(r => r.fileId), [2]);
  assert.deepEqual(model.filterOverviewRows(rows, { ...base, programTypeFilter: 'gitt' }).map(r => r.fileId), [3]);
  assert.deepEqual(model.filterOverviewRows(rows, { ...base, programTypeFilter: 'standalone_activation' }).map(r => r.fileId), [4]);
  assert.deepEqual(model.filterOverviewRows(rows, { ...base, programTypeFilter: 'special_activation' }).map(r => r.fileId), [5]);
  assert.deepEqual(model.filterOverviewRows(rows, { ...base, programTypeFilter: 'unknown' }).map(r => r.fileId), [6]);

  assert.deepEqual(model.filterOverviewRows(rows, { ...base, terminalStatusFilter: 'completed' }).map(r => r.fileId), [1]);
  assert.deepEqual(model.filterOverviewRows(rows, { ...base, terminalStatusFilter: 'user_stopped' }).map(r => r.fileId), [3]);
  assert.deepEqual(model.filterOverviewRows(rows, { ...base, terminalStatusFilter: 'protected_or_abnormal' }).map(r => r.fileId), [2]);
  assert.deepEqual(model.filterOverviewRows(rows, { ...base, terminalStatusFilter: 'no_discharge' }).map(r => r.fileId), [4, 5]);
  assert.deepEqual(model.filterOverviewRows(rows, { ...base, terminalStatusFilter: 'unknown' }).map(r => r.fileId), [6]);

  assert.deepEqual(model.filterOverviewRows(rows, { ...base, hideMissingMass: true }).map(r => r.fileId), [1, 3, 4, 5, 6]);
  assert.deepEqual(model.filterOverviewRows(rows, { ...base, warningsOnly: true }).map(r => r.fileId), [2, 3]);
  assert.deepEqual(model.filterOverviewRows(rows, { kind: 'CV', folder: '', search: '', warningsOnly: true }).map(r => r.fileId), [7]);

  // Combined multi-dimensional filter
  assert.deepEqual(
    model.filterOverviewRows(rows, {
      ...base,
      changeFilter: 'new',
      programTypeFilter: 'gitt',
      terminalStatusFilter: 'user_stopped',
      hideMissingMass: true,
      warningsOnly: true,
    }).map(r => r.fileId),
    [3],
  );

  // Chips generation & single removal for every new filter
  const fullState = {
    tab: 'cex',
    ...model.DEFAULT_OVERVIEW_FILTERS,
    options: model.DEFAULT_OVERVIEW_OPTIONS,
    changeFilter: 'new_or_updated',
    timeField: 'mtimeNs',
    timePreset: '7d',
    programTypeFilter: 'rate_test',
    terminalStatusFilter: 'completed',
    hideMissingMass: true,
    warningsOnly: true,
  };
  const { filters } = model.overviewChips(fullState);
  assert.deepEqual(
    filters.map(f => f.key).sort(),
    ['changeFilter', 'hideMissingMass', 'programTypeFilter', 'terminalStatusFilter', 'timePreset', 'warningsOnly'],
  );
  for (const chip of filters) {
    const next = { ...fullState, ...model.resetOverviewCondition(fullState, chip.key) };
    const remaining = model.overviewChips(next).filters;
    assert.deepEqual(remaining, filters.filter(c => c !== chip));
  }
  const cvChips = model.overviewChips({ ...fullState, tab: 'CV' }).filters;
  assert.deepEqual(cvChips.map(f => f.key).sort(), ['changeFilter', 'timePreset', 'warningsOnly']);
});

test('smart batch scheduling puts cache hits first in large batches and uncached small files first', () => {
  const { __overviewStoreTest } = loadTs('echem/overview/store.ts', {
    './model': model,
    '../../../services/engine': { ecOverviewPrewarm: async () => null },
  });
  const rows = [
    { fileId: 1, kind: 'cex', size: 900, cacheHint: 'none' },
    { fileId: 2, kind: 'cex', size: 50, cacheHint: 'disk' },
    { fileId: 3, kind: 'cex', size: 200, cacheHint: 'none' },
    { fileId: 4, kind: 'cex', size: 80, cacheHint: 'memory' },
    { fileId: 5, kind: 'cex', size: 100, cacheHint: 'none' },
    { fileId: 6, kind: 'cex', size: 500, cacheHint: 'none' },
    { fileId: 7, kind: 'cex', size: 300, cacheHint: 'none' },
    { fileId: 8, kind: 'CV', size: 10, cacheHint: 'none' },
  ];
  const chunks = __overviewStoreTest.buildOrderedChunks(rows, 'cex');
  // Cache hits [2, 4] come FIRST together, then uncached sorted ascending by size [5(100), 3(200), 7(300), 6(500), 1(900)], then CV [8]
  assert.deepEqual(chunks, [[2, 4], [5, 3, 7, 6, 1], [8]]);

  // Pure uncached CEX uses small first batch (4) then steady batch (12) for fast first paint
  const uncachedMany = Array.from({ length: 10 }, (_, i) => ({
    fileId: i + 1,
    kind: 'cex',
    size: (10 - i) * 100,
    cacheHint: 'none',
  }));
  const uncachedChunks = __overviewStoreTest.buildOrderedChunks(uncachedMany, 'cex');
  assert.deepEqual(uncachedChunks, [[10, 9, 8, 7], [6, 5, 4, 3, 2, 1]]);
});

test('batch progress accurately counts memory/disk cacheSource, newly parsed, and failures', async () => {
  const { useOverviewStore, __overviewStoreTest } = loadTs('echem/overview/store.ts', {
    './model': model,
    '../../../services/engine': {
      ecOverviewPrewarm: async () => null,
      ecOverviewList: async () => ({
        ok: true,
        data: {
          version: 1,
          rootId: 1,
          scopeKey: '',
          total: 4,
          next: null,
          items: [
            { fileId: 1, path: 'a', relativePath: 'a', folderPath: '', fileName: 'a.cex', kind: 'cex', digest: 'd1', size: 10, mtimeNs: 1, cacheHint: 'memory', changeKind: 'seen', firstSeenAt: '2026-12-10T00:00:00Z' },
            { fileId: 2, path: 'b', relativePath: 'b', folderPath: '', fileName: 'b.cex', kind: 'cex', digest: 'd2', size: 20, mtimeNs: 2, cacheHint: 'disk', changeKind: 'new', firstSeenAt: '2026-12-20T00:00:00Z' },
            { fileId: 3, path: 'c', relativePath: 'c', folderPath: '', fileName: 'c.cex', kind: 'cex', digest: 'd3', size: 30, mtimeNs: 3, cacheHint: 'none', changeKind: 'updated', firstSeenAt: '2026-12-18T00:00:00Z' },
            { fileId: 4, path: 'd', relativePath: 'd', folderPath: '', fileName: 'd.cex', kind: 'cex', digest: 'd4', size: 40, mtimeNs: 4, cacheHint: 'none' },
          ],
        },
      }),
      ecOverviewBatch: async ({ ids }) => ({
        ok: true,
        data: {
          rootId: 1,
          version: 1,
          stale: false,
          items: ids.map((id) => {
            if (id === 1) return { fileId: 1, status: 'ok', stale: false, cached: false, cacheSource: 'memory', summary: { totalCycles: 10, warnings: [] } };
            if (id === 2) return { fileId: 2, status: 'ok', stale: false, cached: true, cacheSource: 'disk', summary: { totalCycles: 12, warnings: [] } };
            if (id === 3) return { fileId: 3, status: 'ok', stale: false, cached: false, cacheSource: 'none', terminalStatus: 'completed', summary: { totalCycles: 20, warnings: [] } };
            return { fileId: 4, status: 'error', stale: false, error: '损坏文件' };
          }),
        },
      }),
    },
  });

  // Verify tally helper handles memory, disk, none, legacy cached, and error
  assert.deepEqual(
    __overviewStoreTest.tallyBatchProgress([
      { fileId: 1, status: 'ok', stale: false, cached: false, cacheSource: 'memory' },
      { fileId: 2, status: 'ok', stale: false, cacheSource: 'disk' },
      { fileId: 3, status: 'ok', stale: false, cached: true },
      { fileId: 4, status: 'ok', stale: false, cacheSource: 'none' },
      { fileId: 5, status: 'error', stale: false, error: 'x' },
    ]),
    { cached: 3, parsed: 1, failed: 1 },
  );

  await useOverviewStore.getState().loadTarget({ rootId: 1, scopeKey: '', scopeName: 'root', version: 1 });
  const st = useOverviewStore.getState();
  assert.equal(st.batchDone, 4);
  assert.equal(st.batchTotal, 4);
  assert.equal(st.batchCached, 2); // memory (even though legacy cached=false!) + disk
  assert.equal(st.batchParsed, 1);
  assert.equal(st.batchFailed, 1);
  assert.equal(st.batchPhase, 'idle');
  assert.equal(st.loadingBatch, false);
  // Preserves list metadata (changeKind, firstSeenAt) when batch omits it
  assert.equal(st.rows.find(r => r.fileId === 2).changeKind, 'new');
  assert.equal(st.rows.find(r => r.fileId === 2).firstSeenAt, '2026-12-20T00:00:00Z');
  assert.equal(st.rows.find(r => r.fileId === 3).terminalStatus, 'completed');
});
