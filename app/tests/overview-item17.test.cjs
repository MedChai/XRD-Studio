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
    startTime: `2026-11-20 10:${String(fileId % 60).padStart(2, '0')}:00`,
    endTime: '2026-11-30 10:00:00',
    massMg: 1.5,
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
    firstQCharge: 0.3,
    firstQDischarge: 0.27,
    firstSqCharge: 200,
    firstSqDischarge: 180,
    ice: 90,
    firstV50: 3.8,
    activationCount: 3,
    activationRange: '1-3',
    activationLastDischargeSq: 185,
    activationLastDischargeQ: 0.277,
    activationAvgDischargeSq: 182,
    activationAvgDischargeQ: 0.273,
    activationAvgCe: 94,
    activationCycles: [],
    programType: 'cycling',
    programTypeLabel: '常规循环',
    plannedSummary: '0.1C×3 → 1C×200',
    plannedRateC: 1.0,
    plannedRateLabel: '1C',
    voltageWindow: '2.7–4.3V',
    measuredVoltageWindow: '2.70–4.30V',
    baseSqDischarge: 170,
    baseQDischarge: 0.255,
    endSqDischarge: 155,
    endQDischarge: 0.2325,
    retention: 91.2,
    meanEfficiency: 99.6,
    ceCount: 97,
    baseV50: 3.75,
    lastV50: 3.68,
    voltageDecayMv: 70,
    baseMeanDischargeVoltage: 3.72,
    lastMeanDischargeVoltage: 3.65,
    rateStages: [
      {
        stageIndex: 1,
        rateKey: '1C#1',
        label: '1C',
        currentMa: 0.3,
        specificCurrentMaG: 200,
        cRate: null,
        startCycle: 4,
        endCycle: 100,
        cycleCount: 97,
        meanDischargeSq: 155,
        stdDischargeSq: 1,
        meanDischargeQ: 0.2325,
      },
    ],
    mixedCycles: [],
    warnings: [],
    ...overrides.summary,
  };
  return {
    fileId,
    path: `D:\\data\\${overrides.relativePath ?? `dir${fileId}/f${fileId}.cex`}`,
    relativePath: overrides.relativePath ?? `dir${fileId}/f${fileId}.cex`,
    folderPath: overrides.folderPath ?? `dir${fileId}`,
    fileName: overrides.fileName ?? `f${fileId}.cex`,
    kind: 'cex',
    digest: overrides.digest ?? String(fileId).padStart(64, '0'),
    size: 1000,
    mtimeNs: overrides.mtimeNs ?? 100,
    state: overrides.state ?? 'ok',
    stale: false,
    summary: overrides.state === 'error' ? undefined : summary,
    error: overrides.error,
  };
}

function makeScheme(id, name, sortOrder = 0) {
  return { id, uuid: `sc-${id}`, name, color: null, note: '', sortOrder, createdAt: '', updatedAt: '' };
}

function makeSample(id, schemeId, name, extra = {}) {
  return {
    id, uuid: `sp-${id}`, schemeId, name, formula: extra.formula ?? '', processNote: extra.processNote ?? '',
    color: extra.color ?? null, sortOrder: extra.sortOrder ?? 0, createdAt: '', updatedAt: '',
  };
}

function approx(actual, expected, eps = 1e-6) {
  assert.ok(actual != null && Math.abs(actual - expected) <= eps, `expected ${expected}, got ${actual}`);
}

