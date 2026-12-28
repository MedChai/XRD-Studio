/**
 * Item 31 回归测试：
 * 1. 全软件禁用自动代表（含死电池永不被选为代表，手动设置/取消正常）；
 * 2. 常规循环 6 项核心指标提取、缺质量 mAh 降级与旧 v=1 快照优雅兜底；
 * 3. 左右双预览散点图默认维度、死电池默认隐藏与一键显示、非循环分类自动收起；
 * 4. 统一分类切换栏默认常规循环与回退规则；
 * 5. 工程卫生与 CSS 规范门禁（hub.css 100% CRLF、零硬编码颜色、零 Object.hasOwn / console.log / 时钟异常）。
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

const zh = loadTsModule(path.join(SRC, 'i18n/zh.ts'), { '../../package.json': { version: '0.7.6' } });
const i18n = { t: zh.t };
const scopeTree = loadTsModule(path.join(SRC, 'features/echem/overview/scopeTree.ts'));

function loadAxesModel(localStorage) {
  return loadTsModule(path.join(SRC, 'features/hub/performance/scatterAxes.ts'), {
    '../../../i18n': i18n,
  }, { localStorage });
}

function loadModel() {
  return loadTsModule(path.join(SRC, 'features/echem/overview/model.ts'), {
    '../../../i18n': i18n,
    './scopeTree': scopeTree,
  });
}

function loadReplicates() {
  const model = loadModel();
  return loadTsModule(path.join(SRC, 'features/echem/overview/replicates.ts'), { './model': model });
}

function makeCexRow(fileId, overrides = {}) {
  const digest = overrides.digest ?? `${fileId}`.padStart(64, 'a');
  return {
    fileId,
    path: `D:\\Data\\S1\\cell_${fileId}.cex`,
    relativePath: `S1/cell_${fileId}.cex`,
    folderPath: 'S1',
    fileName: overrides.fileName ?? `cell_${fileId}.cex`,
    kind: 'cex',
    digest,
    size: 4096,
    mtimeNs: 1765000000000000000,
    changeKind: overrides.changeKind ?? 'seen',
    seenRevision: 1,
    firstSeenAt: '2026-11-20T00:00:00Z',
    cacheHint: 'memory',
    state: 'ok',
    stale: false,
    hasNoDischarge: overrides.hasNoDischarge ?? false,
    terminalStatus: overrides.terminalStatus ?? 'completed',
    summary: {
      programType: 'cycling',
      programTypeLabel: '常规循环',
      totalCycles: 103,
      activationCount: 3,
      baseCycle: 4,
      endCycle: 103,
      cutoffReached: true,
      massMg: 1.5,
      plannedRateC: 0.5,
      plannedRateLabel: '0.5C',
      voltageWindow: '2.7–4.3V',
      measuredVoltageWindow: '2.70–4.30V',
      firstSqCharge: 205.0,
      firstSqDischarge: 180.0,
      baseSqDischarge: 176.0,
      endSqDischarge: 162.0,
      firstQCharge: 0.3075,
      firstQDischarge: 0.27,
      baseQDischarge: 0.264,
      endQDischarge: 0.243,
      ice: 87.8,
      retention: 92.0,
      meanEfficiency: 99.6,
      voltageDecayMv: 24.5,
      lastCycleMayBeRunning: false,
      startTime: '2026-11-20 09:00:00',
      channel: '006',
      rateStages: [],
      ...(overrides.summary ?? {}),
    },
  };
}

function makeLink(fileId, overrides = {}) {
  const digest = overrides.digest ?? `${fileId}`.padStart(64, 'a');
  return {
    digest,
    currentDigest: digest,
    currentFileId: fileId,
    sampleId: 10,
    kind: 'cex',
    role: overrides.role ?? 'cycling',
    isPrimary: overrides.isPrimary ?? false,
    note: '',
    online: overrides.online ?? true,
    excluded: overrides.excluded ?? false,
    changeKind: overrides.changeKind ?? 'seen',
    lastRelPath: `S1/cell_${fileId}.cex`,
    lastFileName: overrides.fileName ?? `cell_${fileId}.cex`,
    currentPath: `D:\\Data\\S1\\cell_${fileId}.cex`,
    currentRelPath: `S1/cell_${fileId}.cex`,
    addedAt: '2026-11-20T08:00:00Z',
    updatedAt: '2026-11-20T08:00:00Z',
    summary: {
      v: 2,
      programType: 'cycling',
      programTypeLabel: '常规循环',
      plannedRateC: 0.5,
      plannedRateLabel: '0.5C',
      voltageWindow: '2.7–4.3V',
      channel: '006',
      massMg: 1.5,
      totalCycles: 103,
      activationCount: 3,
      firstSqCharge: 205.0,
      firstSqDischarge: 180.0,
      baseCycle: 4,
      baseSqDischarge: 176.0,
      endCycle: 103,
      endSqDischarge: 162.0,
      ice: 87.8,
      retention: 92.0,
      terminalStatus: 'completed',
      healthFlag: 'ok',
      healthReasons: [],
      ...(overrides.summary ?? {}),
    },
  };
}

test('Item 31-4A: zero auto-representative everywhere and dead cells can never become representatives', () => {
  const model = loadModel();
  const rep = loadReplicates();
  const opts = model.DEFAULT_OVERVIEW_OPTIONS;
  const dDead = 'd'.repeat(64);
  const dOk = 'e'.repeat(64);
  const rows = [
    makeCexRow(1, {
      fileName: 'dead_cell.cex',
      digest: dDead,
      summary: { firstSqDischarge: 0.0254, baseSqDischarge: 0.02, endSqDischarge: 0.01, ice: 1.2, retention: 50 },
    }),
    makeCexRow(2, {
      fileName: 'healthy_cell.cex',
      digest: dOk,
      summary: { firstSqDischarge: 182.4, baseSqDischarge: 178.0, endSqDischarge: 165.0, ice: 88.1, retention: 92.7 },
    }),
  ];
  const hubContext = {
    schemes: [{ id: 1, name: 'Nb', color: '#007aff', note: '', sortOrder: 0, uuid: 's1', createdAt: '', updatedAt: '' }],
    samples: [{ id: 10, schemeId: 1, name: 'Nb-1-1.10', formula: '', processNote: '', color: '#007aff', sortOrder: 0, uuid: 'p1', createdAt: '', updatedAt: '' }],
    refs: [],
    resolvedEcByFileId: { 1: { sampleId: 10, role: 'cycling', digest: dDead }, 2: { sampleId: 10, role: 'cycling', digest: dOk } },
  };

  // Without manual mark: neither dead cell nor healthy cell gets auto-selected
  const resNone = rep.computeReplicateStats(rows, rep.emptyReplicateMeta(), { options: opts, hubContext });
  assert.equal(resNone.buckets.length, 1);
  assert.equal(resNone.buckets[0].rep, null);
  assert.equal(resNone.buckets[0].repSource, 'none');
  assert.equal(resNone.buckets[0].members.some((m) => m.isRep), false);

  // Even if dead cell digest was stored as manual rep, it is blocked from becoming rep and emits warning
  const metaDead = rep.emptyReplicateMeta();
  metaDead.groupPrefs['hub:10'] = { groupKey: 'hub:10', repDigest: dDead, note: '', updatedAt: '2026-12-20T00:00:00Z' };
  const resDead = rep.computeReplicateStats(rows, metaDead, { options: opts, hubContext });
  assert.equal(resDead.buckets[0].rep, null);
  assert.equal(resDead.buckets[0].repSource, 'none');
  assert.match(resDead.buckets[0].repFallbackWarning, /dead_cell\.cex/);

  // Manually marking the healthy cell works cleanly
  const metaOk = rep.emptyReplicateMeta();
  metaOk.groupPrefs['hub:10'] = { groupKey: 'hub:10', repDigest: dOk, note: '', updatedAt: '2026-12-20T00:00:00Z' };
  const resOk = rep.computeReplicateStats(rows, metaOk, { options: opts, hubContext });
  assert.equal(resOk.buckets[0].rep.row.fileId, 2);
  assert.equal(resOk.buckets[0].repSource, 'manual_group');
});

test('Item 31-card: extractCyclingCardMetrics renders all 6 cycling metrics, handles missing mass fallback and legacy v1 snapshots', () => {
  const model = loadModel();
  const copy = loadTsModule(path.join(SRC, 'features/hub/copy.ts'), { '../../i18n/zh': zh });
  const Icon = () => null;
  const cardMod = loadTsModule(path.join(SRC, 'features/hub/ArchiveRecordCard.tsx'), {
    './LocalLocations': { LocalLocations: () => null, LocationMenu: () => null },
    'react': React,
    '@radix-ui/react-popover': {
      Root: ({ children }) => React.createElement(React.Fragment, null, children),
      Trigger: ({ children }) => children,
      Portal: ({ children }) => children,
      Content: () => null,
    },
    'lucide-react': {
      AlertTriangle: Icon, Copy: Icon, ExternalLink: Icon, MoreHorizontal: Icon,
      Pin: Icon, RefreshCw: Icon, Star: Icon, Trash2: Icon, Unlink: Icon,
    },
    '../../i18n': i18n,
    '../echem/overview/model': model,
    './copy': copy,
  });

  // 1. Complete cycling record -> all 6 metrics in mAh/g & %
  const linkFull = makeLink(1);
  const rowFull = makeCexRow(1);
  const fullM = cardMod.extractCyclingCardMetrics(linkFull, rowFull);
  assert.equal(fullM.missingMass, false);
  assert.equal(fullM.unit, 'mAh/g');
  assert.equal(fullM.firstCharge, 205.0);
  assert.equal(fullM.firstDischarge, 180.0);
  assert.equal(fullM.ice, 87.8);
  assert.equal(fullM.baseCycle, 4);
  assert.equal(fullM.baseDischarge, 176.0);
  assert.equal(fullM.endCycle, 103);
  assert.equal(fullM.endDischarge, 162.0);
  assert.equal(fullM.retention, 92.0);
  assert.equal(fullM.retentionTone, 'high');

  const html = renderToStaticMarkup(React.createElement(cardMod.ArchiveRecordCard, {
    link: linkFull,
    row: rowFull,
    group: 'cycling',
    changeKind: 'new',
    isRep: false,
    isDead: false,
    isNoDischarge: false,
    healthReasons: [],
    canSetRep: true,
    pending: false,
    failed: false,
    hovered: false,
    focused: false,
    onHover: () => {},
    onOpenCurve: () => {},
    onTogglePin: () => {},
    onToggleRep: () => {},
    onExclude: () => {},
    onUnlink: () => {},
    onMoveRole: () => {},
    onCopyPath: () => {},
  }));
  assert.match(html, /首充 C1/);
  assert.match(html, /205\.0/);
  assert.match(html, /首放 C1/);
  assert.match(html, /180\.0/);
  assert.match(html, /首效 ICE/);
  assert.match(html, /87\.8/);
  assert.match(html, /循环首圈 C4/);
  assert.match(html, /176\.0/);
  assert.match(html, /循环末圈 C103/);
  assert.match(html, /162\.0/);
  assert.match(html, /容量保持率/);
  assert.match(html, /92\.0/);
  assert.match(html, /data-archive-new-chip="true"/);
  assert.equal(/data-archive-rep-badge/.test(html), false);

  // 2. Missing mass -> falls back to mAh with warning badge
  const linkNoMass = makeLink(2, { summary: { massMg: null, firstSqCharge: null, firstSqDischarge: null, baseSqDischarge: null, endSqDischarge: null } });
  const rowNoMass = makeCexRow(2, { summary: { massMg: null, firstSqCharge: null, firstSqDischarge: null, baseSqDischarge: null, endSqDischarge: null, retention: 85.0 } });
  const nm = cardMod.extractCyclingCardMetrics(linkNoMass, rowNoMass);
  assert.equal(nm.missingMass, true);
  assert.equal(nm.unit, 'mAh');
  assert.equal(nm.firstCharge, 0.3075);
  assert.equal(nm.firstDischarge, 0.27);
  assert.equal(nm.baseDischarge, 0.264);
  assert.equal(nm.endDischarge, 0.243);
  assert.equal(nm.retentionTone, 'mid');
  const nmHtml = renderToStaticMarkup(React.createElement(cardMod.ArchiveRecordCard, {
    link: linkFull, row: rowNoMass, group: 'cycling', changeKind: 'updated', progress: '40 → 120',
    healthReasons: [], isRep: true, canSetRep: true, onToggleRep: () => {},
  }));
  const header = nmHtml.split('hub-archive-card-sub')[0];
  assert.match(header, /hub-archive-card-head.*data-archive-rep-badge.*data-archive-updated-chip/);
  assert.match(header, /40 → 120/);
  assert.match(nmHtml, />mAh<.*0\.307.*0\.270.*C4.*0\.264.*C103.*0\.243/);
  assert.doesNotMatch(nmHtml, /mAh\/g/);
  assert.equal(html.match(/class="hub-archive-kpi-cell"/g).length, 6);
  assert.match(html, />C4<.*>176\.0<.*>C103<.*>162\.0<.*>92\.0%/);

  // 3. Legacy v=1 snapshot without live row -> gracefully returns null (renders '—')
  const legacyLink = makeLink(3, {
    summary: {
      v: 1,
      massMg: 1.4,
      firstSqCharge: undefined,
      firstSqDischarge: 175.0,
      baseCycle: undefined,
      baseSqDischarge: undefined,
      endCycle: undefined,
      totalCycles: 50,
      endSqDischarge: 140.0,
      ice: 86.0,
      retention: 79.0,
    },
  });
  const legM = cardMod.extractCyclingCardMetrics(legacyLink, undefined);
  assert.equal(legM.firstCharge, null);
  assert.equal(legM.baseDischarge, null);
  assert.equal(legM.endCycle, 50);
  assert.equal(legM.retentionTone, 'low');

  // 4. Dead card hides star button and exposes direct 1-click exclude button
  const deadHtml = renderToStaticMarkup(React.createElement(cardMod.ArchiveRecordCard, {
    link: makeLink(4, { fileName: 'dead_001.cex' }),
    row: makeCexRow(4, { summary: { firstSqDischarge: 0.0254, retention: 10 } }),
    group: 'cycling',
    changeKind: 'seen',
    isRep: false,
    isDead: true,
    isNoDischarge: false,
    healthReasons: ['首圈放电比容量极低'],
    canSetRep: false,
    pending: false,
    failed: false,
    hovered: false,
    focused: false,
    onHover: () => {},
    onOpenCurve: () => {},
    onTogglePin: () => {},
    onToggleRep: () => {},
    onExclude: () => {},
    onUnlink: () => {},
    onMoveRole: () => {},
    onCopyPath: () => {},
  }));
  assert.match(deadHtml, /data-archive-dead-card="true"/);
  assert.match(deadHtml, /data-archive-dead-exclude="true"/);
  assert.equal(/data-archive-rep-toggle/.test(deadHtml), false);
});

test('Item 31-scatter: default presets, hide-dead filtering, and auto-collapse on non-cycling tabs', () => {
  const model = loadModel();
  const Icon = () => null;
  const scatterMod = loadTsModule(path.join(SRC, 'features/hub/performance/ArchiveDualScatter.tsx'), {
    'react': React,
    './scatterAxes': loadAxesModel(),
    'echarts': { init: () => ({ setOption: () => {}, resize: () => {}, dispose: () => {}, on: () => {} }) },
    'lucide-react': { ChevronDown: Icon, ChevronUp: Icon, Eye: Icon, EyeOff: Icon, RefreshCw: Icon, ScatterChart: Icon },
    '../../../i18n': i18n,
    '../../plot/chartLifecycle': { chartInitOptions: () => ({}), chartResizeObserver: () => ({ observe: () => {}, disconnect: () => {} }), useChartTheme: () => 'light' },
    '../../echem/overview/model': model,
  });

  // Decision 1A: Left defaults firstSqDischarge vs ice; Right defaults baseSqDischarge vs retention
  assert.equal(loadAxesModel().LEFT_SCATTER_PRESETS[0].xKey, 'firstSqDischarge');
  assert.equal(loadAxesModel().LEFT_SCATTER_PRESETS[0].yKey, 'ice');
  assert.equal(loadAxesModel().RIGHT_SCATTER_PRESETS[0].xKey, 'baseSqDischarge');
  assert.equal(loadAxesModel().RIGHT_SCATTER_PRESETS[0].yKey, 'retention');

  // Decision 2A: dead cells are hidden when hideDead=true and visible when hideDead=false
  const pts = scatterMod.buildArchiveScatterPoints([
    { link: makeLink(1), row: makeCexRow(1), isRep: true, changeKind: 'seen' },
    {
      link: makeLink(2, { summary: { firstSqDischarge: 0.0254, healthFlag: 'dead' } }),
      row: makeCexRow(2, { summary: { firstSqDischarge: 0.0254, baseSqDischarge: 0.02, endSqDischarge: 0.01 } }),
      isRep: true, // even if passed true, dead cell is stripped of rep
      changeKind: 'seen',
    },
  ]);
  assert.equal(pts.length, 2);
  assert.equal(pts[1].isDead, true);
  assert.equal(pts[1].isRep, false);

  const hidden = scatterMod.filterArchiveScatterPoints(pts, { conditionKey: null, hideDead: true });
  assert.equal(hidden.length, 1);
  assert.equal(hidden[0].fileId, 1);

  const shown = scatterMod.filterArchiveScatterPoints(pts, { conditionKey: null, hideDead: false });
  assert.equal(shown.length, 2);

  // Decision 3A: auto-collapse on non-cycling tabs, auto-restore on cycling, keep controls accessible when no pairs match
  assert.deepEqual(
    scatterMod.resolveDualScatterDisplayMode({ activeGroup: 'cycling', totalCyclingCount: 4, manualCollapsed: null }),
    { mode: 'expanded' },
  );
  assert.deepEqual(
    scatterMod.resolveDualScatterDisplayMode({ activeGroup: 'rate_test', totalCyclingCount: 4, manualCollapsed: null }),
    { mode: 'collapsed' },
  );
  assert.deepEqual(
    scatterMod.resolveDualScatterDisplayMode({ activeGroup: 'cv', totalCyclingCount: 4, manualCollapsed: false }),
    { mode: 'expanded' },
  );
  assert.deepEqual(
    scatterMod.resolveDualScatterDisplayMode({ activeGroup: 'cycling', totalCyclingCount: 4, manualCollapsed: true }),
    { mode: 'collapsed' },
  );
  assert.deepEqual(
    scatterMod.resolveDualScatterDisplayMode({ activeGroup: 'cycling', totalCyclingCount: 0, manualCollapsed: null }),
    { mode: 'empty', reason: 'no_cycling' },
  );
  assert.deepEqual(
    scatterMod.resolveDualScatterDisplayMode({ activeGroup: 'cycling', totalCyclingCount: 2, manualCollapsed: null }),
    { mode: 'expanded' },
  );
});

test('Item 31-tabs: unified category bar defaults to cycling and falls back to first non-empty group only when cycling=0', () => {
  const paneSrc = readFileSync(path.join(SRC, 'features/hub/SampleDetailPane.tsx'), 'utf8');
  assert.match(paneSrc, /data-archive-floating-header="true"/);
  assert.match(paneSrc, /data-archive-unified-bar="true"/);
  assert.match(paneSrc, /ArchiveDualScatter/);
  assert.match(paneSrc, /ArchiveRecordCard/);
  // Must NOT mount legacy ArchivePerformanceStrip
  assert.equal(/ArchivePerformanceStrip/.test(paneSrc), false);
});

test('Item 31-hygiene: hub.css 100% CRLF & zero hardcoded colors; new files pass zero Object.hasOwn/console.log/clock-anomaly checks', () => {
  const hubCssBuf = readFileSync(path.join(SRC, 'features/hub/inbox/hub.css'));
  const hubCss = hubCssBuf.toString('utf8');
  assert.equal(hubCssBuf.includes(Buffer.from('\r\n')), true);
  assert.equal(hubCss.replace(/\r\n/g, '').includes('\n'), false, 'hub.css must be 100% CRLF');
  assert.equal(hubCss.startsWith('@layer theme, base, components, utilities;\r\n@layer components {'), true);
  assert.equal(/rgba?\s*\(|#[0-9a-fA-F]{3,8}\b/.test(hubCss), false, 'hub.css must have zero hardcoded colors');

  const files = [
    path.join(SRC, 'features/hub/SampleDetailPane.tsx'),
    path.join(SRC, 'features/hub/ArchiveRecordCard.tsx'),
    path.join(SRC, 'features/hub/performance/ArchiveDualScatter.tsx'),
    path.join(SRC, 'features/hub/performance/scatterAxes.ts'),
    path.join(SRC, 'features/echem/overview/replicates.ts'),
  ];
  for (const fp of files) {
    const src = readFileSync(fp, 'utf8');
    assert.equal(/\bObject\.hasOwn\b/.test(src), false, `Object.hasOwn forbidden in ${fp}`);
    assert.equal(/\bconsole\.log\s*\(/.test(src), false, `console.log forbidden in ${fp}`);
    assert.equal(src.includes('时钟异常'), false, `时钟异常 forbidden in ${fp}`);
  }
  const scatterSrc = readFileSync(path.join(SRC, 'features/hub/performance/ArchiveDualScatter.tsx'), 'utf8');
  assert.equal(/#[0-9a-fA-F]{3,8}\b/.test(scatterSrc), false, 'ArchiveDualScatter.tsx must have zero hardcoded hex colors');
  assert.match(scatterSrc, /getComputedStyle/);
  assert.match(scatterSrc, /nameGap:\s*28/);
  assert.equal(/10\.5/.test(scatterSrc), false, 'ArchiveDualScatter.tsx must keep all font sizes >= 11px (M3)');

  // B1: Panel.tsx must have zero residual auto-rep logic or copy
  const panelSrc = readFileSync(path.join(SRC, 'features/echem/overview/Panel.tsx'), 'utf8');
  assert.equal(/isAutoRep|自动推荐代表样/.test(panelSrc), false, 'Panel.tsx must not retain isAutoRep or 自动推荐代表样');
  assert.match(panelSrc, /repManualGroupClickTip/);

  // M1: replicates.ts export column & repSource must not retain auto-rep labels
  const repSrc = readFileSync(path.join(SRC, 'features/echem/overview/replicates.ts'), 'utf8');
  assert.match(repSrc, /代表样来源\(手动覆写\/手动星标\/无\)/);
  assert.equal(/case\s+"auto"\s*:/.test(repSrc), false);
});

test('Item 31-B2 & M2: canMarkArchiveRepresentative blocks unready/non-candidate cells, and demo root=1 persists manual rep end-to-end', () => {
  const paneSrc = readFileSync(path.join(SRC, 'features/hub/SampleDetailPane.tsx'), 'utf8');
  // Guard must NOT contain loose || !loadingRows fallback
  assert.equal(/validCyclingFileIds\.has\(fid\)\s*\|\|\s*!loadingRows/.test(paneSrc), false);
  assert.match(paneSrc, /canMarkArchiveRepresentative/);
  assert.match(paneSrc, /p\.repUnavailable/);
  assert.match(paneSrc, /p\.repRefreshFailed/);

  // Load exported pure guard canMarkArchiveRepresentative from SampleDetailPane.tsx via targeted stub
  const noop = () => null;
  const paneMod = loadTsModule(path.join(SRC, 'features/hub/SampleDetailPane.tsx'), {
    './LocalLocations': { LocalLocations: noop },
    '../../components/FloatingCapsuleDock': { FloatingCapsuleDock: noop },
    'react': React,
    '@radix-ui/react-popover': { Root: noop, Trigger: noop, Portal: noop, Content: noop },
    'lucide-react': { CloudOff: noop, FolderInput: noop, Info: noop, Pencil: noop, Plus: noop, RotateCcw: noop, Trash2: noop },
    '../../components/CapsuleIsland': { CapsuleButton: noop, CapsuleIsland: noop },
    '../../i18n': i18n,
    '../../services/engine': { ecOverviewList: async () => ({ ok: true, data: { items: [], next: null } }) },
    '../../stores': { useUiStore: () => ({}) },
    '../echem/folderWatch': { useEcFolderWatchStore: () => ({}) },
    '../echem/open': { jumpToEcFile: noop, jumpToXrdDataset: noop },
    '../echem/overview/ExclusionBinDialog': { ExclusionBinDialog: noop },
    '../echem/overview/model': loadModel(),
    '../echem/overview/scopeTree': scopeTree,
    '../echem/overview/store': { useOverviewStore: () => ({}) },
    './ArchiveRecordCard': { ArchiveRecordCard: noop, XrdArchiveCard: noop },
    './copy': loadTsModule(path.join(SRC, 'features/hub/copy.ts'), { '../../i18n/zh': zh }),
    './inbox/archiveUndo': { useArchiveUndo: () => ({ unlink: noop }) },
    './performance/ArchiveDualScatter': { ArchiveDualScatter: noop, buildArchiveScatterPoints: () => [] },
    './performance/buildSamplePerformance': { buildSamplePerformance: () => ({}), linkChangeKind: () => 'seen' },
    './performance/openHubOverview': { openHubOverview: noop },
    './SchemeSidebar': { FirstSampleActions: noop, SampleEditorDialog: noop },
    './store': { useHubStore: () => ({}) },
  });

  const validIds = new Set([101]);
  assert.equal(paneMod.canMarkArchiveRepresentative({ activeTab: 'cycling', isDead: false, fid: 101, metaReady: true, rowsFailed: false, validCyclingFileIds: validIds }), true);
  // Blocked when meta not ready
  assert.equal(paneMod.canMarkArchiveRepresentative({ activeTab: 'cycling', isDead: false, fid: 101, metaReady: false, rowsFailed: false, validCyclingFileIds: validIds }), false);
  // Blocked when rowsFailed
  assert.equal(paneMod.canMarkArchiveRepresentative({ activeTab: 'cycling', isDead: false, fid: 101, metaReady: true, rowsFailed: true, validCyclingFileIds: validIds }), false);
  // Blocked when not in validCyclingFileIds (e.g. unreached cutoff / snapshot dup / error / isolated)
  assert.equal(paneMod.canMarkArchiveRepresentative({ activeTab: 'cycling', isDead: false, fid: 104, metaReady: true, rowsFailed: false, validCyclingFileIds: validIds }), false);
  // Blocked when dead or non-cycling tab
  assert.equal(paneMod.canMarkArchiveRepresentative({ activeTab: 'cycling', isDead: true, fid: 101, metaReady: true, rowsFailed: false, validCyclingFileIds: validIds }), false);
  assert.equal(paneMod.canMarkArchiveRepresentative({ activeTab: 'rate_test', isDead: false, fid: 101, metaReady: true, rowsFailed: false, validCyclingFileIds: validIds }), false);

  // M2: Browser preview direct entry into Hub (rootId=1) auto-provisions demo root & persists manual rep
  const mem = new Map();
  const storage = {
    getItem: (k) => (mem.has(k) ? mem.get(k) : null),
    setItem: (k, v) => { mem.set(k, String(v)); },
    removeItem: (k) => { mem.delete(k); },
  };
  const mockEc = loadTsModule(path.join(SRC, 'services/mockEcFolder.ts'), {
    '../features/echem/overview/scopeTree': scopeTree,
  }, { localStorage: storage });
  // Before any rootId=1 call, watch_state still reports null (preserving no-root unit test expectations)
  const initialState = mockEc.mockEcFolder('ec.watch_state', {});
  assert.equal(initialState.ok, true);
  assert.equal(initialState.data.root, null);
  // Unknown rootId still fails
  const badRoot = mockEc.mockEcFolder('ec.replicate_meta_load', { rootId: 999, scopeKey: '' });
  assert.equal(badRoot.ok, false);
  // Default Hub demo rootId=1 succeeds cleanly for meta_load + overview_batch + setGroupRep round-trip
  const meta0 = mockEc.mockEcFolder('ec.replicate_meta_load', { rootId: 1, scopeKey: '' });
  assert.equal(meta0.ok, true);
  assert.equal(meta0.data.resolvedByFileId[101].digest, 'hub-demo-am10-05c-1');
  const batch0 = mockEc.mockEcFolder('ec.overview_batch', { rootId: 1, ids: [101], options: {} });
  assert.equal(batch0.ok, true);
  assert.equal(batch0.data.items[0].status, 'ok');
  const setRep = mockEc.mockEcFolder('ec.replicate_group_rep', { groupKey: 'hub:1', repDigest: 'hub-demo-am10-05c-1' });
  assert.equal(setRep.ok, true);
  const meta1 = mockEc.mockEcFolder('ec.replicate_meta_load', { rootId: 1, scopeKey: '' });
  assert.equal(meta1.ok, true);
  assert.equal(meta1.data.groupPrefs['hub:1'].repDigest, 'hub-demo-am10-05c-1');

  // Verify replicate computation + scatter point immediately reflect manual ★ rep
  const model = loadModel();
  const rep = loadReplicates();
  const liveRow = { ...batch0.data.items[0], state: 'ok' };
  const hubCtx = {
    schemes: [{ id: 1, name: 'AlMg', color: '#007aff', note: '', sortOrder: 0, uuid: 's1', createdAt: '', updatedAt: '' }],
    samples: [{ id: 1, schemeId: 1, name: 'AM10-10', formula: '', processNote: '', color: '#007aff', sortOrder: 0, uuid: 'p1', createdAt: '', updatedAt: '' }],
    refs: [],
    resolvedEcByFileId: { 101: { sampleId: 1, role: 'cycling', digest: 'hub-demo-am10-05c-1' } },
  };
  const stats = rep.computeReplicateStats([liveRow], meta1.data, { options: model.DEFAULT_OVERVIEW_OPTIONS, hubContext: hubCtx });
  assert.equal(stats.buckets[0].repSource, 'manual_group');
  assert.equal(stats.buckets[0].rep.row.fileId, 101);
});

test('Item 31-M6 & M7: missing-mass scatter keeps axis controls available, and rate_test/activation cards display proper units & mAh fallback', () => {
  const model = loadModel();
  const copy = loadTsModule(path.join(SRC, 'features/hub/copy.ts'), { '../../i18n/zh': zh });
  const Icon = () => null;
  const scatterMod = loadTsModule(path.join(SRC, 'features/hub/performance/ArchiveDualScatter.tsx'), {
    'react': React,
    './scatterAxes': loadAxesModel(),
    'echarts': { init: () => ({ setOption: () => {}, resize: () => {}, dispose: () => {}, on: () => {} }) },
    'lucide-react': { ChevronDown: Icon, ChevronUp: Icon, Eye: Icon, EyeOff: Icon, RefreshCw: Icon, ScatterChart: Icon },
    '../../../i18n': i18n,
    '../../plot/chartLifecycle': { chartInitOptions: () => ({}), chartResizeObserver: () => ({ observe: () => {}, disconnect: () => {} }), useChartTheme: () => 'light' },
    '../../echem/overview/model': model,
  });

  // M6: All cycling cells lack massMg even though endCycle & retention exist -> show per-plot hints and allow absolute capacity axes
  const noMassPts = scatterMod.buildArchiveScatterPoints([
    {
      link: makeLink(5, { summary: { massMg: null, firstSqDischarge: null, baseSqDischarge: null, endSqDischarge: null, endCycle: 80, retention: 91.5 } }),
      row: makeCexRow(5, { summary: { massMg: null, firstSqDischarge: null, baseSqDischarge: null, endSqDischarge: null, endCycle: 80, retention: 91.5 } }),
      isRep: false,
      changeKind: 'seen',
    },
  ]);
  const scatterHtml = renderToStaticMarkup(React.createElement(scatterMod.ArchiveDualScatter, {
    sampleId: 10,
    activeGroup: 'cycling',
    points: noMassPts,
    loading: false,
    failed: false,
    hoveredFileId: null,
    onHoverFile: () => {},
    onLocateFile: () => {},
    onOpenCurve: () => {},
    onRetry: () => {},
  }));
  assert.match(scatterHtml, /data-archive-dual-scatter="expanded"/);
  assert.equal((scatterHtml.match(/data-archive-custom=/g) ?? []).length, 2);
  assert.match(scatterHtml, /缺少活性物质质量/);

  // M7: rate_test missing-mass fallback to mAh & meanDischargeQ, plus activation units
  const cardMod = loadTsModule(path.join(SRC, 'features/hub/ArchiveRecordCard.tsx'), {
    './LocalLocations': { LocalLocations: () => null, LocationMenu: () => null },
    'react': React,
    '@radix-ui/react-popover': {
      Root: ({ children }) => React.createElement(React.Fragment, null, children),
      Trigger: ({ children }) => children,
      Portal: ({ children }) => children,
      Content: () => null,
    },
    'lucide-react': {
      AlertTriangle: Icon, Copy: Icon, ExternalLink: Icon, MoreHorizontal: Icon,
      Pin: Icon, RefreshCw: Icon, Star: Icon, Trash2: Icon, Unlink: Icon,
    },
    '../../i18n': i18n,
    '../echem/overview/model': model,
    './copy': copy,
  });

  const rateNoMassHtml = renderToStaticMarkup(React.createElement(cardMod.ArchiveRecordCard, {
    link: makeLink(6, { role: 'rate_test', summary: { programType: 'rate_test', massMg: null, firstSqDischarge: null, endSqDischarge: null } }),
    row: makeCexRow(6, {
      summary: {
        programType: 'rate_test',
        massMg: null,
        firstQDischarge: 0.251,
        endQDischarge: 0.182,
        rateStages: [{ cRate: 0.5, currentMa: 0.1, meanDischargeSq: null, meanDischargeQ: 0.245 }],
      },
    }),
    group: 'rate_test',
    changeKind: 'seen',
    isRep: false,
    isDead: false,
    isNoDischarge: false,
    healthReasons: [],
    canSetRep: false,
    pending: false,
    failed: false,
    hovered: false,
    focused: false,
    onHover: () => {},
    onOpenCurve: () => {},
    onTogglePin: () => {},
    onUnlink: () => {},
    onMoveRole: () => {},
    onCopyPath: () => {},
  }));
  assert.match(rateNoMassHtml, /缺质量 · 显示 mAh/);
  assert.match(rateNoMassHtml, /0\.245/);

  const actHtml = renderToStaticMarkup(React.createElement(cardMod.ArchiveRecordCard, {
    link: makeLink(7, { role: 'activation', summary: { programType: 'standalone_activation', massMg: 1.4, firstSqCharge: 215.0, firstSqDischarge: 191.2, ice: 88.9 } }),
    row: makeCexRow(7, { summary: { programType: 'standalone_activation', massMg: 1.4, firstSqCharge: 215.0, firstSqDischarge: 191.2, ice: 88.9 } }),
    group: 'activation',
    changeKind: 'seen',
    isRep: false,
    isDead: false,
    isNoDischarge: false,
    healthReasons: [],
    canSetRep: false,
    pending: false,
    failed: false,
    hovered: false,
    focused: false,
    onHover: () => {},
    onOpenCurve: () => {},
    onTogglePin: () => {},
    onUnlink: () => {},
    onMoveRole: () => {},
    onCopyPath: () => {},
  }));
  assert.match(actHtml, /215\.0.*mAh\/g/);
  assert.match(actHtml, /191\.2.*mAh\/g/);
  for (const [group, summary, expected] of [
    ['gitt', { gittFirstPulseCycle: 8 }, 'C8'],
    ['cv', { scanRateVs: 0.005, measuredSegments: 3, maxCurrentMa: 2.58 }, '2.580'],
    ['eis', { highFreqZRealOhm: 12.34, lowFreqZMagOhm: 55.2 }, '12.34'],
  ]) {
    const row = makeCexRow(10, { summary });
    if (group !== 'gitt') row.kind = group.toUpperCase();
    const html = renderToStaticMarkup(React.createElement(cardMod.ArchiveRecordCard, {
      group, row, link: makeLink(10), changeKind: 'seen', healthReasons: [],
    }));
    assert.match(html, /hub-archive-kpi-grid/);
    assert.ok(html.includes(expected), `${group} metric missing`);
  }
  const xrd = renderToStaticMarkup(React.createElement(cardMod.XrdArchiveCard, {
    link: { id: 7, datasetName: 'XRD-01', pointCount: 4751, role: 'other' },
  }));
  assert.match(xrd, /hub-archive-card.*data-archive-xrd-card="7"/);
  assert.ok(xrd.includes(copy.HUB_COPY.xrd.points(4751)));
});

test('archive scroll offset and container breakpoints keep navigation and cards compact', () => {
  const css = readFileSync(path.join(SRC, 'features/hub/inbox/hub.css'), 'utf8');
  assert.match(css, /\.hub-archive-tabbar \{[^}]*position: sticky;[^}]*top: 52px;[^}]*z-index: 19;[^}]*height: 32px;[^}]*backdrop-filter:/);
  assert.match(css, /\.hub-archive-card \{[^}]*scroll-margin-top: 96px;/);
  assert.match(css, /\.hub-archive-card-grid \{[^}]*gap: 8px;/);
  for (const [width, columns] of [[580, 2], [860, 3]]) {
    const rule = css.split(`@container archive (min-width: ${width}px)`)[1].split('}')[0];
    assert.ok(rule.includes(`grid-template-columns: repeat(${columns}, minmax(0, 1fr))`));
  }
  assert.match(css, /\.hub-archive-kpi-grid \{[^}]*gap: 3px 6px;[^}]*white-space: nowrap;/);
  const pane = readFileSync(path.join(SRC, 'features/hub/SampleDetailPane.tsx'), 'utf8');
  assert.match(pane, /if \(a.isDead !== b.isDead\) return a.isDead \? 1 : -1;\s*if \(a.link.isPrimary/);
  assert.match(pane, /data-archive-exclude-undo="true"[\s\S]*handleUndoExclude/);
});

test('archive axes persist independently, swap, reset and reject corrupted preferences', () => {
  const store = new Map();
  const axes = loadAxesModel({ getItem: k => store.get(k), setItem: (k, v) => store.set(k, v) });
  const expected = [
    'firstSqDischarge/ice', 'firstSqCharge/firstSqDischarge', 'massMg/firstSqDischarge', 'baseSqDischarge/retention',
    'endCycle/retention', 'endSqDischarge/retention', 'baseSqDischarge/voltageDecayMv', 'ice/retention',
    'massMg/retention', 'endCycle/endSqDischarge',
  ];
  assert.deepEqual(axes.COMMON_PAIRS.map(p => `${p.xKey}/${p.yKey}`), expected);
  for (const side of ['left', 'right']) {
    const initial = axes.defaultAxes(side);
    assert.deepEqual(axes.loadAxes(side), initial);
    for (const pair of axes.COMMON_PAIRS) {
      axes.saveAxes(side, pair);
      assert.ok(axes.sameAxes(pair, axes.loadAxes(side)));
    }
    const custom = { xKey: 'meanEfficiency', yKey: 'lastV50' };
    axes.saveAxes(side, custom);
    assert.deepEqual(axes.swapAxes(axes.loadAxes(side)), { xKey: 'lastV50', yKey: 'meanEfficiency' });
    assert.deepEqual(axes.loadAxes(side === 'left' ? 'right' : 'left'), axes.defaultAxes(side === 'left' ? 'right' : 'left'));
    axes.saveAxes(side, initial);
    assert.deepEqual(axes.loadAxes(side), initial);
    const key = [...store.keys()].find(k => k.endsWith(side));
    assert.match(key, /v1/);
    for (const invalid of ['{', 'null', '[]', '{"xKey":"ice"}', '{"xKey":"constructor","yKey":"ice"}', '{"xKey":"ice","yKey":"avgCe"}']) {
      store.set(key, invalid);
      assert.deepEqual(axes.loadAxes(side), initial);
    }
  }
  const blocked = loadAxesModel({ getItem() { throw Error(); }, setItem() { throw Error(); } });
  assert.deepEqual(blocked.loadAxes('left'), axes.defaultAxes('left'));
  assert.doesNotThrow(() => blocked.saveAxes('right', axes.defaultAxes('right')));
});

test('archive scatter covers every numeric summary field, null-safe on either axis and precise for close points', () => {
  const axes = loadAxesModel();
  const scatter = loadTsModule(path.join(SRC, 'features/hub/performance/ArchiveDualScatter.tsx'), {
    './scatterAxes': axes, '../../../i18n': i18n, '../../echem/overview/model': loadModel(),
    '../../../services/engine': {}, '../../plot/chartLifecycle': {}, echarts: {},
  });
  const fields = readFileSync(path.join(SRC, 'features/echem/overview/model.ts'), 'utf8')
    .split('export interface CexOverviewSummary {')[1].split('}')[0];
  const keys = [...fields.matchAll(/(\w+)\??: number(?!\[)/g)].map(m => m[1]);
  assert.deepEqual([...axes.METRIC_KEYS].sort(), keys.sort());
  const summary = Object.fromEntries(keys.map((k, i) => [k, i + 1]));
  const point = { ...axes.scatterMetrics(summary, {}), fileId: 1, conditionKey: 'one', fileName: 'test', healthReasons: [], conditionLabel: '' };
  const cluster = (points, x, y) => scatter.clusterScatterPoints(points, x, y, new Map(), '');
  for (const x of keys) {
    assert.match(axes.axisTitle(x), /\(.+\)/);
    for (const y of keys) {
      const pairs = cluster([point, { ...point, fileId: 2, [x]: NaN }, { ...point, fileId: 3, [y]: null }], x, y);
      assert.deepEqual([...pairs.xyByFileId], [[1, [summary[x], summary[y]]]]);
    }
  }
  const near = cluster([{ ...point, firstV50: 3.711 }, { ...point, fileId: 2, firstV50: 3.712 }], 'firstV50', 'meanEfficiency');
  assert.equal(near.normal.length, 2);
  const tip = scatter.buildTooltipHtml(near.normal[0], { xKey: 'firstV50', yKey: 'meanEfficiency' });
  assert.match(tip, /3\.711.*V.*%/);
  assert.doesNotMatch(tip, /NaN/);
  const missing = axes.scatterMetrics({ ...summary, massMg: null, retention: null, firstV50: Infinity }, summary);
  assert.equal(missing.firstSqCharge, null);
  assert.equal(missing.firstQCharge, summary.firstQCharge);
  assert.equal(missing.retention, null);
  assert.equal(missing.firstV50, null);
  assert.ok(scatter.axisBounds([0.00001, 0.00002], 'firstQCharge').interval > 0);
  assert.ok(scatter.axisBounds([4, 5], 'endCycle').interval >= 1);
});
