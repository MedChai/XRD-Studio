const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const ts = require('typescript');

function loadTs(relPath, mocks = {}) {
  const fullPath = relPath.includes('/') && !relPath.startsWith('features/') && !relPath.startsWith('services/') && !relPath.startsWith('i18n')
    ? path.join(__dirname, '../src/features', relPath)
    : path.join(__dirname, '../src', relPath);
  const source = readFileSync(fullPath, 'utf8');
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      esModuleInterop: true,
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

function makeMemoryStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(k, String(v)); },
    removeItem: (k) => { map.delete(k); },
    clear: () => { map.clear(); },
  };
}

function loadPerfModule() {
  const i18n = loadTs('i18n/zh.ts');
  const model = loadTs('features/echem/overview/model.ts');
  const scopeTree = loadTs('features/echem/overview/scopeTree.ts');
  const replicates = loadTs('features/echem/overview/replicates.ts', {
    './model': model,
  });
  const copy = loadTs('features/hub/copy.ts');
  const perf = loadTs('features/hub/performance/buildSamplePerformance.ts', {
    '../../../i18n': i18n,
    '../../echem/overview/model': model,
    '../../echem/overview/replicates': replicates,
    '../../echem/overview/scopeTree': scopeTree,
    '../copy': copy,
  });
  return { perf, model, replicates, i18n };
}

function makeLink(fileId, overrides = {}) {
  const digest = overrides.digest ?? `d-${fileId}`;
  return {
    digest,
    sampleId: overrides.sampleId ?? 1,
    role: overrides.role ?? 'auto',
    isPrimary: overrides.isPrimary ?? false,
    note: overrides.note ?? '',
    lastFileName: overrides.lastFileName ?? `cell-${fileId}.cex`,
    lastRelPath: overrides.lastRelPath ?? `循环/cell-${fileId}.cex`,
    lastRootKey: 'root',
    kind: overrides.kind ?? 'cex',
    summary: overrides.summary ?? {},
    addedAt: overrides.addedAt ?? `2026-12-0${(fileId % 9) + 1}T00:00:00Z`,
    online: overrides.online ?? true,
    currentFileId: overrides.online === false ? null : fileId,
    currentDigest: overrides.online === false ? null : (overrides.currentDigest ?? digest),
    currentPath: overrides.online === false ? null : `C:\\root\\${overrides.currentRelPath ?? overrides.lastRelPath ?? `循环/cell-${fileId}.cex`}`,
    currentRelPath: overrides.online === false ? null : (overrides.currentRelPath ?? overrides.lastRelPath ?? `循环/cell-${fileId}.cex`),
  };
}

function makeCexRow(fileId, overrides = {}) {
  const s = overrides.summary ?? {};
  const digest = overrides.digest ?? `d-${fileId}`;
  const rel = overrides.relativePath ?? `循环/cell-${fileId}.cex`;
  return {
    fileId,
    path: `C:\\root\\${rel}`,
    relativePath: rel,
    folderPath: rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : '',
    fileName: overrides.fileName ?? rel.split('/').pop(),
    kind: 'cex',
    digest,
    size: 1000,
    mtimeNs: 1000 + fileId,
    state: overrides.state ?? 'ok',
    stale: overrides.stale ?? false,
    changeKind: overrides.changeKind ?? 'seen',
    prevCycleCount: overrides.prevCycleCount,
    prevLastDischargeSpecific: overrides.prevLastDischargeSpecific,
    hasNoDischarge: overrides.hasNoDischarge ?? false,
    summary: {
      programType: s.programType ?? 'cycling',
      programLabel: s.programLabel ?? '常规循环',
      totalCycles: s.totalCycles ?? 100,
      baseCycle: s.baseCycle !== undefined ? s.baseCycle : 4,
      endCycle: s.endCycle !== undefined ? s.endCycle : 100,
      massMg: s.massMg !== undefined ? s.massMg : 2,
      plannedRateC: s.plannedRateC !== undefined ? s.plannedRateC : 0.2,
      plannedRateLabel: s.plannedRateLabel !== undefined ? s.plannedRateLabel : '0.2C',
      voltageWindow: s.voltageWindow !== undefined ? s.voltageWindow : '2.7–4.3V',
      measuredVoltageWindow: s.measuredVoltageWindow ?? '',
      firstSqDischarge: s.firstSqDischarge !== undefined ? s.firstSqDischarge : 198,
      endSqDischarge: s.endSqDischarge !== undefined ? s.endSqDischarge : 180,
      ice: s.ice !== undefined ? s.ice : 89.6,
      retention: s.retention !== undefined ? s.retention : 91.2,
      lastCycleMayBeRunning: s.lastCycleMayBeRunning ?? false,
      startTime: s.startTime ?? `2026-12-01 09:${String(fileId % 60).padStart(2, '0')}:00`,
      channel: s.channel ?? String(fileId).padStart(3, '0'),
      rateStages: s.rateStages ?? [],
      activationCount: s.activationCount ?? 0,
      activationLastDischargeSq: s.activationLastDischargeSq ?? null,
      activationAvgCe: s.activationAvgCe ?? null,
      gittFirstPulseCycle: s.gittFirstPulseCycle ?? null,
      gittFirstPulseStep: s.gittFirstPulseStep ?? null,
      gittQuality: s.gittQuality ?? null,
    },
  };
}

