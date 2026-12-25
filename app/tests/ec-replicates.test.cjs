const assert = require('node:assert/strict');
const test = require('node:test');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const ts = require('typescript');

function loadTs(relative, imports = {}) {
  const { outputText } = ts.transpileModule(
    readFileSync(join(__dirname, '../src', relative), 'utf8'),
    { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } },
  );
  const exports = {};
  const resolve = (name) => {
    if (Object.prototype.hasOwnProperty.call(imports, name)) return imports[name];
    if (name === './scopeTree' || name === '../features/echem/overview/scopeTree') {
      return loadTs('features/echem/overview/scopeTree.ts');
    }
    return require(name);
  };
  new Function('exports', 'require', outputText)(exports, resolve);
  return exports;
}

const i18n = loadTs('i18n/zh.ts', { '../../package.json': require('../package.json') });
const model = loadTs('features/echem/overview/model.ts', { '../../../i18n': i18n });
const rep = loadTs('features/echem/overview/replicates.ts', { './model': model });

const DEFAULT_OPTS = model.DEFAULT_OVERVIEW_OPTIONS;

function makeCexRow(fileId, overrides = {}) {
  const summary = {
    channel: `00${(fileId % 9) + 1}`,
    barcode: `BC${fileId}`,
    batch: 'B1',
    startTime: `2026-12-01 09:${String(fileId % 60).padStart(2, '0')}:00`,
    endTime: '2026-12-10 09:00:00',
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
    baseReason: 'auto',
    endCycle: 100,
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
    programType: 'cycling',
    programTypeLabel: '常规循环',
    plannedRateC: 0.5,
    plannedRateLabel: '0.5C',
    voltageWindow: '2.7–4.3V',
    baseSqDischarge: 170,
    baseQDischarge: 0.34,
    endSqDischarge: 155,
    endQDischarge: 0.31,
    retention: 91.0,
    meanEfficiency: 99.5,
    ceCount: 97,
    baseV50: 3.7,
    lastV50: 3.62,
    voltageDecayMv: 80,
    baseMeanDischargeVoltage: 3.68,
    lastMeanDischargeVoltage: 3.6,
    rateStages: [
      {
        stageIndex: 1,
        rateKey: '0.5C#1',
        label: '0.5C',
        currentMa: 0.2,
        specificCurrentMaG: 100,
        cRate: 0.5,
        startCycle: 1,
        endCycle: 100,
        cycleCount: 100,
        meanDischargeSq: 160,
        stdDischargeSq: 2,
        meanDischargeQ: 0.32,
      },
    ],
    mixedCycles: [],
    warnings: [],
    ...overrides.summary,
  };
  return {
    fileId,
    path: `C:\\data\\${overrides.relativePath ?? `grpA/f${fileId}.cex`}`,
    relativePath: overrides.relativePath ?? `grpA/f${fileId}.cex`,
    folderPath: overrides.folderPath ?? 'grpA',
    fileName: overrides.fileName ?? `f${fileId}.cex`,
    kind: overrides.kind ?? 'cex',
    digest: overrides.digest ?? String(fileId).padStart(64, '0'),
    size: 1000,
    mtimeNs: overrides.mtimeNs ?? 1,
    state: overrides.state ?? 'ok',
    stale: false,
    summary: overrides.state === 'error' ? undefined : summary,
    error: overrides.error,
  };
}

function makeHub(rows, assignments, opts = {}) {
  const schemes = opts.schemes ?? [{ id: 1, uuid: 'sc-1', name: '方案一', color: null, note: '', sortOrder: 0, createdAt: '', updatedAt: '' }];
  const samples = opts.samples ?? [{ id: 10, uuid: 'sp-10', schemeId: 1, name: 'AM10', formula: 'LiNi0.9O2', processNote: '750℃', color: null, sortOrder: 0, createdAt: '', updatedAt: '' }];
  const refs = opts.refs ?? [];
  const ignoredIds = new Set(opts.ignoredIds ?? []);
  const resolvedEcByFileId = {};
  for (const r of rows) {
    const sid = Object.prototype.hasOwnProperty.call(assignments, r.fileId) ? assignments[r.fileId] : null;
    resolvedEcByFileId[r.fileId] = {
      fileId: r.fileId,
      digest: r.digest,
      matchedDigest: r.digest,
      matchSource: 'digest',
      sampleId: sid,
      ignored: ignoredIds.has(r.fileId),
    };
  }
  return { schemes, samples, refs, resolvedEcByFileId };
}