test('Item 17: groups strictly by Hub samples and keeps unlinked files out of main replicate buckets', () => {
  const rows = [
    makeCexRow(1, { folderPath: '碎片目录A', summary: { endSqDischarge: 150 } }),
    makeCexRow(2, { folderPath: '碎片目录B', summary: { endSqDischarge: 160 } }),
    makeCexRow(3, { folderPath: '碎片目录C', summary: { endSqDischarge: 170 } }),
    makeCexRow(4, { folderPath: '碎片目录D', summary: { endSqDischarge: 180 } }),
  ];
  const hubContext = {
    schemes: [makeScheme(1, '方案A')],
    samples: [makeSample(101, 1, 'AM10-10', { formula: 'LiNi0.9O2', processNote: '750℃' })],
    refs: [],
    resolvedEcByFileId: {
      1: { fileId: 1, digest: rows[0].digest, matchedDigest: rows[0].digest, matchSource: 'digest', sampleId: 101, ignored: false },
      2: { fileId: 2, digest: rows[1].digest, matchedDigest: rows[1].digest, matchSource: 'digest', sampleId: 101, ignored: false },
      3: { fileId: 3, digest: rows[2].digest, matchedDigest: rows[2].digest, matchSource: 'digest', sampleId: null, ignored: false },
      4: { fileId: 4, digest: rows[3].digest, matchedDigest: rows[3].digest, matchSource: 'digest', sampleId: null, ignored: true },
    },
  };

  const res = rep.computeReplicateStats(rows, rep.emptyReplicateMeta(), { options: DEFAULT_OPTS, hubContext });
  assert.equal(res.buckets.length, 1);
  assert.equal(res.buckets[0].groupKey, 'hub:101');
  assert.equal(res.buckets[0].groupName, 'AM10-10');
  assert.equal(res.buckets[0].n, 2);
  assert.equal(res.unlinkedCount, 1);
  assert.equal(res.unlinkedMembers[0].row.fileId, 3);
  assert.equal(res.ignoredCount, 1);
  assert.equal(res.byFileId.get(4).status, 'ignored');
});

test('Item 17: cross-scheme ref samples appear with [对照] badge when filtering by scheme', () => {
  const rows = [
    makeCexRow(1, { summary: { endSqDischarge: 170 } }),
    makeCexRow(2, { summary: { endSqDischarge: 145 } }),
    makeCexRow(3, { summary: { endSqDischarge: 160 } }),
  ];
  const hubContext = {
    schemes: [makeScheme(1, 'AlMg', 0), makeScheme(2, 'Nb', 1)],
    samples: [
      makeSample(1, 1, '空白对照', { sortOrder: 0 }),
      makeSample(2, 1, 'AM10-10', { sortOrder: 1 }),
      makeSample(3, 2, 'Nb-1', { sortOrder: 0 }),
    ],
    refs: [{ schemeId: 2, sampleId: 1, refLabel: '空白对照', sortOrder: 0, addedAt: '' }],
    resolvedEcByFileId: {
      1: { fileId: 1, digest: rows[0].digest, matchedDigest: rows[0].digest, matchSource: 'digest', sampleId: 3, ignored: false },
      2: { fileId: 2, digest: rows[1].digest, matchedDigest: rows[1].digest, matchSource: 'digest', sampleId: 1, ignored: false },
      3: { fileId: 3, digest: rows[2].digest, matchedDigest: rows[2].digest, matchSource: 'digest', sampleId: 2, ignored: false },
    },
  };

  // Filter by scheme 2 (Nb) -> includes Nb-1 (own) + 空白对照 (ref), excludes AM10-10
  const filteredRows = model.filterOverviewRows(rows, {
    kind: 'cex', folder: '', search: '', hubSchemeFilter: 2, hubContext,
  });
  assert.deepEqual(filteredRows.map((r) => r.fileId), [1, 2]);

  const res = rep.computeReplicateStats(filteredRows, rep.emptyReplicateMeta(), {
    options: DEFAULT_OPTS, hubContext, hubSchemeFilter: 2,
  });
  assert.equal(res.buckets.length, 2);
  assert.equal(res.buckets[0].groupName, 'Nb-1');
  assert.equal(res.buckets[0].isRefSample, false);
  assert.equal(res.buckets[1].groupName, '空白对照');
  assert.equal(res.buckets[1].isRefSample, true);
  assert.equal(res.buckets[1].refLabel, '空白对照');
});