function makeMeta(resolvedByFileId = {}, annotationsByDigest = {}, groupPrefs = {}) {
  return {
    rootId: 1,
    rootKey: 'root',
    annotationsByDigest,
    resolvedByFileId,
    groups: [],
    groupPrefs,
  };
}

function makeHubContext(links) {
  const resolvedEcByFileId = {};
  for (const l of links) {
    if (l.currentFileId != null) {
      resolvedEcByFileId[l.currentFileId] = {
        fileId: l.currentFileId,
        digest: l.currentDigest || l.digest,
        relativePath: l.currentRelPath || l.lastRelPath,
        kind: l.kind,
        matchedDigest: l.digest,
        matchSource: 'digest',
        sampleId: l.sampleId,
        sampleName: 'S1',
        schemeId: 1,
        schemeName: 'Scheme 1',
      };
    }
  }
  return {
    schemes: [{ id: 1, name: 'Scheme 1', note: '', color: '#007aff', sortOrder: 0, createdAt: '', updatedAt: '' }],
    samples: [{ id: 1, schemeId: 1, name: 'S1', formula: 'NCM', processNote: '', color: null, sortOrder: 0, createdAt: '', updatedAt: '' }],
    refs: [],
    resolvedEcByFileId,
  };
}

test('buildSamplePerformance: different end cycles and base cycles are never averaged', () => {
  const { perf } = loadPerfModule();
  const links = [makeLink(1), makeLink(2)];
  const rows = [
    makeCexRow(1, { summary: { baseCycle: 4, endCycle: 40, retention: 96.5 } }),
    makeCexRow(2, { summary: { baseCycle: 4, endCycle: 120, retention: 85.2 } }),
  ];
  const res = perf.buildSamplePerformance({
    links,
    rows,
    meta: makeMeta(),
    scope: { scopeKey: '' },
    hub: makeHubContext(links),
  });
  assert.equal(res.conditions.length, 1);
  assert.equal(res.conditions[0].retentionStats, null);
  assert.match(res.conditions[0].retention, /40–120 圈/);
  assert.match(res.conditions[0].retention, /分开看/);

  // Same end cycle (100) but different base cycle (1 vs 4)
  const rowsBaseDiff = [
    makeCexRow(1, { summary: { baseCycle: 1, endCycle: 100, retention: 90.0 } }),
    makeCexRow(2, { summary: { baseCycle: 4, endCycle: 100, retention: 92.0 } }),
  ];
  const resBaseDiff = perf.buildSamplePerformance({
    links,
    rows: rowsBaseDiff,
    meta: makeMeta(),
    scope: { scopeKey: '' },
    hub: makeHubContext(links),
  });
  assert.equal(resBaseDiff.conditions[0].retentionStats, null);
  assert.match(resBaseDiff.conditions[0].retention, /起始圈不同/);

  // Aligned base & end cycles (4 -> 100) DO average retention
  const rowsAligned = [
    makeCexRow(1, { summary: { baseCycle: 4, endCycle: 100, retention: 90.0 } }),
    makeCexRow(2, { summary: { baseCycle: 4, endCycle: 100, retention: 92.0 } }),
  ];
  const resAligned = perf.buildSamplePerformance({
    links,
    rows: rowsAligned,
    meta: makeMeta(),
    scope: { scopeKey: '' },
    hub: makeHubContext(links),
  });
  assert.ok(resAligned.conditions[0].retentionStats);
  assert.equal(resAligned.conditions[0].retentionStats.n, 2);
  assert.match(resAligned.conditions[0].retention, /91\.0 ± 1\.4%/);
});