function makeAnn(digest, overrides = {}) {
  return {
    digest,
    starred: false,
    starredAt: null,
    excluded: false,
    excludeReason: '',
    excludedAt: null,
    restoredAt: null,
    excludeHistory: [],
    note: '',
    canonicalRelPath: null,
    lastRelPath: '',
    lastFileName: '',
    updatedAt: '2026-12-20T00:00:00Z',
    ...overrides,
  };
}

function approx(actual, expected, eps = 1e-9, msg) {
  assert.ok(actual != null && Math.abs(actual - expected) <= eps, `${msg ?? ''}: expected ${expected}, got ${actual}`);
}

test('computeMetricStats uses exact sample SD (ddof=1) and returns null SD for n < 2', () => {
  const s0 = rep.computeMetricStats([]);
  assert.equal(s0.n, 0);
  assert.equal(s0.mean, null);
  assert.equal(s0.sd, null);
  assert.equal(s0.median, null);
  assert.equal(rep.formatMeanSd(s0), '—');

  const s1 = rep.computeMetricStats([150]);
  assert.equal(s1.n, 1);
  approx(s1.mean, 150);
  assert.equal(s1.sd, null);
  assert.equal(s1.cvPct, null);
  assert.equal(rep.formatMeanSd(s1, 1), '150.0');
  assert.equal(rep.formatMeanSd(s1, 1).includes('±'), false);

  const s8 = rep.computeMetricStats([10, 12, 23, 23, 16, 23, 21, 16, null, NaN]);
  assert.equal(s8.n, 8);
  approx(s8.mean, 18);
  approx(s8.sd, Math.sqrt(192 / 7));
  approx(s8.median, 18.5);
  assert.equal(s8.min, 10);
  assert.equal(s8.max, 23);
  approx(s8.cvPct, (Math.sqrt(192 / 7) / 18) * 100);
});