test('Item 17: planned C rate merges 190/200 mA/g, distinguishes voltage windows, and falls back when absent', () => {
  const rows = [
    makeCexRow(1, { summary: { plannedRateC: 1.0, plannedRateLabel: '1C', voltageWindow: '2.7–4.3V', rateStages: [{ stageIndex: 1, rateKey: '190#1', label: '190 mA/g', currentMa: 0.285, specificCurrentMaG: 190, cRate: null, startCycle: 4, endCycle: 100, cycleCount: 97, meanDischargeSq: 150, stdDischargeSq: 1, meanDischargeQ: 0.22 }] } }),
    makeCexRow(2, { summary: { plannedRateC: 1.0, plannedRateLabel: '1C', voltageWindow: '2.7–4.3V', rateStages: [{ stageIndex: 1, rateKey: '200#1', label: '200 mA/g', currentMa: 0.3, specificCurrentMaG: 200, cRate: null, startCycle: 4, endCycle: 100, cycleCount: 97, meanDischargeSq: 160, stdDischargeSq: 1, meanDischargeQ: 0.24 }] } }),
    makeCexRow(3, { summary: { plannedRateC: 1.0, plannedRateLabel: '1C', voltageWindow: '2.5–4.7V', rateStages: [{ stageIndex: 1, rateKey: '200#1', label: '200 mA/g', currentMa: 0.3, specificCurrentMaG: 200, cRate: null, startCycle: 4, endCycle: 100, cycleCount: 97, meanDischargeSq: 170, stdDischargeSq: 1, meanDischargeQ: 0.25 }] } }),
    makeCexRow(4, { summary: { plannedRateC: null, plannedRateLabel: '', voltageWindow: '', rateStages: [{ stageIndex: 1, rateKey: '100#1', label: '100 mA/g', currentMa: 0.15, specificCurrentMaG: 100, cRate: null, startCycle: 4, endCycle: 100, cycleCount: 97, meanDischargeSq: 180, stdDischargeSq: 1, meanDischargeQ: 0.27 }] } }),
  ];

  // Single window merges 190 & 200 mA/g into one "1C" bucket
  const singleWin = model.buildRateIndexByMode(rows.slice(0, 2), 'planned_c', 5);
  assert.equal(singleWin.multiWindow, false);
  assert.equal(singleWin.index.get(1), '1C');
  assert.equal(singleWin.index.get(2), '1C');

  // Measured mode splits 190 vs 200 mA/g (190 * 1.05 = 199.5 < 200)
  const measured = model.buildRateIndexByMode(rows.slice(0, 2), 'measured_ma_g', 5);
  assert.notEqual(measured.index.get(1), measured.index.get(2));

  // Multiple voltage windows attach window to label + fallback flags missing plannedRateLabel
  const multiWin = model.buildRateIndexByMode(rows, 'planned_c', 5);
  assert.equal(multiWin.multiWindow, true);
  assert.equal(multiWin.index.get(1), '1C · 2.7–4.3V');
  assert.equal(multiWin.index.get(2), '1C · 2.7–4.3V');
  assert.equal(multiWin.index.get(3), '1C · 2.5–4.7V');
  assert.equal(multiWin.fallbackIds.has(4), true);
  assert.equal(multiWin.index.get(4), '100 mA/g');
});

