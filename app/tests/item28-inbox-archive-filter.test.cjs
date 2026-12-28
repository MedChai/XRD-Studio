const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const ts = require('typescript');

const SRC = path.join(__dirname, '../src');

function loadTs(relPath, imports = {}, globals = {}) {
  const fullPath = path.join(SRC, relPath);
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
  const run = new Function('require', 'exports', 'module', 'localStorage', outputText);
  run(
    (id) => {
      if (Object.prototype.hasOwnProperty.call(imports, id)) return imports[id];
      if (id.endsWith('package.json')) return { version: '0.0.0-test' };
      if (id.startsWith('.')) {
        const base = path.resolve(path.dirname(fullPath), id);
        for (const candidate of [base, `${base}.ts`, `${base}.tsx`, path.join(base, 'index.ts')]) {
          try {
            readFileSync(candidate, 'utf8');
            const rel = path.relative(SRC, candidate).replace(/\\/g, '/');
            return loadTs(rel, imports, globals);
          } catch {
            /* try next */
          }
        }
      }
      return require(id);
    },
    mod.exports,
    mod,
    globals.localStorage ?? { getItem: () => null, setItem: () => {}, removeItem: () => {} },
  );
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
  const replicates = loadTs('features/echem/overview/replicates.ts', { './model': model });
  const copy = loadTs('features/hub/copy.ts');
  const perf = loadTs('features/hub/performance/buildSamplePerformance.ts', {
    '../../../i18n': i18n,
    '../../echem/overview/model': model,
    '../../echem/overview/replicates': replicates,
    '../../echem/overview/scopeTree': scopeTree,
    '../copy': copy,
  });
  return { perf, model, replicates, i18n, copy };
}

function makeLink(fileId, overrides = {}) {
  const digest = overrides.digest ?? `d-${fileId}`;
  return {
    digest,
    sampleId: overrides.sampleId ?? 1,
    role: overrides.role ?? 'auto',
    isPrimary: overrides.isPrimary ?? false,
    note: '',
    lastFileName: `cell-${fileId}.cex`,
    lastRelPath: `循环/cell-${fileId}.cex`,
    lastRelPath: overrides.lastRelPath ?? `循环/cell-${fileId}.cex`,
    lastSize: 1000,
    lastMtimeNs: 1000,
    summary: { v: 1 },
    summaryUpdatedAt: '2026-12-01T00:00:00Z',
    addedAt: overrides.addedAt ?? '2026-12-01T00:00:00Z',
    updatedAt: '2026-12-01T00:00:00Z',
    matchSource: overrides.online === false ? 'offline' : 'digest',
    currentFileId: overrides.online === false ? null : fileId,
    currentDigest: overrides.online === false ? null : digest,
    currentPath: `C:\\root\\${overrides.lastRelPath ?? `循环/cell-${fileId}.cex`}`,
    currentRelPath: overrides.online === false ? null : (overrides.currentRelPath ?? overrides.lastRelPath ?? `循环/cell-${fileId}.cex`),
    online: overrides.online !== false,
    changeKind: overrides.changeKind,
    excluded: overrides.excluded,
  };
}

function makeCexRow(fileId, overrides = {}) {
  const s = overrides.summary ?? {};
  const rel = overrides.relativePath ?? `循环/f${fileId}.cex`;
  return {
    fileId,
    path: `C:\\root\\${rel}`,
    relativePath: rel,
    folderPath: rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : '',
    fileName: overrides.fileName ?? rel.split('/').pop(),
    kind: 'cex',
    digest: overrides.digest ?? `d-${fileId}`,
    size: 1000,
    mtimeNs: 1000 + fileId,
    state: 'ok',
    stale: false,
    changeKind: overrides.changeKind ?? 'seen',
    prevCycleCount: overrides.prevCycleCount,
    hasNoDischarge: false,
    summary: {
      programType: s.programType ?? 'cycling',
      programLabel: s.programLabel ?? '常规循环',
      totalCycles: s.totalCycles ?? 100,
      baseCycle: 4,
      endCycle: 100,
      massMg: 2,
      plannedRateC: 0.2,
      plannedRateLabel: '0.2C',
      voltageWindow: '2.7–4.3V',
      measuredVoltageWindow: '',
      firstSqDischarge: 198,
      endSqDischarge: 180,
      ice: 89.6,
      retention: 91.2,
      lastCycleMayBeRunning: false,
      startTime: `2026-12-01 09:${String(fileId % 60).padStart(2, '0')}:00`,
      channel: String(fileId).padStart(3, '0'),
      rateStages: [],
      activationCount: 0,
    },
  };
}

function makeMeta(annotationsByDigest = {}) {
  return { rootId: 1, rootKey: 'root', annotationsByDigest, resolvedByFileId: {}, groups: [], groupPrefs: {} };
}

function makeHubContext(links) {
  return {
    schemes: [{ id: 1, name: 'Scheme 1', note: '', color: '#007aff', sortOrder: 0, createdAt: '', updatedAt: '' }],
    samples: [{ id: 1, schemeId: 1, name: 'S1', formula: 'NCM', processNote: '', color: null, sortOrder: 0, createdAt: '', updatedAt: '' }],
    refs: [],
    resolvedEcByFileId: {},
  };
}