test('deduplicates same-digest copies within a hub sample with canonical priority and flags cross-sample duplicates', () => {
  const d1 = 'a'.repeat(64);
  const d2 = 'b'.repeat(64);
  const rows = [
    makeCexRow(1, { folderPath: 'AM10', fileName: '没容量XX_cell_0.5C.cex', relativePath: 'AM10/没容量XX_cell_0.5C.cex', digest: d1, summary: { endSqDischarge: 150 } }),
    makeCexRow(2, { folderPath: 'AM10', fileName: 'cell_0.5C.cex', relativePath: 'AM10/cell_0.5C.cex', digest: d1, summary: { endSqDischarge: 150 } }),
    makeCexRow(3, { folderPath: 'AM10', fileName: 'cell_0.5C_copyB.cex', relativePath: 'AM10/cell_0.5C_copyB.cex', digest: d1, summary: { endSqDischarge: 150 } }),
    makeCexRow(4, { folderPath: 'AM10', fileName: 'cell2_0.5C.cex', relativePath: 'AM10/cell2_0.5C.cex', digest: d2, summary: { endSqDischarge: 160 } }),
    makeCexRow(5, { folderPath: 'AM20', fileName: 'cell2_other.cex', relativePath: 'AM20/cell2_other.cex', digest: d2, summary: { endSqDischarge: 160 } }),
  ];
  const hubContext = makeHub(rows, { 1: 10, 2: 10, 3: 10, 4: 10, 5: 20 }, {
    samples: [
      { id: 10, uuid: 's10', schemeId: 1, name: 'AM10', formula: '', processNote: '', color: null, sortOrder: 0, createdAt: '', updatedAt: '' },
      { id: 20, uuid: 's20', schemeId: 1, name: 'AM20', formula: '', processNote: '', color: null, sortOrder: 1, createdAt: '', updatedAt: '' },
    ],
  });

  const res1 = rep.computeReplicateStats(rows, rep.emptyReplicateMeta(), { options: DEFAULT_OPTS, hubContext });
  const am10 = res1.buckets.find((b) => b.groupKey === 'hub:10');
  assert.equal(am10.groupName, 'AM10');
  assert.equal(am10.groupSource, 'hub');
  assert.equal(am10.n, 2);
  assert.equal(am10.duplicateCount, 2);
  assert.equal(am10.crossGroupDupCount, 1);
  assert.equal(res1.byFileId.get(2).isCanonical, true);
  assert.equal(res1.byFileId.get(1).status, 'duplicate');
  assert.equal(res1.byFileId.get(3).status, 'duplicate');
  assert.equal(res1.byFileId.get(4).duplicateElsewhere, true);
  approx(am10.stats.endSqDischarge.mean, 155);
  approx(am10.stats.endSqDischarge.sd, Math.sqrt(50));

  const meta2 = rep.emptyReplicateMeta();
  meta2.annotationsByDigest[d1] = makeAnn(d1, { canonicalRelPath: 'AM10/cell_0.5C_copyB.cex' });
  const res2 = rep.computeReplicateStats(rows, meta2, { options: DEFAULT_OPTS, hubContext });
  assert.equal(res2.byFileId.get(3).isCanonical, true);
  assert.equal(res2.byFileId.get(2).status, 'duplicate');
});

test('isolates non-cycling programs and splits different planned C rates into separate buckets', () => {
  const rows = [
    makeCexRow(1, { summary: { programType: 'cycling', plannedRateC: 0.5, plannedRateLabel: '0.5C', endSqDischarge: 150 } }),
    makeCexRow(2, { summary: { programType: 'cycling', plannedRateC: 0.5, plannedRateLabel: '0.5C', endSqDischarge: 154 } }),
    makeCexRow(3, { summary: { programType: 'cycling', plannedRateC: 1.0, plannedRateLabel: '1C', endSqDischarge: 130 } }),
    makeCexRow(4, { summary: { programType: 'gitt', programTypeLabel: 'GITT', plannedRateLabel: '0.1C脉冲', endSqDischarge: 90 } }),
    makeCexRow(5, { summary: { programType: 'rate_test', programTypeLabel: '倍率测试', plannedRateLabel: '0.2–5C', endSqDischarge: 110 } }),
    makeCexRow(6, { summary: { programType: 'standalone_activation', programTypeLabel: '纯活化', plannedRateLabel: '0.1C', endSqDischarge: 195 } }),
  ];
  const hubContext = makeHub(rows, { 1: 10, 2: 10, 3: 10, 4: 10, 5: 10, 6: 10 });

  const res = rep.computeReplicateStats(rows, rep.emptyReplicateMeta(), { options: DEFAULT_OPTS, hubContext });
  assert.equal(res.buckets.length, 2);
  const b05 = res.buckets.find((b) => b.rateBucket === '0.5C');
  const b1 = res.buckets.find((b) => b.rateBucket === '1C');
  assert.ok(b05 && b1);
  assert.equal(b05.n, 2);
  approx(b05.stats.endSqDischarge.mean, 152);
  assert.equal(b1.n, 1);
  approx(b1.stats.endSqDischarge.mean, 130);
  assert.equal(b1.stats.endSqDischarge.sd, null);
  assert.equal(res.totalIsolated, 3);
  assert.equal(b05.isolatedCounts.gitt, 1);
  assert.equal(b05.isolatedCounts.rate_test, 1);
  assert.equal(b05.isolatedCounts.standalone_activation, 1);
});