test('buildSamplePerformance: independent n per metric and single cell omits ±0', () => {
  const { perf } = loadPerfModule();
  const links3 = [makeLink(1), makeLink(2), makeLink(3)];
  const rows3 = [
    makeCexRow(1, { summary: { firstSqDischarge: 196, ice: 89.0, retention: 90.0 } }),
    makeCexRow(2, { summary: { firstSqDischarge: 200, ice: 90.0, retention: 92.0 } }),
    makeCexRow(3, { summary: { firstSqDischarge: 198, ice: 89.5, retention: null } }),
  ];
  const res3 = perf.buildSamplePerformance({
    links: links3,
    rows: rows3,
    meta: makeMeta(),
    scope: { scopeKey: '' },
    hub: makeHubContext(links3),
  });
  const card = res3.cards.find((c) => c.role === 'cycling');
  assert.match(card.lines[0], /首放.*\(3 颗\)/);
  assert.match(card.lines[1], /保持.*\(2 颗\)/);

  // Single cell must NOT show ±0
  const links1 = [makeLink(1)];
  const rows1 = [makeCexRow(1, { summary: { firstSqDischarge: 198.4, ice: 89.6, retention: 91.2 } })];
  const res1 = perf.buildSamplePerformance({
    links: links1,
    rows: rows1,
    meta: makeMeta(),
    scope: { scopeKey: '' },
    hub: makeHubContext(links1),
  });
  const singleCard = res1.cards.find((c) => c.role === 'cycling');
  assert.equal(singleCard.lines.join(' ').includes('±'), false);
  assert.match(singleCard.lines[0], /\(1 颗\)/);
});

test('buildSamplePerformance: rate normalization, voltage window isolation, revisit labels, and missing mass', () => {
  const { perf } = loadPerfModule();
  const links = [makeLink(1), makeLink(2), makeLink(3), makeLink(4)];
  const rows = [
    makeCexRow(1, { summary: { plannedRateC: 1, plannedRateLabel: '1.0C', voltageWindow: '2.7-4.3V' } }),
    makeCexRow(2, { summary: { plannedRateC: null, plannedRateLabel: '1C', voltageWindow: '2.7–4.3V' } }),
    makeCexRow(3, { summary: { plannedRateC: 1, plannedRateLabel: '1C', voltageWindow: '2.8–4.3V' } }),
    makeCexRow(4, {
      summary: {
        programType: 'rate_test',
        massMg: 2,
        rateStages: [
          { stageIndex: 1, cRate: 0.2, specificCurrentMaG: 40, currentMa: 0.08, meanDischargeSq: 195 },
          { stageIndex: 2, cRate: 1.0, specificCurrentMaG: 200, currentMa: 0.4, meanDischargeSq: 176 },
          { stageIndex: 3, cRate: 2.0, specificCurrentMaG: 400, currentMa: 0.8, meanDischargeSq: 158 },
          { stageIndex: 4, cRate: 0.2, specificCurrentMaG: 40, currentMa: 0.08, meanDischargeSq: 193 },
        ],
      },
    }),
  ];
  const res = perf.buildSamplePerformance({
    links,
    rows,
    meta: makeMeta(),
    scope: { scopeKey: '' },
    hub: makeHubContext(links),
  });
  // Rows 1 & 2 merge (1C + 2.7–4.3V), Row 3 stays isolated (2.8–4.3V)
  assert.equal(res.conditions.length, 2);
  const counts = res.conditions.map((c) => c.group.n).sort((a, b) => b - a);
  assert.deepEqual(counts, [2, 1]);

  // Rate test shows top two rates cleanly
  const rateCard = res.cards.find((c) => c.role === 'rate_test');
  assert.match(rateCard.lines[0], /4 档/);
  assert.match(rateCard.lines[1], /2C 158 mAh\/g/);
  assert.match(rateCard.lines[1], /1C 176 mAh\/g/);

  // Revisit with only 0.2C -> 1C -> 0.2C labels second visit as 回到 0.2C without merging
  const revisitLines = perf.recordLines(makeCexRow(5, {
    summary: {
      programType: 'rate_test',
      massMg: 2,
      rateStages: [
        { stageIndex: 1, cRate: 0.2, currentMa: 0.08, meanDischargeSq: 195 },
        { stageIndex: 2, cRate: 0.2, currentMa: 0.08, meanDischargeSq: 190 },
      ],
    },
  }));
  assert.match(revisitLines[1], /0\.2C 195 mAh\/g/);
  assert.match(revisitLines[1], /回到 0\.2C 190 mAh\/g/);

  // Missing mass omits mAh/g
  const noMassLines = perf.recordLines(makeCexRow(6, {
    summary: { massMg: null, firstSqDischarge: 198 },
  }));
  assert.equal(noMassLines.join(' ').includes('mAh/g'), false);
  assert.match(noMassLines.join(' '), /缺少质量/);
});