test('Item 28: archive performance keeps every online file regardless of folder scope and reports new/updated items', () => {
  const { perf } = loadPerfModule();
  const newLink = makeLink(1, { currentRelPath: '阻抗/new.cex', changeKind: 'new' });
  const updatedLink = makeLink(2, { currentRelPath: '循环/upd.cex', changeKind: 'updated' });
  const plainLink = makeLink(3, { currentRelPath: '伏安/plain.cex', changeKind: 'seen' });
  const offlineLink = makeLink(4, { online: false, changeKind: 'new' });
  const res = perf.buildSamplePerformance({
    links: [newLink, updatedLink, plainLink, offlineLink],
    rows: [
      makeCexRow(1, { digest: 'd-1', changeKind: 'new', summary: { programType: 'rate_test' } }),
      makeCexRow(2, { digest: 'd-2', changeKind: 'updated', prevCycleCount: 10, summary: { totalCycles: 100 } }),
      makeCexRow(3, { digest: 'd-3', changeKind: 'seen' }),
    ],
    meta: makeMeta(),
    scope: { scopeKey: '循环' },
    hub: makeHubContext([newLink, updatedLink, plainLink, offlineLink]),
  });
  assert.equal('outside' in res, false);
  assert.equal(res.counts.normal, 3);
  assert.equal(res.counts.offline, 1);
  assert.equal('outside' in res.counts, false);
  assert.equal(res.newCount, 1);
  assert.equal(res.updatedCount, 1);
  assert.deepEqual(res.newFileItems.map((it) => it.fileId), [1]);
  assert.deepEqual(res.updatedFileItems.map((it) => it.fileId), [2]);
  assert.equal(res.changeKindByFileId.get(1), 'new');
  assert.equal(res.changeKindByFileId.get(2), 'updated');
  assert.equal(res.changeKindByFileId.get(3), 'seen');
  assert.equal(res.linkChangeKinds.get('d-1'), 'new');
  assert.equal(res.linkChangeKinds.get('d-2'), 'updated');
  assert.equal(res.linkChangeKinds.get('d-3'), 'seen');
  assert.equal(res.progressByFileId.get(2), '10 → 100 圈');
  assert.ok(res.inline.get(1).includes('新加入'));
  assert.ok(res.inline.get(2).includes('已更新'));
  assert.ok(res.inline.get(2).includes('10 → 100 圈'));
  const rateCard = res.cards.find((c) => c.role === 'rate_test');
  assert.equal(rateCard.newlyAdded, true);
  assert.equal(rateCard.updated, false);
  const cyclingCard = res.cards.find((c) => c.role === 'cycling');
  assert.equal(cyclingCard.updated, true);
  assert.equal(cyclingCard.newlyAdded, false);
});

test('Item 28: offline links never count as unread and link changeKind helpers agree with sidebar badges', () => {
  const { perf } = loadPerfModule();
  const links = [
    makeLink(1, { changeKind: 'new' }),
    makeLink(2, { changeKind: 'updated' }),
    makeLink(3, { changeKind: 'updated' }),
    makeLink(4, { online: false, changeKind: 'updated' }),
    makeLink(5, { changeKind: 'seen' }),
  ];
  assert.deepEqual(perf.countSampleLinkChanges(links), { newCount: 1, updatedCount: 2 });
  assert.equal(perf.linkChangeKind({ online: false, currentFileId: null, changeKind: 'new' }), 'seen');
  assert.equal(perf.linkChangeKind({ online: true, currentFileId: 9, changeKind: undefined }, 'updated'), 'updated');
  assert.equal(perf.linkChangeKind({ online: true, currentFileId: 9, changeKind: undefined }, undefined), 'seen');

  // B3: countSampleLinkChanges / computeSchemeChangeCounts exclude backend excluded flag and meta-excluded rows
  const meta = {
    rootId: 1,
    rootKey: 'root',
    annotationsByDigest: {
      'd-2': { digest: 'd-2', excluded: true },
      'd-5': { digest: 'd-5', excluded: true },
    },
    resolvedByFileId: {
      6: { fileId: 6, digest: 'd-6', matchedDigest: 'd-6', matchSource: 'digest', annotation: { digest: 'd-6', excluded: true }, customGroupId: null },
    },
    groups: [],
    groupPrefs: {},
  };
  const guarded = [
    makeLink(1, { changeKind: 'new', excluded: true }),
    makeLink(2, { changeKind: 'updated' }),
    makeLink(3, { changeKind: 'new' }),
    makeLink(4, { changeKind: 'updated' }),
    makeLink(5, { changeKind: 'new' }),
    makeLink(6, { changeKind: 'new' }),
    makeLink(7, { changeKind: 'updated', excluded: true }),
  ];
  assert.deepEqual(perf.countSampleLinkChanges(guarded), { newCount: 3, updatedCount: 2 });
  assert.deepEqual(perf.countSampleLinkChanges(guarded, meta), { newCount: 1, updatedCount: 1 });
  const schemeCounts = perf.computeSchemeChangeCounts(guarded, meta);
  assert.deepEqual(schemeCounts.get(1), { newCount: 1, updatedCount: 1 });
  const parts = perf.partitionLinks(guarded, meta);
  assert.deepEqual(parts.excluded.map((l) => l.digest), ['d-1', 'd-2', 'd-5', 'd-6', 'd-7']);
  assert.deepEqual(parts.normal.map((l) => l.digest), ['d-3', 'd-4']);
});

test('Item 28: inbox model filters only pending new files and names packs by direct folder', () => {
  const i18n = loadTs('i18n/zh.ts');
  const copy = loadTs('features/hub/copy.ts');
  const scopeTree = loadTs('features/echem/overview/scopeTree.ts');
  const model = loadTs('features/hub/inbox/model.ts', {
    '../../../i18n': i18n,
    '../../echem/overview/scopeTree': scopeTree,
    '../copy': copy,
    '../store': { visibleInboxItemKeys: () => [] },
  });

  const mk = (i, extra = {}) => ({
    itemKey: `ec:${i}`, fileId: i, digest: `d${i}`, kind: 'cex', state: 'pending',
    fileName: `f${i}.cex`, path: `C:/root/循环/子批次A/f${i}.cex`, relativePath: `循环/子批次A/f${i}.cex`,
    folderPath: '循环/子批次A', changeKind: 'new',
    summary: { programType: 'cycling', healthFlag: 'ok', plannedRateLabel: '0.5C' },
    snapshotRole: null, ...extra,
  });

  const pack = model.summarize('pending::循环/子批次a', '子批次A', [
    mk(1),
    mk(2, { changeKind: 'updated' }),
    mk(3, { changeKind: 'seen' }),
    mk(4, { changeKind: 'new', state: 'linked' }),
  ]);
  assert.equal(pack.newCount, 1);
  assert.equal(model.filterPacks([pack], 'all', 'all', true)[0].keys.join(','), 'ec:1');
  assert.equal(model.filterPacks([pack], 'all', 'all', false)[0].keys.length, 4);
  assert.equal(model.filterPacks([pack], 'all', 'all', true)[0].newCount, 1);
});