test('isolates unreached cutoff cells from endpoint denominators while keeping first-cycle metrics', () => {
  const rows = [
    makeCexRow(1, { summary: { cutoffCycle: 100, cutoffReached: true, endCycle: 100, firstSqDischarge: 180, endSqDischarge: 160, retention: 90 } }),
    makeCexRow(2, { summary: { cutoffCycle: 100, cutoffReached: true, endCycle: 100, firstSqDischarge: 184, endSqDischarge: 164, retention: 92 } }),
    makeCexRow(3, { summary: { cutoffCycle: 100, cutoffReached: false, endCycle: 60, firstSqDischarge: 190, endSqDischarge: 175, retention: 97 } }),
  ];
  const hubContext = makeHub(rows, { 1: 10, 2: 10, 3: 10 });
  const res = rep.computeReplicateStats(rows, rep.emptyReplicateMeta(), {
    options: { ...DEFAULT_OPTS, cutoffCycle: 100 },
    hubContext,
  });
  const b = res.buckets[0];
  assert.equal(b.n, 3);
  assert.equal(b.unreachedCutoffCount, 1);
  assert.equal(b.stats.firstSqDischarge.n, 3);
  approx(b.stats.firstSqDischarge.mean, (180 + 184 + 190) / 3);
  assert.equal(b.stats.endSqDischarge.n, 2);
  approx(b.stats.endSqDischarge.mean, 162);
  assert.equal(b.stats.retention.n, 2);
  approx(b.stats.retention.mean, 91);
  // Item 31: auto-representative is disabled globally; no manual rep -> null
  assert.equal(b.rep, null);
  assert.equal(b.repSource, 'none');
});

test('representative selection is strictly manual (no auto fallback), respects priority, and warns on stale manual rep', () => {
  const d1 = '1'.repeat(64);
  const d2 = '2'.repeat(64);
  const d3 = '3'.repeat(64);
  const rows = [
    makeCexRow(1, { fileName: 'low.cex', digest: d1, summary: { firstSqDischarge: 170, endSqDischarge: 140, retention: 82 } }),
    makeCexRow(2, { fileName: 'mid.cex', digest: d2, summary: { firstSqDischarge: 180, endSqDischarge: 155, retention: 90 } }),
    makeCexRow(3, { fileName: 'high.cex', digest: d3, summary: { firstSqDischarge: 195, endSqDischarge: 175, retention: 96 } }),
  ];
  const hubContext = makeHub(rows, { 1: 10, 2: 10, 3: 10 });

  // No manual rep marked -> strictly rep === null, repSource === 'none'
  const autoRes = rep.computeReplicateStats(rows, rep.emptyReplicateMeta(), { options: DEFAULT_OPTS, hubContext });
  assert.equal(autoRes.buckets[0].rep, null);
  assert.equal(autoRes.buckets[0].repSource, 'none');
  assert.equal(autoRes.buckets[0].members.some((m) => m.isRep), false);

  const starMeta = rep.emptyReplicateMeta();
  starMeta.annotationsByDigest[d3] = makeAnn(d3, { starred: true, starredAt: '2026-12-20T01:00:00Z' });
  const starRes = rep.computeReplicateStats(rows, starMeta, { options: DEFAULT_OPTS, hubContext });
  assert.equal(starRes.buckets[0].rep.row.fileId, 3);
  assert.equal(starRes.buckets[0].repSource, 'manual_star');

  // Manual group override uses hub:<sampleId>
  starMeta.groupPrefs['hub:10'] = { groupKey: 'hub:10', repDigest: d1, note: '主代表', updatedAt: '2026-12-20T02:00:00Z' };
  const grpRes = rep.computeReplicateStats(rows, starMeta, { options: DEFAULT_OPTS, hubContext });
  assert.equal(grpRes.buckets[0].rep.row.fileId, 1);
  assert.equal(grpRes.buckets[0].repSource, 'manual_group');

  // Excluding manual group rep falls back to manual_star (if present) + warning
  // Item 22: excluded cells NEVER re-enter denominator even if legacy includeExcluded flag is passed
  starMeta.annotationsByDigest[d1] = makeAnn(d1, { excluded: true, excludeReason: '短路' });
  const fbRes = rep.computeReplicateStats(rows, starMeta, { options: DEFAULT_OPTS, includeExcluded: true, hubContext });
  assert.equal(fbRes.buckets[0].rep.row.fileId, 3);
  assert.equal(fbRes.buckets[0].repSource, 'manual_star');
  assert.equal(fbRes.buckets[0].n, 2);
  assert.equal(fbRes.buckets[0].excludedCount, 1);
  assert.match(fbRes.buckets[0].repFallbackWarning, /low\.cex/);

  // Excluding remaining manual star -> NO auto fallback (rep === null, repSource === 'none')
  starMeta.annotationsByDigest[d3] = makeAnn(d3, { starred: true, excluded: true, excludeReason: '漏液' });
  const fbRes2 = rep.computeReplicateStats(rows, starMeta, { options: DEFAULT_OPTS, includeExcluded: true, hubContext });
  assert.equal(fbRes2.buckets[0].rep, null);
  assert.equal(fbRes2.buckets[0].repSource, 'none');
  assert.equal(fbRes2.buckets[0].n, 1);
  assert.equal(fbRes2.buckets[0].excludedCount, 2);
  assert.equal(fbRes2.buckets[0].stats.endSqDischarge.sd, null);
  approx(fbRes2.buckets[0].stats.endSqDischarge.mean, 155);

  const excRes = rep.computeReplicateStats(rows, starMeta, { options: DEFAULT_OPTS, includeExcluded: false, hubContext });
  assert.equal(excRes.buckets[0].n, 1);
  assert.equal(excRes.buckets[0].stats.endSqDischarge.sd, null);
  approx(excRes.buckets[0].stats.endSqDischarge.mean, 155);
});