test('buildSamplePerformance: partitions strictly once (excluded -> offline -> normal), archive never hides files outside folder scope', () => {
  const { perf } = loadPerfModule();
  const excludedLink = makeLink(1, { online: false, lastRelPath: '范围外/a.cex' }); // excluded beats offline
  const offlineLink = makeLink(2, { online: false, lastRelPath: '循环/b.cex' });
  const outsideLink = makeLink(3, { currentRelPath: '阻抗/c.cex', lastRelPath: '阻抗/c.cex' });
  const normalLink = makeLink(4, { currentRelPath: '循环/d.cex', lastRelPath: '循环/d.cex' });
  const meta = makeMeta({}, {
    'd-1': { digest: 'd-1', excluded: true, starred: false, excludeReason: '短路', note: '' },
  });
  const parts = perf.partitionLinks(
    [excludedLink, offlineLink, outsideLink, normalLink],
    meta,
    { scopeKey: '循环' },
    { 4: { relativePath: '循环/d.cex', kind: 'cex' } },
  );
  assert.equal(parts.excluded.length, 1);
  assert.equal(parts.offline.length, 1);
  assert.equal(parts.normal.length, 2);
  assert.equal('outside' in parts, false);
  assert.equal(parts.excluded[0].digest, 'd-1');
  assert.equal(parts.offline[0].digest, 'd-2');
  assert.ok(parts.normal.some((l) => l.digest === 'd-3'));
  assert.ok(parts.normal.some((l) => l.digest === 'd-4'));
});

test('buildSamplePerformance: CV, EIS, GITT, activation, mismatch and overwrite progress summaries stay truthful', () => {
  const { perf } = loadPerfModule();
  const cvRow = {
    fileId: 10, kind: 'CV', fileName: 'cv.txt', relativePath: '伏安/cv.txt', folderPath: '伏安',
    digest: 'd-cv', state: 'ok', stale: false,
    summary: { scanRateVs: 0.0001, measuredSegments: 6, minCurrentMa: -0.8, maxCurrentMa: 1.2 },
  };
  const cvLines = perf.recordLines(cvRow);
  assert.match(cvLines[0], /0\.1 mV\/s/);
  assert.match(cvLines[0], /6 段/);
  assert.match(cvLines[1], /电流 -0\.8–1\.2 mA/);
  assert.equal(cvLines.join(' ').includes('氧化'), false);

  const eisRow = {
    fileId: 11, kind: 'EIS', fileName: 'eis.txt', relativePath: '阻抗/eis.txt', folderPath: '阻抗',
    digest: 'd-eis', state: 'ok', stale: false,
    summary: { freqMinHz: 0.1, freqMaxHz: 100000, highFreqZRealOhm: 3.2, lowFreqZMagOhm: 86, fitSource: 'saved', fitAmbiguous: false, fitRsOhm: 3.1 },
  };
  const eisLines = perf.recordLines(eisRow);
  assert.match(eisLines[0], /已保存拟合 Rs 3\.1 Ω/);
  assert.match(eisLines[1], /高频 Z′ 3\.2 Ω/);
  assert.match(eisLines[1], /低频阻抗 86 Ω/);

  const eisAmbig = perf.recordLines({ ...eisRow, summary: { ...eisRow.summary, fitAmbiguous: true } });
  assert.equal(eisAmbig[0].includes('Rs'), false);

  const gittLines = perf.recordLines(makeCexRow(12, {
    summary: { programType: 'gitt', gittFirstPulseCycle: 4, gittFirstPulseStep: 12, gittQuality: 'abnormal' },
  }));
  assert.match(gittLines[0], /第 4 圈 · 第 12 步/);
  assert.match(gittLines[1], /脉冲需复核/);
  assert.equal(gittLines.join(' ').includes('扩散系数'), false);

  const updatedLink = makeLink(13, { role: 'cycling' });
  const mismatchLink = makeLink(14, { role: 'cycling' });
  const res = perf.buildSamplePerformance({
    links: [updatedLink, mismatchLink],
    rows: [
      makeCexRow(13, { changeKind: 'updated', prevCycleCount: 10, summary: { totalCycles: 100 } }),
      makeCexRow(14, { summary: { programType: 'rate_test' } }),
    ],
    meta: makeMeta(),
    scope: { scopeKey: '' },
    hub: makeHubContext([updatedLink, mismatchLink]),
  });
  assert.ok(res.inline.get(13).includes('已更新'));
  assert.ok(res.inline.get(13).includes('10 → 100 圈'));
  assert.equal(res.cards.find((c) => c.role === 'cycling').updated, true);
  assert.ok(res.mismatchByFileId.has(14));
  assert.ok(res.inline.get(14).includes('测试类型待核对'));
});