test('Item 28: mockHub packs pending files strictly by direct folder and never mixes states', () => {
  const storage = makeMemoryStorage();
  const prev = global.localStorage;
  global.localStorage = storage;
  try {
    // 预置一个已扫描到 version 2 的根，便于后续验证「标为已读」批量通道
    storage.setItem('xrd-mock-ec-watch', JSON.stringify([{
      root: {
        id: 1, path: 'D:\\DemoRoot', version: 2, seenRevision: 1,
        issueCount: 0, issues: [], scannedAt: null, removed: 0, changes: { new: 0, updated: 0 },
      },
      seen: [],
    }]));
    const scopeTree = loadTs('features/echem/overview/scopeTree.ts');
    const ec = loadTs('services/mockEcFolder.ts', { '../features/echem/overview/scopeTree': scopeTree }, { localStorage: storage });
    const hub = loadTs('services/mockHub.ts', { './mockEcFolder': ec, '../features/echem/overview/scopeTree': scopeTree }, { localStorage: storage });
    hub.resetMockHubState();
    const sel = ec.mockEcFolder('ec.watch_select', { path: 'D:\\DemoRoot' });
    const rootId = sel.data.root.id;
    const before = hub.mockHub('hub.inbox_load', { rootId });
    assert.equal(before.ok, true);
    const clusters = before.data.ecClusters;
    const keys = clusters.map((c) => c.clusterKey);
    assert.ok(keys.includes('pending::循环'));
    assert.ok(keys.includes('pending::循环/子批次a'));
    assert.ok(keys.includes('pending::循环/子批次a/复测'));
    assert.ok(keys.includes('pending::伏安'));
    assert.ok(keys.includes('pending::阻抗'));
    // 同目录按直接父文件夹打包，不再按文件名词干拆分
    const loopPack = clusters.find((c) => c.clusterKey === 'pending::循环');
    assert.equal(loopPack.title, '循环');
    assert.equal(loopPack.subtitle, '循环');
    const nested = clusters.find((c) => c.clusterKey === 'pending::循环/子批次a');
    assert.equal(nested.title, '子批次A');
    assert.equal(nested.subtitle, '循环/子批次A');
    // 不同状态绝不在同一个包里
    for (const c of clusters) {
      const states = new Set(before.data.ecItems.filter((i) => c.itemKeys.includes(i.itemKey)).map((i) => i.state));
      assert.equal(states.size, 1, `cluster ${c.clusterKey} mixed states: ${[...states]}`);
    }
    // 每个 item 带 changeKind，且待归类新加入只来自 pending
    const pendingNew = before.data.ecItems.filter((i) => i.state === 'pending' && i.changeKind === 'new');
    assert.ok(pendingNew.length > 0);
    assert.ok(before.data.ecItems.every((i) => ['new', 'updated', 'seen'].includes(i.changeKind)));

    // 归档一个已更新文件 + 一个新加入文件后，pending 包不再包含它们，split 统计跟随变化
    const summaryBefore = ec.mockEcFolder('ec.watch_unread_summary', { rootId }).data;
    assert.equal(summaryBefore.linkedUpdatedCount, 1);
    assert.equal(summaryBefore.pendingNewCount, summaryBefore.newCount);
    const linkUpdated = hub.mockHub('hub.ec_link', { rootId, sampleId: 1, items: [{ digest: 'demo-cex-a01', kind: 'cex', role: 'cycling' }] });
    assert.equal(linkUpdated.ok, true);
    const linkNew = hub.mockHub('hub.ec_link', { rootId, sampleId: 1, items: [{ digest: 'demo-cex-a03', kind: 'cex', role: 'rate_test' }] });
    assert.equal(linkNew.ok, true);

    const summaryAfter = ec.mockEcFolder('ec.watch_unread_summary', { rootId }).data;
    assert.equal(summaryAfter.total, summaryBefore.total);
    assert.equal(summaryAfter.linkedUpdatedCount, 2);
    assert.equal(summaryAfter.linkedNewCount, 1);
    assert.equal(summaryAfter.pendingNewCount, summaryBefore.pendingNewCount - 1);

    const after = hub.mockHub('hub.inbox_load', { rootId });
    const pendingKeys = after.data.ecClusters.filter((c) => c.clusterKey.startsWith('pending::')).flatMap((c) => c.itemKeys);
    assert.equal(pendingKeys.includes('ec:demo-cex-a01'), false);
    assert.equal(pendingKeys.includes('ec:demo-cex-a03'), false);
    assert.ok(after.data.ecClusters.some((c) => c.clusterKey === 'linked::循环'));
    assert.ok(after.data.ecClusters.filter((c) => c.clusterKey === 'linked::循环').flatMap((c) => c.itemKeys).includes('ec:demo-cex-a03'));

    const loaded = hub.mockHub('hub.load', { rootId });
    assert.equal(loaded.ok, true);
    const resolvedA03 = Object.values(loaded.data.resolvedEcByFileId).find((r) => r.digest === 'demo-cex-a03');
    assert.equal(resolvedA03.changeKind, 'new');
    const resolvedA01 = Object.values(loaded.data.resolvedEcByFileId).find((r) => r.digest === 'demo-cex-a01');
    assert.equal(resolvedA01.changeKind, 'updated');
    const linkRow = loaded.data.ecLinks.find((l) => l.digest === 'demo-cex-a03');
    assert.equal(linkRow.changeKind, 'new');
    assert.equal(loaded.data.ecLinks.find((l) => l.digest === 'demo-cex-a01').changeKind, 'updated');

    // M1: 标为已读写入 mockEcFolder.active.seen 后，hydrateEcLink / resolvedEcByFileId 刷新不回退
    const seenBatch = ec.mockEcFolder('ec.watch_seen', {
      rootId, version: 2, items: [{ fileId: 1, digest: 'demo-cex-a01' }],
    });
    assert.equal(seenBatch.ok, true);
    assert.equal(seenBatch.data.updated, 1);
    const reloaded = hub.mockHub('hub.load', { rootId });
    assert.equal(reloaded.data.ecLinks.find((l) => l.digest === 'demo-cex-a01').changeKind, 'seen');
    assert.equal(Object.values(reloaded.data.resolvedEcByFileId).find((r) => r.digest === 'demo-cex-a01').changeKind, 'seen');
    const summarySeen = ec.mockEcFolder('ec.watch_unread_summary', { rootId }).data;
    assert.equal(summarySeen.linkedUpdatedCount, 1);

    // B1: mockEcFolder 同口径排除已忽略/已剔除的未链接新文件，mockHub 将已剔除未链接项标为 excluded 且不进待归类包
    const beforeFiltered = ec.mockEcFolder('ec.watch_unread_summary', { rootId }).data;
    const ignoreRes = hub.mockHub('hub.inbox_ignore', {
      rootId,
      items: [{
        itemKind: 'ec', digest: 'demo-cex-a05', reasonCode: 'manual', reason: '',
        relativePath: '循环/A05_GITT脉冲.cex', fileName: 'A05_GITT脉冲.cex',
      }],
    });
    assert.equal(ignoreRes.ok, true);
    const annRes = ec.mockEcFolder('ec.replicate_annotate', {
      items: [{
        digest: 'demo-cex-a06', excluded: true, excludeReason: '异常',
        relativePath: '循环/A06_纯活化.cex', fileName: 'A06_纯活化.cex',
      }],
    });
    assert.equal(annRes.ok, true);
    const afterFiltered = ec.mockEcFolder('ec.watch_unread_summary', { rootId }).data;
    assert.equal(afterFiltered.newCount, beforeFiltered.newCount);
    assert.equal(afterFiltered.pendingNewCount, beforeFiltered.pendingNewCount - 2);
    assert.equal(afterFiltered.excludedOrIgnoredCount, beforeFiltered.excludedOrIgnoredCount + 2);
    const filteredInbox = hub.mockHub('hub.inbox_load', { rootId });
    const statesByDigest = Object.fromEntries(filteredInbox.data.ecItems.map((i) => [i.digest, i.state]));
    assert.equal(statesByDigest['demo-cex-a05'], 'ignored');
    assert.equal(statesByDigest['demo-cex-a06'], 'excluded');
    const pendingAfterFilter = filteredInbox.data.ecClusters
      .filter((c) => c.clusterKey.startsWith('pending::'))
      .flatMap((c) => c.itemKeys);
    assert.equal(pendingAfterFilter.includes('ec:demo-cex-a05'), false);
    assert.equal(pendingAfterFilter.includes('ec:demo-cex-a06'), false);
  } finally {
    global.localStorage = prev;
  }
});