test('Item 17: collapses same (channel, startTime) snapshot duplicates including 2012 clock-reset channels', () => {
  const rows = [
    // Normal pair: full 204 cycles vs .cex.cex 11 cycles
    makeCexRow(1, { fileName: 'Nb1_1C_006_3.cex', mtimeNs: 500, summary: { channel: '006', startTime: '2026-11-20 14:11:02', totalCycles: 204, endSqDischarge: 168 } }),
    makeCexRow(2, { fileName: 'Nb1_1C_006_3.cex.cex', mtimeNs: 200, summary: { channel: '006', startTime: '2026-11-20 14:11:02', totalCycles: 11, endSqDischarge: 174 } }),
    // Clock-reset 033 channel pair: mass correction 1.80 -> 1.44 mg
    makeCexRow(3, { fileName: 'AM_033_2.cex', mtimeNs: 600, summary: { channel: '033', startTime: '2012-03-14 08:22:10', totalCycles: 100, massMg: 1.44, endSqDischarge: 160 } }),
    makeCexRow(4, { fileName: 'AM_033_2_Edit.cex', mtimeNs: 300, summary: { channel: '033', startTime: '2012-03-14 08:22:10', totalCycles: 100, massMg: 1.80, endSqDischarge: 128 } }),
  ];
  const hubContext = {
    schemes: [makeScheme(1, 'S1')],
    samples: [makeSample(10, 1, 'Nb1')],
    refs: [],
    resolvedEcByFileId: Object.fromEntries(rows.map((r) => [r.fileId, { fileId: r.fileId, digest: r.digest, matchedDigest: r.digest, matchSource: 'digest', sampleId: 10, ignored: false }])),
  };

  const collapsed = rep.computeReplicateStats(rows, rep.emptyReplicateMeta(), {
    options: DEFAULT_OPTS, hubContext, collapseSnapshotDups: true,
  });
  assert.equal(collapsed.buckets[0].n, 2);
  assert.equal(collapsed.totalSnapshotDups, 2);
  assert.equal(collapsed.byFileId.get(1).snapshotRole, 'keeper');
  assert.equal(collapsed.byFileId.get(2).status, 'snapshot_dup');
  assert.equal(collapsed.byFileId.get(3).snapshotRole, 'keeper');
  assert.equal(collapsed.byFileId.get(3).clockSuspicious, true);
  assert.equal(collapsed.byFileId.get(4).status, 'snapshot_dup');
  approx(collapsed.buckets[0].stats.endSqDischarge.mean, 164);

  // When collapseSnapshotDups is off, all 4 participate
  const uncollapsed = rep.computeReplicateStats(rows, rep.emptyReplicateMeta(), {
    options: DEFAULT_OPTS, hubContext, collapseSnapshotDups: false,
  });
  assert.equal(uncollapsed.buckets[0].n, 4);
  assert.equal(uncollapsed.totalSnapshotDups, 0);
});

test('Item 17: no_discharge never enters valid denominator and GITT with zero first cycle is not marked dead', () => {
  const rows = [
    makeCexRow(1, { summary: { healthFlag: 'ok', endSqDischarge: 155 } }),
    makeCexRow(2, { summary: { totalCycles: 1, firstQDischarge: 0, firstSqDischarge: null, endSqDischarge: null, endCycle: null, healthFlag: 'no_discharge' } }),
    // GITT with firstSq=0, endSq=158 -> must be ok, NOT dead
    makeCexRow(3, { summary: { programType: 'gitt', programTypeLabel: 'GITT', firstSqDischarge: 0, endSqDischarge: 158, massMg: 1.5, healthFlag: undefined } }),
    // Dead cycling cell (firstSq=6.4)
    makeCexRow(4, { summary: { programType: 'cycling', firstSqDischarge: 6.4, endSqDischarge: 0.4, totalCycles: 6, massMg: 1.5, healthFlag: undefined } }),
  ];
  assert.equal(model.resolveCellHealth(rows[2]).flag, 'ok');
  assert.equal(model.resolveCellHealth(rows[3]).flag, 'dead');

  const hubContext = {
    schemes: [makeScheme(1, 'S1')],
    samples: [makeSample(10, 1, 'S10')],
    refs: [],
    resolvedEcByFileId: Object.fromEntries(rows.map((r) => [r.fileId, { fileId: r.fileId, digest: r.digest, matchedDigest: r.digest, matchSource: 'digest', sampleId: 10, ignored: false }])),
  };

  // Even when isolateProgramInReplicate=false, no_discharge MUST NOT enter valid denominator
  const res = rep.computeReplicateStats(rows, rep.emptyReplicateMeta(), {
    options: DEFAULT_OPTS, hubContext, isolateProgramInReplicate: false,
  });
  assert.equal(res.byFileId.get(2).status, 'no_discharge');
  assert.equal(res.byFileId.get(2).includedInDenominator, false);
  assert.equal(res.totalNoDischarge, 1);
  assert.equal(res.totalDead, 1);
  assert.ok(res.byFileId.get(1).includedInDenominator);
});