test('replicates: manual rep inherits cleanly through unique historyDigests and refuses ambiguity', () => {
  const { replicates, model } = loadPerfModule();
  const rows = [
    makeCexRow(1, { digest: 'd1-v2', summary: { firstSqDischarge: 190 } }),
    makeCexRow(2, { digest: 'd2-v1', summary: { firstSqDischarge: 198 } }),
  ];
  const hub = {
    schemes: [{ id: 1, name: 'S', note: '', color: null, sortOrder: 0, createdAt: '', updatedAt: '' }],
    samples: [{ id: 1, schemeId: 1, name: 'S1', formula: '', processNote: '', color: null, sortOrder: 0, createdAt: '', updatedAt: '' }],
    refs: [],
    resolvedEcByFileId: {
      1: { fileId: 1, digest: 'd1-v2', sampleId: 1, sampleName: 'S1', schemeId: 1, schemeName: 'S' },
      2: { fileId: 2, digest: 'd2-v1', sampleId: 1, sampleName: 'S1', schemeId: 1, schemeName: 'S' },
    },
  };
  const metaUnique = makeMeta(
    {
      1: { fileId: 1, digest: 'd1-v2', matchedDigest: 'd1-v2', matchSource: 'digest', historyDigests: ['d1-v1'] },
      2: { fileId: 2, digest: 'd2-v1', matchedDigest: 'd2-v1', matchSource: 'digest', historyDigests: [] },
    },
    {},
    { 'hub:1': { groupKey: 'hub:1', repDigest: 'd1-v1', note: '' } },
  );
  const resUnique = replicates.computeReplicateStats(rows, metaUnique, { options: model.DEFAULT_OVERVIEW_OPTIONS, hubContext: hub, programTypeFilter: 'cycling' });
  assert.equal(resUnique.buckets[0].rep.row.fileId, 1);
  assert.equal(resUnique.buckets[0].repSource, 'manual_group');

  // Ambiguous: two cells both claim old digest d1-v1 -> must NOT guess
  const metaAmbig = makeMeta(
    {
      1: { fileId: 1, digest: 'd1-v2', matchedDigest: 'd1-v2', matchSource: 'digest', historyDigests: ['d1-v1'] },
      2: { fileId: 2, digest: 'd2-v1', matchedDigest: 'd2-v1', matchSource: 'digest', historyDigests: ['d1-v1'] },
    },
    {},
    { 'hub:1': { groupKey: 'hub:1', repDigest: 'd1-v1', note: '' } },
  );
  const resAmbig = replicates.computeReplicateStats(rows, metaAmbig, { options: model.DEFAULT_OVERVIEW_OPTIONS, hubContext: hub, programTypeFilter: 'cycling' });
  assert.notEqual(resAmbig.buckets[0].repSource, 'manual_group');

  // Unique descendant was excluded -> emits accurate fallback warning
  const metaExcludedDesc = makeMeta(
    {
      1: { fileId: 1, digest: 'd1-v2', matchedDigest: 'd1-v2', matchSource: 'digest', historyDigests: ['d1-v1'] },
      2: { fileId: 2, digest: 'd2-v1', matchedDigest: 'd2-v1', matchSource: 'digest', historyDigests: [] },
    },
    { 'd1-v2': { digest: 'd1-v2', excluded: true, starred: false, excludeReason: '短路', note: '' } },
    { 'hub:1': { groupKey: 'hub:1', repDigest: 'd1-v1', note: '' } },
  );
  const resExcl = replicates.computeReplicateStats(rows, metaExcludedDesc, { options: model.DEFAULT_OVERVIEW_OPTIONS, hubContext: hub, programTypeFilter: 'cycling' });
  assert.match(resExcl.buckets[0].repFallbackWarning, /已剔除/);
});