test('Item 28 R2: mock watch_seen supports Hub demo file 101 / digest and stays seen after reload', () => {
  const prev = global.localStorage;
  const verify = (seenItem) => {
    const storage = makeMemoryStorage();
    global.localStorage = storage;
    storage.setItem('xrd-mock-ec-watch', JSON.stringify([{
      root: {
        id: 1, path: 'D:\\DemoRoot', version: 1, seenRevision: 1,
        issueCount: 0, issues: [], scannedAt: null, removed: 0, changes: { new: 0, updated: 0 },
      },
      seen: [],
      copies: [],
    }]));
    const scopeTree = loadTs('features/echem/overview/scopeTree.ts');
    const ec = loadTs('services/mockEcFolder.ts', { '../features/echem/overview/scopeTree': scopeTree }, { localStorage: storage });
    const hub = loadTs('services/mockHub.ts', { './mockEcFolder': ec, '../features/echem/overview/scopeTree': scopeTree }, { localStorage: storage });
    hub.resetMockHubState();
    const selected = ec.mockEcFolder('ec.watch_select', { path: 'D:\\DemoRoot' });
    assert.equal(selected.ok, true);
    const rootId = selected.data.root.id;

    const beforeSummary = ec.mockEcFolder('ec.watch_unread_summary', { rootId }).data;
    const beforeLoad = hub.mockHub('hub.load', { rootId });
    assert.equal(beforeLoad.data.ecLinks.find((l) => l.digest === 'hub-demo-am10-05c-1').changeKind, 'updated');
    assert.equal(beforeSummary.linkedUpdatedCount, 1);

    const seen = ec.mockEcFolder('ec.watch_seen', { rootId, version: 1, items: [seenItem] });
    assert.equal(seen.ok, true);
    assert.equal(seen.data.updated, 1);
    assert.ok(seen.data.seenRevision > beforeSummary.seenRevision);

    const loaded = hub.mockHub('hub.load', { rootId });
    assert.equal(loaded.data.ecLinks.find((l) => l.digest === 'hub-demo-am10-05c-1').changeKind, 'seen');
    assert.equal(loaded.data.resolvedEcByFileId[101].changeKind, 'seen');
    const afterSummary = ec.mockEcFolder('ec.watch_unread_summary', { rootId }).data;
    assert.equal(afterSummary.linkedUpdatedCount, beforeSummary.linkedUpdatedCount - 1);
    assert.equal(afterSummary.updatedCount, beforeSummary.updatedCount - 1);
    // 刷新场景：重新读取同一 localStorage，仍保持已读
    const reloaded = hub.mockHub('hub.load', { rootId });
    assert.equal(reloaded.data.ecLinks.find((l) => l.digest === 'hub-demo-am10-05c-1').changeKind, 'seen');
  };
  try {
    verify({ fileId: 101 });
    verify({ digest: 'hub-demo-am10-05c-1' });
  } finally {
    global.localStorage = prev;
  }
});