test('Item 17: hides n=0 placeholder buckets and collects non-cycling-only samples separately', () => {
  const rows = [
    makeCexRow(1, { summary: { programType: 'rate_test', programTypeLabel: '倍率测试', plannedRateLabel: '0.2–5C' } }),
    makeCexRow(2, { summary: { programType: 'gitt', programTypeLabel: 'GITT', plannedRateLabel: '0.1C脉冲' } }),
    makeCexRow(3, { summary: { programType: 'cycling', healthFlag: 'no_discharge', firstQDischarge: 0, endSqDischarge: null } }),
  ];
  const hubContext = {
    schemes: [makeScheme(1, 'S1')],
    samples: [
      makeSample(10, 1, '仅倍率GITT样品'),
      makeSample(20, 1, '全未放电样品'),
    ],
    refs: [],
    resolvedEcByFileId: {
      1: { fileId: 1, digest: rows[0].digest, matchedDigest: rows[0].digest, matchSource: 'digest', sampleId: 10, ignored: false },
      2: { fileId: 2, digest: rows[1].digest, matchedDigest: rows[1].digest, matchSource: 'digest', sampleId: 10, ignored: false },
      3: { fileId: 3, digest: rows[2].digest, matchedDigest: rows[2].digest, matchSource: 'digest', sampleId: 20, ignored: false },
    },
  };

  const res = rep.computeReplicateStats(rows, rep.emptyReplicateMeta(), { options: DEFAULT_OPTS, hubContext });
  assert.equal(res.buckets.length, 0); // zero n=0 placeholder buckets!
  assert.equal(res.nonCyclingSamples.length, 1);
  assert.equal(res.nonCyclingSamples[0].sampleName, '仅倍率GITT样品');
  assert.equal(res.nonCyclingSamples[0].programCounts.rate_test, 1);
  assert.equal(res.nonCyclingSamples[0].programCounts.gitt, 1);
  assert.equal(res.totalNoDischarge, 1);
});

test('Item 17: overviewStore guards hub.load and hub.unlinked_count out-of-order races', async () => {
  const hubResolvers = [];
  const countResolvers = [];
  const mockEngine = {
    ecOverviewPrewarm: async () => null,
    ecOverviewList: async () => ({ ok: true, data: { version: 1, rootId: 1, scopeKey: '', total: 0, next: null, items: [] } }),
    ecOverviewBatch: async () => ({ ok: true, data: { rootId: 1, version: 1, stale: false, items: [] } }),
    ecReplicateMetaLoad: async () => ({ ok: true, data: rep.emptyReplicateMeta() }),
    engineCommand: (cmd, payload) => new Promise((resolve) => {
      if (cmd === 'hub.load') hubResolvers.push({ rootId: payload.rootId, resolve });
      else if (cmd === 'hub.unlinked_count') countResolvers.push({ rootId: payload.rootId, resolve });
    }),
  };
  const { useOverviewStore } = loadTs('features/echem/overview/store.ts', {
    '../../../services/engine': mockEngine,
    './model': model,
  });

  const s = useOverviewStore.getState();
  const h1 = s.loadHubContext({ rootId: 1, scopeKey: '', scopeName: 'r1', version: 1 });
  const h2 = s.loadHubContext({ rootId: 2, scopeKey: '', scopeName: 'r2', version: 1 });
  hubResolvers[1].resolve({ ok: true, data: { rootId: 2, rootKey: 'r2', schemes: [makeScheme(2, 'S2')], samples: [], refs: [], xrdLinks: [], ecLinks: [], ignores: [], xrdTagsByDatasetId: {}, resolvedEcByFileId: {}, migratedLegacyGroupCount: 0 } });
  await h2;
  hubResolvers[0].resolve({ ok: true, data: { rootId: 1, rootKey: 'r1', schemes: [makeScheme(1, 'S1')], samples: [], refs: [], xrdLinks: [], ecLinks: [], ignores: [], xrdTagsByDatasetId: {}, resolvedEcByFileId: {}, migratedLegacyGroupCount: 0 } });
  await h1;
  assert.equal(useOverviewStore.getState().hubContext.rootId, 2);
  assert.equal(useOverviewStore.getState().hubContext.schemes[0].name, 'S2');

  const c1 = s.loadUnlinkedCount({ rootId: 1, scopeKey: '', scopeName: 'r1', version: 1 });
  const c2 = s.loadUnlinkedCount({ rootId: 2, scopeKey: '', scopeName: 'r2', version: 1 });
  countResolvers[1].resolve({ ok: true, data: { validPendingEcCount: 7, totalPendingEcCount: 9, pendingXrdCount: 1, ignoredEcCount: 2 } });
  await c2;
  countResolvers[0].resolve({ ok: true, data: { validPendingEcCount: 99, totalPendingEcCount: 99, pendingXrdCount: 0, ignoredEcCount: 0 } });
  await c1;
  assert.equal(useOverviewStore.getState().unlinkedCount.validPendingEcCount, 7);
});