test('mockEcFolder & mockHub match frozen Item 26 IPC contracts', () => {
  const storage = makeMemoryStorage();
  storage.setItem('xrd-mock-ec-watch', JSON.stringify([{
    root: {
      id: 1, path: 'C:\\demo-root', version: 2, seenRevision: 1,
      issueCount: 0, issues: [], scannedAt: '2026-12-23T00:00:00Z', removed: 0,
      changes: { new: 2, updated: 2 },
    },
    seen: [],
  }]));
  globalThis.localStorage = storage;
  const mockEc = loadTs('services/mockEcFolder.ts');
  const mockHub = loadTs('services/mockHub.ts');

  const rootId = 1;
  const version = 2;

  const summary0 = mockEc.mockEcFolder('ec.watch_unread_summary', { rootId });
  assert.equal(summary0.ok, true);
  assert.ok(summary0.data.newCount >= 2);
  assert.ok(summary0.data.updatedCount >= 2);
  assert.equal(summary0.data.total, summary0.data.newCount + summary0.data.updatedCount);
  assert.equal(summary0.data.activeCount, summary0.data.total - summary0.data.excludedOrIgnoredCount);

  const listUpdated = mockEc.mockEcFolder('ec.overview_list', { rootId, changeFilter: 'updated' });
  assert.equal(listUpdated.ok, true);
  assert.equal(listUpdated.data.seenRevision, summary0.data.seenRevision);
  assert.equal(listUpdated.data.unreadCounts.total, summary0.data.total);
  assert.ok(listUpdated.data.items.every((it) => it.changeKind === 'updated'));

  const batch0 = mockEc.mockEcFolder('ec.overview_batch', { rootId, version, ids: [1] });
  assert.equal(batch0.ok, true);
  assert.equal(batch0.data.items[0].prevCycleCount, 10);
  assert.equal(batch0.data.items[0].prevLastDischargeSpecific, 187);

  // Batch mark seen marks ONLY file 1 and increments seenRevision
  const seenRes = mockEc.mockEcFolder('ec.watch_seen', {
    rootId,
    version,
    items: [{ fileId: 1, digest: 'demo-cex-a01' }],
  });
  assert.equal(seenRes.ok, true);
  assert.equal(seenRes.data.updated, 1);
  assert.equal(seenRes.data.rootId, rootId);
  assert.ok(seenRes.data.seenRevision > summary0.data.seenRevision);

  // Re-marking same item yields updated === 0 and must NOT bump seenRevision
  const seenAgain = mockEc.mockEcFolder('ec.watch_seen', {
    rootId,
    version,
    items: [{ fileId: 1, digest: 'demo-cex-a01' }],
  });
  assert.equal(seenAgain.ok, true);
  assert.equal(seenAgain.data.updated, 0);
  assert.equal(seenAgain.data.seenRevision, seenRes.data.seenRevision);

  // AM10-10 browser demo record (fileId 101) resolves cleanly in overview_batch & hub.load
  const am10Batch = mockEc.mockEcFolder('ec.overview_batch', { rootId, version, ids: [101] });
  assert.equal(am10Batch.ok, true);
  assert.equal(am10Batch.data.items[0].status, 'ok');
  assert.equal(am10Batch.data.items[0].digest, 'hub-demo-am10-05c-1');

  const summary1 = mockEc.mockEcFolder('ec.watch_unread_summary', { rootId });
  assert.equal(summary1.data.updatedCount, summary0.data.updatedCount - 1);
  assert.equal(summary1.data.newCount, summary0.data.newCount);

  const batchAfter = mockEc.mockEcFolder('ec.overview_batch', { rootId, version, ids: [1] });
  assert.equal(batchAfter.data.items[0].changeKind, 'seen');
  assert.equal(batchAfter.data.items[0].prevCycleCount, undefined);

  // hub.load includes relativePath & kind in resolvedEcByFileId
  const hubLoaded = mockHub.mockHub('hub.load', { rootId });
  assert.equal(hubLoaded.ok, true);
  const firstResolved = Object.values(hubLoaded.data.resolvedEcByFileId)[0];
  if (firstResolved) {
    assert.ok(typeof firstResolved.relativePath === 'string');
    assert.ok(typeof firstResolved.kind === 'string');
  }
});