test('buildReplicateExportPayload builds 3 exact sheets with Hub metadata and null SD when n < 2', () => {
  const d1 = 'c'.repeat(64);
  const d2 = 'd'.repeat(64);
  const rows = [
    makeCexRow(1, { digest: d1, fileName: 'only.cex', summary: { endSqDischarge: 155 } }),
    makeCexRow(2, { digest: d2, fileName: 'bad.cex', summary: { endSqDischarge: 80 } }),
  ];
  const hubContext = makeHub(rows, { 1: 10, 2: 10 });
  const meta = rep.emptyReplicateMeta();
  meta.annotationsByDigest[d2] = makeAnn(d2, { excluded: true, excludeReason: '漏液/干涸', note: '测试记录' });

  const statsRes = rep.computeReplicateStats(rows, meta, { options: DEFAULT_OPTS, includeExcluded: false, hubContext });
  const exported = rep.buildReplicateExportPayload(statsRes, {
    scopeName: 'Single',
    tableRate: '',
    programTypeFilter: 'all',
    isolateProgramInReplicate: true,
    splitByRate: true,
    includeExcluded: false,
    rateBucketMode: 'planned_c',
    collapseSnapshotDups: true,
    schemeFilterLabel: '方案一',
    options: DEFAULT_OPTS,
    exportedAt: '2026-12-21T00:00:00Z',
  });

  assert.equal(exported.summarySheet.columns.length, 34);
  assert.equal(exported.summarySheet.rows.length, 1);
  assert.equal(exported.detailSheet.columns.length, 27);
  assert.equal(exported.detailSheet.rows.length, 2);
  assert.ok(exported.metaSheet.rows.some(([k, v]) => k === 'SD 计算方式' && v === '样本标准差；少于 2 颗电池时不计算'));
  assert.ok(exported.metaSheet.rows.some(([k, v]) => k === '分组来源' && v === '总样品库'));
  assert.ok(exported.metaSheet.rows.some(([k, v]) => k === '倍率分桶模式' && String(v).includes('原生计划 C 倍率')));
  assert.ok(exported.metaSheet.rows.some(([k, v]) => k === '同通道快照去重' && String(v).includes('开启')));

  const row = exported.summarySheet.rows[0];
  const srcIdx = exported.summarySheet.columns.indexOf('分组来源');
  const endSdIdx = exported.summarySheet.columns.indexOf('末圈比容量 SD');
  const repIdx = exported.summarySheet.columns.indexOf('代表电池');
  assert.equal(row[srcIdx], '总样品库');
  assert.equal(row[endSdIdx], null);
  // Item 31: auto-rep disabled -> unstarred single cell is not auto-marked as representative
  assert.equal(row[repIdx], '');

  const exclDetail = exported.detailSheet.rows.find((r) => r[2] === 'bad.cex');
  const reasonIdx = exported.detailSheet.columns.indexOf('剔除理由(含历史保留)');
  const denomIdx = exported.detailSheet.columns.indexOf('是否参与当前分母(是/否)');
  assert.equal(exclDetail[reasonIdx], '漏液/干涸');
  assert.equal(exclDetail[denomIdx], '否');
});