test('Item 28 R3: mock watch_unread_summary reconciles strictly with hub inbox and hub load', () => {
  const storage = makeMemoryStorage();
  const prev = global.localStorage;
  global.localStorage = storage;
  try {
    storage.setItem('xrd-mock-ec-watch', JSON.stringify([{
      root: {
        id: 1, path: 'D:\\DemoRoot', version: 2, seenRevision: 1,
        issueCount: 0, issues: [], scannedAt: null, removed: 0, changes: { new: 0, updated: 0 },
      },
      seen: [],
      copies: [],
    }]));
    const scopeTree = loadTs('features/echem/overview/scopeTree.ts');
    const ec = loadTs('services/mockEcFolder.ts', { '../features/echem/overview/scopeTree': scopeTree }, { localStorage: storage });
    const hub = loadTs('services/mockHub.ts', { './mockEcFolder': ec, '../features/echem/overview/scopeTree': scopeTree }, { localStorage: storage });
    hub.resetMockHubState();
    const selected = ec.mockEcFolder('ec.watch_select', { path: 'D:\\DemoRoot' });
    assert.equal(selected.ok, true);
    const rootId = selected.data.root.id;

    const reconcile = () => {
      const summary = ec.mockEcFolder('ec.watch_unread_summary', { rootId }).data;
      const inbox = hub.mockHub('hub.inbox_load', { rootId }).data;
      const loaded = hub.mockHub('hub.load', { rootId }).data;
      const pendingNew = inbox.ecItems.filter((i) => i.state === 'pending' && i.changeKind === 'new').length;
      const onlineLinks = loaded.ecLinks.filter((l) => l.online && !l.excluded);
      assert.equal(summary.pendingNewCount, pendingNew);
      assert.equal(summary.linkedNewCount, onlineLinks.filter((l) => l.changeKind === 'new').length);
      assert.equal(summary.linkedUpdatedCount, onlineLinks.filter((l) => l.changeKind === 'updated').length);
      return { summary, inbox, loaded };
    };

    const initial = reconcile();
    assert.equal(initial.summary.linkedUpdatedCount, 1);
    assert.ok(initial.summary.pendingNewCount > 0);

    const linked = hub.mockHub('hub.ec_link', {
      rootId, sampleId: 1, items: [{ digest: 'hub-demo-am10-gitt-1', kind: 'cex', role: 'gitt' }],
    });
    assert.equal(linked.ok, true);
    const afterLink = reconcile();
    assert.equal(afterLink.summary.pendingNewCount, initial.summary.pendingNewCount - 1);
    assert.equal(afterLink.summary.linkedNewCount, initial.summary.linkedNewCount + 1);

    const annotated = ec.mockEcFolder('ec.replicate_annotate', {
      rootId,
      items: [{ digest: 'hub-demo-conflict-110', excluded: true, excludeReason: '测试', fileName: 'AM10-10.cex' }],
    });
    assert.equal(annotated.ok, true);
    const afterExclude = reconcile();
    assert.equal(afterExclude.summary.pendingNewCount, afterLink.summary.pendingNewCount - 1);
  } finally {
    global.localStorage = prev;
  }
});