test('Item 17: mockEcFolder emits plannedRateLabel, voltageWindow, channel, clockSuspicious, healthFlag, snapshot dup, and no_discharge', () => {
  const store = new Map();
  const prevStorage = global.localStorage;
  global.localStorage = {
    getItem: (k) => store.get(k) ?? null,
    setItem: (k, v) => store.set(k, v),
    removeItem: (k) => store.delete(k),
  };
  try {
    const mockMod = loadTs('services/mockEcFolder.ts', {});
    const sel = mockMod.mockEcFolder('ec.watch_select', { path: 'D:\\demo-item17' });
    const rootId = sel.data.root.id;
    const batch = mockMod.mockEcFolder('ec.overview_batch', {
      rootId, version: 1, ids: [11, 14, 18, 19], options: DEFAULT_OPTS,
    });
    assert.equal(batch.ok, true);
    const byId = new Map(batch.data.items.map((it) => [it.fileId, it.summary]));
    assert.equal(byId.get(11).healthFlag, 'no_discharge');
    assert.equal(byId.get(11).voltageWindow, '2.5–4.7V');
    assert.equal(byId.get(11).clockSuspicious, true);
    assert.equal(byId.get(14).plannedRateLabel, '0.5C');
    assert.equal(byId.get(14).channel, '007');
    assert.equal(byId.get(18).channel, '007');
    assert.equal(byId.get(18).totalCycles, 11);
    assert.equal(byId.get(19).healthFlag, 'dead');
    assert.equal(byId.get(19).clockSuspicious, true);
  } finally {
    if (prevStorage === undefined) delete global.localStorage;
    else global.localStorage = prevStorage;
  }
});

test('Item 17: overviewChips supports new Item 17 filter chips and individual removal', () => {
  const base = {
    tab: 'cex',
    ...model.DEFAULT_OVERVIEW_FILTERS,
    options: DEFAULT_OPTS,
    hubSchemeNames: new Map([[2, 'Nb 掺杂']]),
    hubSampleNames: new Map([[10, 'Nb-1']]),
  };
  assert.deepEqual(model.overviewChips(base), { filters: [], rules: [] });

  const full = {
    ...base,
    hubSchemeFilter: 2,
    hubSampleFilter: 10,
    rateBucketMode: 'measured_ma_g',
    hideNoDischarge: false,
    hideDeadCells: true,
    collapseSnapshotDups: false,
  };
  const { filters } = model.overviewChips(full);
  assert.deepEqual(
    filters.map((f) => f.key).sort(),
    ['collapseSnapshotDups', 'hideDeadCells', 'hideNoDischarge', 'hubSampleFilter', 'hubSchemeFilter', 'rateBucketMode'],
  );
  assert.ok(filters.some((f) => f.label === '方案 · Nb 掺杂'));
  assert.ok(filters.some((f) => f.label === '样品 · Nb-1'));
  for (const chip of filters) {
    const next = { ...full, ...model.resetOverviewCondition(full, chip.key) };
    assert.deepEqual(model.overviewChips(next).filters, filters.filter((c) => c !== chip));
  }
});