test('overviewStore.ensureSampleRowsLoaded reuses hot rows, batches 4-then-12, and guards late seenRevision', async () => {
  const model = loadTs('features/echem/overview/model.ts');
  const batchSizes = [];
  let listCalls = 0;
  const { useOverviewStore } = loadTs('features/echem/overview/store.ts', {
    './model': model,
    '../../../services/engine': {
      ecOverviewPrewarm: async () => null,
      ecOverviewList: async () => {
        listCalls += 1;
        return { ok: true, data: { rootId: 1, version: 1, scopeKey: '', seenRevision: 2, total: 0, items: [], next: null } };
      },
      ecOverviewBatch: async ({ ids, version }) => {
        batchSizes.push(ids.length);
        return {
          ok: true,
          data: {
            rootId: 1,
            version,
            seenRevision: 2,
            stale: false,
            items: ids.map((id) => ({
              fileId: id,
              kind: 'cex',
              digest: `d-${id}`,
              relativePath: `循环/f${id}.cex`,
              fileName: `f${id}.cex`,
              status: 'ok',
              stale: false,
              summary: { programType: 'cycling', totalCycles: 100 },
            })),
          },
        };
      },
    },
  });

  // Seed one hot row matching rootId=1, version=1, seenRevision=2
  useOverviewStore.setState({
    target: { rootId: 1, scopeKey: '', scopeName: 'root', version: 1 },
    snapshotVersion: 1,
    rows: [{
      fileId: 1, path: '', relativePath: '循环/f1.cex', folderPath: '循环', fileName: 'f1.cex',
      kind: 'cex', digest: 'd-1', size: 1, mtimeNs: 1, state: 'ok', stale: false, seenRevision: 2,
      summary: { programType: 'cycling', totalCycles: 100 },
    }],
  });

  const ids = Array.from({ length: 18 }, (_, i) => i + 1); // 1 hot + 17 missing -> batches [4, 12, 1]
  const loaded = await useOverviewStore.getState().ensureSampleRowsLoaded(1, 1, ids, undefined, 2);
  assert.equal(listCalls, 0);
  assert.deepEqual(batchSizes, [4, 12, 1]);
  assert.equal(loaded.length, 18);

  // Older seenRevision batch must be rejected after revision moves forward
  await useOverviewStore.getState().refreshSeenRows(1, 1, 5);
  const staleRes = await useOverviewStore.getState().ensureSampleRowsLoaded(1, 1, [99], undefined, 2);
  assert.deepEqual(staleRes, []);
});

test('Item 26 hygiene: zero Object.hasOwn, console.log, or forbidden clock text in modified/added files', () => {
  const files = [
    'features/echem/folderWatch.ts',
    'features/echem/overview/model.ts',
    'features/echem/overview/replicates.ts',
    'features/echem/overview/store.ts',
    'features/hub/store.ts',
    'features/hub/SampleDetailPane.tsx',
    'features/hub/SchemeSidebar.tsx',
    'features/hub/performance/buildSamplePerformance.ts',
    'features/hub/performance/ArchivePerformanceStrip.tsx',
    'features/hub/performance/openHubOverview.ts',
    'i18n/zh.ts',
    'services/engine.ts',
    'services/mockEcFolder.ts',
    'services/mockHub.ts',
    'types/hub.ts',
  ];
  for (const rel of files) {
    const src = readFileSync(path.join(__dirname, '../src', rel), 'utf8');
    assert.equal(src.includes('Object.hasOwn'), false, `${rel} must not use Object.hasOwn`);
    assert.equal(/\bconsole\.log\s*\(/.test(src), false, `${rel} must not call console.log`);
    assert.equal(src.includes('时钟异常'), false, `${rel} must not contain Clock Anomaly UI text`);
  }
});