test('Item 28 R1: annotateCells exclude/undo immediately updates SchemeSidebar badges', async () => {
  const React = require('react');
  const { renderToStaticMarkup } = require('react-dom/server');
  const storage = makeMemoryStorage();
  const { perf } = loadPerfModule();
  const i18n = loadTs('i18n/zh.ts');
  const copy = loadTs('features/hub/copy.ts');
  const digest = 'hub-demo-am10-05c-1';
  const unlinkedStub = {
    rootId: 1, rootPath: '', physicalPendingEcCount: 0, shaDupSkippedCount: 0,
    totalPendingEcCount: 0, noDischargePendingCount: 0, deadPendingCount: 0,
    snapshotDupPendingCount: 0, snapshotDupAllPendingCount: 0,
    strictValidPendingEcCount: 0, validPendingEcCount: 0,
    pendingXrdCount: 0, ignoredEcCount: 0,
  };
  const folderWatchStub = {
    useEcFolderWatchStore: { getState: () => ({ root: null }), setState: () => {} },
    ecWatchUnreadSummary: async () => ({
      rootId: 1, version: 1, seenRevision: 1, total: 0, newCount: 0, updatedCount: 0,
      pendingNewCount: 0, linkedNewCount: 0, linkedUpdatedCount: 0,
      excludedOrIgnoredCount: 0, activeCount: 0,
    }),
    ecWatchSeenBatch: async () => ({ ok: true, rootId: 1, version: 1, seenRevision: 1, updated: 0 }),
    ecOverviewFolders: async () => ({ ok: true, data: null }),
  };
  const hubApiStub = {
    hubLoad: async () => ({ ok: true, data: null }),
    hubUnlinkedCount: async () => ({ ok: true, data: unlinkedStub }),
    hubInboxLoad: async () => ({ ok: true, data: null }),
  };
  const hubStoreMod = loadTs('features/hub/store.ts', {
    '../../services/hubApi': hubApiStub,
    '../echem/folderWatch': folderWatchStub,
    '../../stores': {
      useSelectionStore: { getState: () => ({}) },
      useUiStore: { getState: () => ({ showToast: () => {} }) },
    },
    './copy': copy,
  }, { localStorage: storage });
  const hubStore = hubStoreMod.useHubStore;
  const hubHook = (selector) => selector(hubStore.getState());
  hubHook.getState = () => hubStore.getState();

  let excluded = false;
  const metaFor = () => {
    const annotation = excluded ? {
      digest, starred: false, starredAt: null, excluded: true, excludeReason: '测试',
      excludedAt: '2026-12-24T00:00:00Z', restoredAt: null, excludeHistory: [],
      note: '', canonicalRelPath: null, lastRelPath: 'AlMg-10/AM10-10_0.5C_006_1.cex',
      lastFileName: 'AM10-10_0.5C_006_1.cex', lastKind: 'cex', updatedAt: '2026-12-24T00:00:00Z',
    } : null;
    return {
      rootId: 1, rootKey: 'root',
      annotationsByDigest: annotation ? { [digest]: annotation } : {},
      resolvedByFileId: {
        101: {
          fileId: 101, digest, historyDigests: [], matchedDigest: digest,
          matchSource: 'digest', annotation, customGroupId: null,
        },
      },
      groups: [], groupPrefs: {},
    };
  };
  const overviewStoreMod = loadTs('features/echem/overview/store.ts', {
    '../../../services/engine': {
      ecReplicateAnnotate: async ({ items }) => {
        for (const item of items) {
          if (item.digest === digest && typeof item.excluded === 'boolean') excluded = item.excluded;
        }
        return { ok: true, data: { updated: [] } };
      },
      ecReplicateMetaLoad: async () => ({ ok: true, data: metaFor() }),
      engineCommand: async (cmd) => cmd === 'hub.unlinked_count'
        ? { ok: true, data: unlinkedStub }
        : { ok: true, data: {} },
      ecOverviewList: async () => ({ ok: true, data: { rootId: 1, version: 1, scopeKey: '', total: 0, items: [], next: null } }),
      ecOverviewBatch: async () => ({ ok: true, data: { rootId: 1, version: 1, stale: false, items: [] } }),
      ecOverviewPrewarm: async () => null,
      ecReplicateGroupAssign: async () => ({ ok: true, data: {} }),
      ecReplicateGroupDelete: async () => ({ ok: true, data: {} }),
      ecReplicateGroupRep: async () => ({ ok: true, data: {} }),
      ecReplicateGroupSave: async () => ({ ok: true, data: {} }),
    },
    '../../hub/store': { useHubStore: hubHook },
  }, { localStorage: storage });
  const overviewStore = overviewStoreMod.useOverviewStore;
  const overviewHook = (selector) => selector(overviewStore.getState());
  overviewHook.getState = () => overviewStore.getState();

  const link = makeLink(101, { digest, changeKind: 'updated', sampleId: 1 });
  hubStore.setState({
    rootId: 1,
    rootKey: 'root',
    loaded: false,
    schemes: [{ id: 1, uuid: 'scheme-1', name: 'AlMg', color: '#007aff', note: '', sortOrder: 0, createdAt: '', updatedAt: '' }],
    samples: [{ id: 1, uuid: 'sample-1', schemeId: 1, name: 'AM10-10', formula: 'NCM', processNote: '', color: '#007aff', sortOrder: 0, createdAt: '', updatedAt: '' }],
    refs: [],
    xrdLinks: [],
    ecLinks: [link],
    resolvedEcByFileId: {
      101: {
        fileId: 101, digest, relativePath: 'AlMg-10/AM10-10_0.5C_006_1.cex', kind: 'cex',
        matchedDigest: digest, matchSource: 'digest', sampleId: 1, sampleName: 'AM10-10',
        linkId: digest, ignored: false, changeKind: 'updated', excluded: false,
      },
    },
    viewTab: 'archive',
    inbox: null,
    selectedSampleId: 1,
  });
  overviewStore.setState({
    target: { rootId: 1, scopeKey: '', scopeName: '整个总文件夹', version: 1, scopeKeys: [''], directKeys: [] },
    replicateMeta: metaFor(),
  });

  const Icon = () => null;
  const Empty = () => null;
  const schemeSidebarMod = loadTs('features/hub/SchemeSidebar.tsx', {
    './LocalLocations': { LocalLocations: () => null },
    '@radix-ui/react-popover': {
      Root: ({ children }) => React.createElement(React.Fragment, null, children),
      Trigger: ({ children, ...props }) => React.createElement('button', props, children),
      Portal: () => null,
      Content: () => null,
      Close: ({ children, ...props }) => React.createElement('button', props, children),
    },
    'lucide-react': {
      ChevronDown: Icon, ChevronRight: Icon, Link2: Icon, MoreHorizontal: Icon, Plus: Icon, X: Icon,
    },
    '../../components/controls': {
      Button: ({ children, ...props }) => React.createElement('button', props, children),
    },
    '../../i18n': i18n,
    './copy': copy,
    './performance/openHubOverview': { openHubOverview: () => {} },
    './performance/buildSamplePerformance': perf,
    './RefPickerDialog': { RefPickerDialog: Empty },
    './store': { useHubStore: hubHook },
    '../echem/overview/store': { useOverviewStore: overviewHook },
    './inbox/archiveUndo': { useArchiveUndo: () => ({ removeRef: () => {} }) },
    './inbox/CreateAndLinkDialog': { CreateAndLinkDialog: Empty, HubDialog: Empty },
    './inbox/model': { sampleDraft: () => ({}), validName: () => true },
  }, { localStorage: storage });

  const render = () => renderToStaticMarkup(React.createElement(schemeSidebarMod.SchemeSidebar));
  const initialHtml = render();
  assert.match(initialHtml, /data-sample-updated-badge="1"/);
  assert.match(initialHtml, /有更新 1/);
  assert.match(initialHtml, /更 1/);

  const annotated = await overviewStore.getState().annotateCells([{ digest, excluded: true }], 1);
  assert.equal(annotated.ok, true);
  assert.equal(hubStore.getState().ecLinks[0].excluded, true);
  const excludedHtml = render();
  assert.equal(/data-sample-updated-badge/.test(excludedHtml), false);
  assert.equal(/data-sample-new-badge/.test(excludedHtml), false);
  assert.match(excludedHtml, /有更新 0/);
  assert.equal(/更 1|更 \d/.test(excludedHtml), false);

  const restored = await overviewStore.getState().annotateCells([{ digest, excluded: false }], 1);
  assert.equal(restored.ok, true);
  assert.equal(hubStore.getState().ecLinks[0].excluded, false);
  const restoredHtml = render();
  assert.match(restoredHtml, /data-sample-updated-badge="1"/);
  assert.match(restoredHtml, /有更新 1/);
  assert.match(restoredHtml, /更 1/);
});