test('Item 18: formatUnlinkedBannerText produces clear transparent ledger copy for all cases', () => {
  const copyMod = loadTs('features/echem/overview/copy.ts', {});
  const mixed = copyMod.formatUnlinkedBannerText({
    physicalPendingEcCount: 93,
    shaDupSkippedCount: 8,
    totalPendingEcCount: 85,
    noDischargePendingCount: 12,
    deadPendingCount: 28,
    snapshotDupPendingCount: 6,
    strictValidPendingEcCount: 39,
    validPendingEcCount: 39,
    pendingXrdCount: 0,
    ignoredEcCount: 0,
  });
  assert.equal(
    mixed,
    '当前还有 85 份数据待归入样品（93 份原文件已合并 8 份完全重复）：含 39 份有效主版，另有 12 份未放电、28 份疑似废电池、6 份旧版本',
  );

  const clean = copyMod.formatUnlinkedBannerText({
    physicalPendingEcCount: 12,
    shaDupSkippedCount: 0,
    totalPendingEcCount: 12,
    noDischargePendingCount: 0,
    deadPendingCount: 0,
    snapshotDupPendingCount: 0,
    strictValidPendingEcCount: 12,
    validPendingEcCount: 12,
    pendingXrdCount: 0,
    ignoredEcCount: 0,
  });
  assert.equal(clean, '当前还有 12 份数据尚未归入样品');

  const onlyIssues = copyMod.formatUnlinkedBannerText({
    physicalPendingEcCount: 5,
    shaDupSkippedCount: 0,
    totalPendingEcCount: 5,
    noDischargePendingCount: 2,
    deadPendingCount: 3,
    snapshotDupPendingCount: 0,
    strictValidPendingEcCount: 0,
    validPendingEcCount: 0,
    pendingXrdCount: 0,
    ignoredEcCount: 0,
  });
  assert.equal(onlyIssues, '当前还有 2 份未放电、3 份疑似废电池 未处理，可去收件箱一键忽略或归类');

  // Clock-suspicious UI copy must be completely removed
  assert.equal('badgeClockSuspicious' in copyMod.overviewItem17Copy, false);
  assert.equal('tipClockSuspicious' in copyMod.overviewItem17Copy, false);

  // clockSuspicious=true must not turn a healthy cell into a warning
  const healthyOldClock = makeCexRow(77, { summary: { startTime: '2012-03-14 08:22:10', clockSuspicious: true } });
  assert.equal(model.resolveCellHealth(healthyOldClock).flag, 'ok');
});

test('Item 19: overview compact ledger copy and sample stats label are plain Chinese without jargon', () => {
  const copyMod = loadTs('features/echem/overview/copy.ts', {});
  const c = copyMod.overviewItem17Copy;
  assert.equal(c.viewModeSampleStats, '按样品统计');
  assert.equal(c.unlinkedChip(85, 39), '待归类 85 · 有效 39');
  assert.equal(
    c.unlinkedLedgerFormula({
      physicalPendingEcCount: 93,
      shaDupSkippedCount: 8,
      totalPendingEcCount: 85,
      noDischargePendingCount: 12,
      deadPendingCount: 28,
      snapshotDupPendingCount: 6,
      strictValidPendingEcCount: 39,
      validPendingEcCount: 39,
      pendingXrdCount: 0,
      ignoredEcCount: 0,
    }),
    '93 → 85（合并 8 重复） = 39 有效 + 12 未放电 + 28 疑似废 + 6 旧版',
  );
  assert.equal(c.bulkSelectedSummary(5, 3), '已选 5 行（去重 3 份）');
  assert.equal(c.bulkSelectedSummary(3, 3), '已选 3 行');
});