test('Item 22: overviewChips never emits includeExcluded contrast chip even if legacy flag is true', () => {
  const defaults = { tab: 'cex', ...model.DEFAULT_OVERVIEW_FILTERS, options: DEFAULT_OPTS };
  assert.deepEqual(model.overviewChips(defaults), { filters: [], rules: [] });

  const withExc = { ...defaults, includeExcluded: true };
  assert.deepEqual(model.overviewChips(withExc).filters, []);
  assert.deepEqual(model.overviewChips({ ...withExc, tab: 'CV' }).filters, []);
});

test('mockEcFolder supports all 7 ec.replicate_* commands and preserves excludeReason on restore', () => {
  const store = new Map();
  const prevStorage = global.localStorage;
  global.localStorage = {
    getItem: (k) => store.get(k) ?? null,
    setItem: (k, v) => store.set(k, v),
    removeItem: (k) => store.delete(k),
  };
  try {
    const mockMod = loadTs('services/mockEcFolder.ts', {});
    const sel = mockMod.mockEcFolder('ec.watch_select', { path: 'D:\\demo-ec' });
    assert.equal(sel.ok, true);
    const rootId = sel.data.root.id;

    const loaded = mockMod.mockEcFolder('ec.replicate_meta_load', { rootId, scopeKey: '' });
    assert.equal(loaded.ok, true);
    assert.ok(Object.keys(loaded.data.resolvedByFileId).length >= 13);

    const d = 'a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f02';
    const exc = mockMod.mockEcFolder('ec.replicate_annotate', {
      rootId,
      items: [{ digest: d, excluded: true, excludeReason: '接触不良', note: '第一次测试' }],
    });
    assert.equal(exc.ok, true);
    assert.equal(exc.data.updated[0].excluded, true);
    assert.equal(exc.data.updated[0].excludeReason, '接触不良');

    const rest = mockMod.mockEcFolder('ec.replicate_annotate', {
      rootId,
      items: [{ digest: d, excluded: false }],
    });
    assert.equal(rest.ok, true);
    assert.equal(rest.data.updated[0].excluded, false);
    assert.equal(rest.data.updated[0].excludeReason, '接触不良');
    assert.equal(rest.data.updated[0].excludeHistory.length, 2);

    const repSet = mockMod.mockEcFolder('ec.replicate_group_rep', { groupKey: 'hub:1', repDigest: d, note: '主组' });
    assert.equal(repSet.ok, true);

    const exp = mockMod.mockEcFolder('ec.replicate_export', {
      format: 'csv',
      path: 'D:\\out\\rep.csv',
      summarySheet: { columns: ['a'], rows: [[1]] },
      detailSheet: { columns: ['b'], rows: [[2], [3]] },
    });
    assert.equal(exp.ok, true);
    assert.equal(exp.data.summaryRows, 1);
    assert.equal(exp.data.detailRows, 2);
    assert.equal(exp.data.extraPaths.length, 1);
  } finally {
    if (prevStorage === undefined) delete global.localStorage;
    else global.localStorage = prevStorage;
  }
});