test('Item 28: archive page shows no out-of-scope partition, old scope copy, or scope picker while keeping per-sample filters', () => {
  const detail = readFileSync(path.join(SRC, 'features/hub/SampleDetailPane.tsx'), 'utf8');
  const recordCard = readFileSync(path.join(SRC, 'features/hub/ArchiveRecordCard.tsx'), 'utf8');
  const strip = readFileSync(path.join(SRC, 'features/hub/performance/ArchivePerformanceStrip.tsx'), 'utf8');
  const sidebar = readFileSync(path.join(SRC, 'features/hub/SchemeSidebar.tsx'), 'utf8');
  const ecSidebar = readFileSync(path.join(SRC, 'features/echem/EcFolderSidebar.tsx'), 'utf8');
  const filters = readFileSync(path.join(SRC, 'features/hub/performance/SlimFilters.tsx'), 'utf8');
  const preview = readFileSync(path.join(SRC, 'features/hub/performance/NewDataPreviewBar.tsx'), 'utf8');
  const zh = readFileSync(path.join(SRC, 'i18n/zh.ts'), 'utf8');

  // 需求一：档案页不再出现「范围外」分区/徽标，顶部速览条不再因空卡片 return null
  assert.equal(/outOfScope|p\.outside|perf\.counts\.outside|outsideOpen/.test(detail), false);
  assert.equal(/outsideLink|outsideOpen|p\.outside/.test(strip), false);
  assert.equal(/if \(cards\.length === 0 && !loading && !failed\)\s*\{\s*return null/.test(strip), false);
  // B2：与事实相反的旧范围文案彻底移除，档案速览条/详情页不再渲染会改全局范围的范围胶囊
  const OLD_SCOPE_COPY = '成绩只算选中的文件夹，档案完整保留';
  assert.equal(zh.includes(OLD_SCOPE_COPY), false);
  assert.equal(strip.includes(OLD_SCOPE_COPY), false);
  assert.equal(detail.includes(OLD_SCOPE_COPY), false);
  assert.equal(/ScopePickerPopover/.test(strip), false);
  assert.equal(/ScopePickerPopover/.test(detail), false);
  assert.equal(/p\.scope\b|archivePerformance\.scope/.test(strip), false);
  assert.equal(/p\.scope\b|archivePerformance\.scope/.test(detail), false);
  assert.match(detail, /data-archive-change-filter="true"/);
  assert.match(detail, /data-archive-filter="all"/);
  assert.match(detail, /data-archive-filter="updated"/);
  assert.match(detail, /data-archive-filter="new"/);
  assert.match(detail, /data-archive-mark-seen="true"/);
  assert.match(recordCard, /data-archive-new-chip="true"/);
  assert.match(recordCard, /data-archive-updated-chip="true"/);
  assert.match(detail, /markFilesSeen\(unreadFileItems, effectiveVersion\)/);
  assert.match(strip, /data-archive-changes-pill="true"/);
  assert.match(strip, /data-perf-updated-badge="true"/);
  assert.match(strip, /data-perf-new-badge="true"/);

  // 需求一：左侧文件夹右键只临时查看，不覆盖已保存范围
  assert.match(ecSidebar, /applyScope\(nextTarget, \{ persist: false \}\)/);
  assert.match(ecSidebar, /persistScope: false/);

  // 需求三：左侧样品列表徽标与变化筛选
  assert.match(sidebar, /data-sidebar-change-filter="true"/);
  assert.match(sidebar, /data-sidebar-filter="all"/);
  assert.match(sidebar, /data-sidebar-filter="updated"/);
  assert.match(sidebar, /data-sidebar-filter="new"/);
  assert.match(sidebar, /data-sample-new-badge=/);
  assert.match(sidebar, /data-sample-updated-badge=/);

  // 需求三：总览新数据胶囊提示拆分三类计数；未归类新文件有去收件箱按钮
  assert.match(filters, /未归类新数据 \$\{unreadSummary\?\.pendingNewCount \?\? 0\} · 已归档新加入 \$\{unreadSummary\?\.linkedNewCount \?\? 0\} · 已归档已更新 \$\{unreadSummary\?\.linkedUpdatedCount \?\? 0\}/);
  assert.match(preview, /data-newdata-go-inbox="true"/);
  assert.match(preview, /nt\.goInbox\(pendingNewCount\)/);
  assert.match(zh, /去收件箱归类/);

  // 通俗文案存在
  assert.match(zh, /本样标为已读/);
  assert.match(zh, /仅看已更新/);
  assert.match(zh, /仅看新加入/);
  assert.match(zh, /新加入/);
  assert.match(zh, /已更新/);
});

test('Item 28: inbox UI exposes folder icon, new badge, drawer chip and only-new capsule', () => {
  const card = readFileSync(path.join(SRC, 'features/hub/inbox/ClusterCard.tsx'), 'utf8');
  const drawer = readFileSync(path.join(SRC, 'features/hub/inbox/ClusterDetailDrawer.tsx'), 'utf8');
  const toolbar = readFileSync(path.join(SRC, 'features/hub/inbox/InboxToolbar.tsx'), 'utf8');
  const workspace = readFileSync(path.join(SRC, 'features/hub/inbox/InboxWorkspace.tsx'), 'utf8');
  const copy = readFileSync(path.join(SRC, 'features/hub/copy.ts'), 'utf8');

  assert.match(card, /<LocalLocations compact action="folder"/);
  assert.match(card, /data-pack-new-badge="true"/);
  assert.match(card, /HUB_COPY\.inbox\.newBadge\(p\.newCount\)/);
  assert.match(drawer, /data-drawer-new-chip="true"/);
  assert.match(drawer, /i\.state === "pending" && i\.changeKind === "new"/);
  assert.match(toolbar, /data-inbox-only-new="true"/);
  assert.match(toolbar, /HUB_COPY\.inbox\.onlyNew\(overview\.newCount \?\? 0\)/);
  assert.match(workspace, /filterPacks\(scopedAll, "all", "all", true\)/);
  assert.match(workspace, /item\.state === "pending" && item\.changeKind === "new"/);
  assert.match(copy, /仅看新加入/);
});

test('Item 28 B2: ArchivePerformanceStrip never renders the misleading old scope copy or scope picker', () => {
  const React = require('react');
  const { renderToStaticMarkup } = require('react-dom/server');
  const i18n = loadTs('i18n/zh.ts');
  const copy = loadTs('features/hub/copy.ts');
  const { ArchivePerformanceStrip } = loadTs('features/hub/performance/ArchivePerformanceStrip.tsx', {
    '../../../i18n': i18n,
    '../copy': copy,
  });
  const html = renderToStaticMarkup(React.createElement(ArchivePerformanceStrip, {
    cards: [
      { role: 'cycling', program: 'all', condition: 'cell-1.cex', lines: ['198 mAh/g'], updated: true, newlyAdded: true, fileCount: 2 },
      { role: 'rate_test', program: 'rate_test', condition: 'cell-2.cex', lines: ['0.2C'], updated: false, newlyAdded: false, fileCount: 1 },
    ],
    loading: false,
    failed: false,
    sampleNewCount: 1,
    sampleUpdatedCount: 1,
    onSelectCard: () => {},
  }));
  assert.match(html, /data-archive-performance-strip="true"/);
  assert.match(html, /data-archive-changes-pill="true"/);
  assert.equal(html.includes('成绩只算选中的文件夹，档案完整保留'), false);
  assert.equal(html.includes('成绩只算'), false);
  assert.equal(html.includes('档案完整保留'), false);
  const empty = renderToStaticMarkup(React.createElement(ArchivePerformanceStrip, {
    cards: [],
    loading: false,
    failed: false,
    onSelectCard: () => {},
  }));
  assert.match(empty, /data-archive-performance-strip="true"/);
  assert.match(empty, /暂无有效结果/);
});

test('Item 28 B4: returnFromWorkspace clears inboxOnlyNew for overview, inbox and sample hub return contexts', async () => {
  let hubState = { inboxOnlyNew: true, viewTab: 'inbox', inboxPool: 'ec', inboxState: 'pending' };
  const calls = [];
  const mockHubStore = {
    getState: () => ({
      get inboxOnlyNew() { return hubState.inboxOnlyNew; },
      get viewTab() { return hubState.viewTab; },
      setInboxOnlyNew: (v) => {
        calls.push(['setInboxOnlyNew', v]);
        hubState.inboxOnlyNew = Boolean(v) && hubState.inboxPool === 'ec' && hubState.inboxState === 'pending';
      },
      setViewTab: (t) => {
        calls.push(['setViewTab', t]);
        hubState.viewTab = t;
        hubState.inboxOnlyNew = false;
      },
      openOverview: (intent) => {
        calls.push(['openOverview', intent]);
        hubState.viewTab = 'overview';
        hubState.inboxOnlyNew = false;
      },
      openSample: (id) => {
        calls.push(['openSample', id]);
        hubState.viewTab = 'archive';
        hubState.inboxOnlyNew = false;
      },
    }),
  };
  let selState = {
    activeWorkspace: 'ec',
    workspaceReturnContext: null,
    selectHub: () => { selState.activeWorkspace = 'hub'; },
    clearWorkspaceReturnContext: () => { selState.workspaceReturnContext = null; },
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

  selState.workspaceReturnContext = { fromWorkspace: 'hub', label: '返回收件箱', hubTab: 'inbox' };
  assert.equal(returnFromWorkspace(), true);
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(hubState.inboxOnlyNew, false);
  assert.deepEqual(calls.filter(([name]) => name === 'setInboxOnlyNew').at(-1), ['setInboxOnlyNew', false]);
  assert.ok(calls.some(([name, arg]) => name === 'setViewTab' && arg === 'inbox'));

  calls.length = 0;
  hubState.inboxOnlyNew = true;
  selState.workspaceReturnContext = { fromWorkspace: 'hub', label: '返回新数据预览', hubTab: 'overview', newDataPreview: true, focusFileId: 42 };
  assert.equal(returnFromWorkspace(), true);
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(hubState.inboxOnlyNew, false);
  assert.ok(calls.some(([name, arg]) => name === 'setInboxOnlyNew' && arg === false));
  assert.ok(calls.some(([name]) => name === 'openOverview'));

  calls.length = 0;
  hubState.inboxOnlyNew = true;
  selState.workspaceReturnContext = { fromWorkspace: 'hub', label: '返回样品', hubTab: 'archive', sampleId: 3 };
  assert.equal(returnFromWorkspace(), true);
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(hubState.inboxOnlyNew, false);
  assert.ok(calls.some(([name, arg]) => name === 'openSample' && arg === 3));

  // openHubOverview also clears the one-shot onlyNew intent before entering overview.
  const { openHubOverview } = loadTs('features/hub/performance/openHubOverview.ts', {
    '../../../stores': { useSelectionStore: { getState: () => selState } },
    '../store': { useHubStore: mockHubStore },
  });
  calls.length = 0;
  hubState.inboxOnlyNew = true;
  selState.activeWorkspace = 'ec';
  openHubOverview({ entry: 'hub' });
  assert.equal(hubState.inboxOnlyNew, false);
  assert.ok(calls.some(([name, arg]) => name === 'setInboxOnlyNew' && arg === false));
  assert.ok(calls.some(([name]) => name === 'openOverview'));
  assert.equal(selState.activeWorkspace, 'hub');
});

test('Item 28 hygiene: no Object.hasOwn, no console.log, no clock-anomaly copy', () => {
  const files = [
    'features/hub/SampleDetailPane.tsx',
    'features/hub/SchemeSidebar.tsx',
    'features/hub/performance/buildSamplePerformance.ts',
    'features/hub/performance/ArchivePerformanceStrip.tsx',
    'features/hub/performance/NewDataPreviewBar.tsx',
    'features/hub/performance/SlimFilters.tsx',
    'features/hub/performance/SlimOverviewPage.tsx',
    'features/hub/inbox/ClusterCard.tsx',
    'features/hub/inbox/ClusterDetailDrawer.tsx',
    'features/hub/inbox/InboxToolbar.tsx',
    'features/hub/inbox/InboxWorkspace.tsx',
    'features/hub/inbox/model.ts',
    'features/hub/store.ts',
    'features/echem/EcFolderSidebar.tsx',
    'features/echem/folderWatch.ts',
    'services/mockHub.ts',
    'services/mockEcFolder.ts',
    'i18n/zh.ts',
  ];
  for (const rel of files) {
    const text = readFileSync(path.join(SRC, rel), 'utf8');
    assert.equal(/Object\.hasOwn\s*\(/.test(text), false, `${rel} uses Object.hasOwn`);
    assert.equal(/console\.log\s*\(/.test(text), false, `${rel} uses console.log`);
    assert.equal(text.includes('时钟异常'), false, `${rel} contains clock-anomaly copy`);
  }
});