test('B2: loadReplicateMeta guards against out-of-order race and loadTarget clears per-root state on root switch', async () => {
  const resolvers = [];
  const mockEngine = {
    ecOverviewPrewarm: async () => null,
    ecOverviewList: async () => ({
      ok: true,
      data: { version: 1, rootId: 2, scopeKey: '', total: 0, next: null, items: [] },
    }),
    ecOverviewBatch: async () => ({ ok: true, data: { rootId: 2, version: 1, stale: false, items: [] } }),
    ecReplicateMetaLoad: ({ rootId }) => new Promise((resolve) => {
      resolvers.push({ rootId, resolve });
    }),
    engineCommand: async (cmd, payload) => {
      if (cmd === 'hub.unlinked_count') {
        return { ok: true, data: { validPendingEcCount: 0, totalPendingEcCount: 0, pendingXrdCount: 0, ignoredEcCount: 0 } };
      }
      return {
        ok: true,
        data: {
          rootId: payload.rootId ?? null,
          rootKey: '',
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
    },
  };
  const { useOverviewStore } = loadTs('features/echem/overview/store.ts', {
    '../../../services/engine': mockEngine,
    './model': model,
  });

  const s = useOverviewStore.getState();
  const p1 = s.loadReplicateMeta({ rootId: 1, scopeKey: '', scopeName: 'r1', version: 1 });
  const p2 = s.loadReplicateMeta({ rootId: 2, scopeKey: '', scopeName: 'r2', version: 1 });
  assert.equal(useOverviewStore.getState().replicateLoading, true);

  resolvers[1].resolve({
    ok: true,
    data: {
      rootId: 2,
      rootKey: 'r2',
      annotationsByDigest: { d1: makeAnn('d1') },
      resolvedByFileId: { 99: { fileId: 99, digest: 'd1', matchedDigest: 'd1', matchSource: 'digest', annotation: null, customGroupId: null } },
      groups: [],
      groupPrefs: { 'hub:1': { groupKey: 'hub:1', repDigest: 'd1', note: 'n', updatedAt: '' } },
    },
  });
  await p2;
  assert.equal(useOverviewStore.getState().replicateMeta.rootId, 2);
  assert.equal(useOverviewStore.getState().replicateLoading, false);

  resolvers[0].resolve({
    ok: true,
    data: { rootId: 1, rootKey: 'r1', annotationsByDigest: {}, resolvedByFileId: {}, groups: [], groupPrefs: {} },
  });
  await p1;
  assert.equal(useOverviewStore.getState().replicateMeta.rootId, 2);
  assert.equal(useOverviewStore.getState().replicateLoading, false);

  useOverviewStore.setState({
    target: { rootId: 2, scopeKey: '', scopeName: 'r2', version: 1 },
    focusedBucketId: 'hub:1::0.5C',
    hubContext: {
      ...useOverviewStore.getState().hubContext,
      resolvedEcByFileId: { 99: { fileId: 99, digest: 'd1', matchedDigest: 'd1', matchSource: 'digest', sampleId: 1, ignored: false } },
    },
  });
  const loadP = useOverviewStore.getState().loadTarget({ rootId: 3, scopeKey: '', scopeName: 'r3', version: 1 });
  const immediately = useOverviewStore.getState();
  assert.equal(immediately.focusedBucketId, null);
  assert.deepEqual(immediately.replicateMeta.resolvedByFileId, {});
  assert.deepEqual(immediately.hubContext.resolvedEcByFileId, {});
  assert.ok(immediately.replicateMeta.annotationsByDigest.d1);
  assert.ok(immediately.replicateMeta.groupPrefs['hub:1']);
  const last = resolvers[resolvers.length - 1];
  last.resolve({ ok: true, data: { ...immediately.replicateMeta, rootId: 3, rootKey: 'r3' } });
  await loadP;
});
