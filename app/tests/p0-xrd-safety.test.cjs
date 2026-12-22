const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const ts = require('typescript');

function load(file, dependencies, window) {
  const source = readFileSync(path.join(__dirname, '../src', file), 'utf8');
  const code = ts.transpileModule(source, { compilerOptions: {
    target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX,
  } }).outputText;
  const exports = {};
  new Function('exports', 'require', 'window', 'localStorage', code)(exports,
    (key) => dependencies[key] ?? require(key), window, { getItem: () => null });
  return exports;
}

function setup(respond) {
  const timers = new Map();
  let key = 0;
  const window = {
    setTimeout(fn, ms) { timers.set(++key, { fn, ms }); return key; },
    clearTimeout(id) { timers.delete(id); },
  };
  const run = (ms) => Promise.all([...timers].filter(([, timer]) => timer.ms === ms)
    .map(([id, timer]) => { timers.delete(id); return timer.fn(); }));
  const calls = [];
  const engine = load('services/engine.ts', {
    './mockEcFolder': { mockEcFolder: () => null },
    './mockHub': { mockHub: () => null },
  }, window);
  const ipc = { DISPLAY_MAX_POINTS: 5000, engineCommand: async (cmd, payload) => {
    calls.push({ cmd, payload });
    return respond?.(cmd, payload) ?? engine.engineCommand(cmd, payload);
  } };
  const stores = load('stores/index.ts', {
    '../services/engine': ipc, '../services/figure': { storedFigureFont: () => 'Arial' }, '../i18n': { t: {} },
  }, window);
  const compare = load('features/compare/xrdCompareStore.ts', {
    '../../stores': stores, '../../services/engine': ipc,
  }, window);
  const status = () => {
    const selectors = Object.fromEntries(Object.entries({ ...stores, ...compare })
      .filter(([, store]) => store.getState).map(([name, store]) => [name, (pick) => pick(store.getState())]));
    const { StatusBar } = load('components/StatusBar.tsx', {
      '../stores': selectors,
      '../features/compare/xrdCompareStore': selectors,
      '../features/hub/store': { useHubStore: (pick) => pick({ schemes: [], samples: [], unlinkedCount: { validPendingEcCount: 0 } }) },
      '../features/hub/copy': { HUB_COPY: { statusBar: () => '' } },
      '../services/coords': {},
      '../i18n': { t: { status: { points: String, saved: '已保存', unsaved: '未保存' } } },
    }, window);
    return JSON.stringify(StatusBar().props.children);
  };
  return { run, calls, status, command: engine.engineCommand, single: stores.useAnalysisStore.getState,
    compare: compare.useXrdCompareStore.getState, defaults: stores.DEFAULT_PIPELINE };
}

const invalid = { enabled: true, x_min: 12, x_max: 12.02 };
const read = async (command, dataset_id) => (await command('analysis.state', { dataset_id })).data;

for (const phase of ['quick', 'full', 'switch', 'ipc']) {
  test(`X02 ${phase} failed preview blocks every flush and restores the saved spectrum`, async () => {
    const { calls, single, run, status, command } = setup((cmd, payload) => {
      if (cmd !== 'analysis.preview' || !payload.pipeline.crop.enabled) return;
      if (phase === 'ipc') throw Error('预览通信失败');
      if (phase === 'full' && !payload.compute_peak_metrics) {
        return { ok: true, data: { curve: { x: [10, 12], pointCount: 2 }, peaks: [] } };
      }
    });
    await command('peaks.detect', { dataset_id: 1 });
    await single().loadDataset(1);
    single().patchPipeline({ crop: invalid });
    if (phase !== 'switch') {
      await run(30);
      await run(300);
      assert.equal(single().status, 'unsaved');
      assert.match(status(), /未保存/);
      assert.doesNotMatch(status(), /已保存/);
      assert.equal(await single().flushEdits(), false);
      await single().detectPeaks();
    }
    await single().loadDataset(2);
    assert.equal(single().status, 'idle');
    await single().loadDataset(1);
    assert.deepEqual(single().pipeline.crop, invalid);
    assert.equal(single().peaksDirty, false);
    assert.equal(single().status, 'unsaved');
    assert.match(status(), /裁剪|预览通信失败/);
    assert.equal(await single().flushEdits(), false);
    assert.ok(!calls.some(({ cmd }) => ['peaks.detect', 'analysis.commit'].includes(cmd)));
    const saved = await read(command, 1);
    assert.deepEqual(saved.pipeline, {});
    assert.equal(saved.peaksStored, true);
    if (phase === 'full') {
      await single().discardFailedEdit();
      assert.equal(single().pipeline.crop.enabled, false);
      assert.equal(single().status, 'idle');
      assert.equal(single().peaksDirty, false);
      assert.ok(!calls.some(({ cmd }) => cmd === 'analysis.commit'));
      return;
    }
    single().patchPipeline({ crop: { ...invalid, enabled: false } });
    await run(300);
    assert.equal(single().status, 'idle');
    assert.equal(single().editError, null);
    assert.equal(calls.filter(({ cmd }) => cmd === 'analysis.commit').length, 1);
  });
}

test('X02 an in-flight failed preview cannot be bypassed by switching immediately', async () => {
  let finish;
  const { calls, single, run } = setup((cmd) => {
    if (cmd === 'analysis.preview') return new Promise((resolve) => { finish = resolve; });
  });
  await single().loadDataset(1);
  single().patchPipeline({ crop: invalid });
  const pending = run(30);
  const next = single().loadDataset(2);
  finish({ ok: false, error: '网格太短' });
  await Promise.all([pending, next]);
  assert.ok(!calls.some(({ cmd }) => cmd === 'analysis.commit'));
  assert.equal(single().loadedDatasetId, 2);
  assert.equal(single().editError, null);
});

const pipelines = [1, 2, 3, 4].map((id) => ({
  crop: { enabled: true, x_min: 10 + id, x_max: 30 + id },
  peaks: { min_height_pct: id * 5 },
  background: { iterations: id + 5, order: id },
  smoothing: { enabled: id === 2, window_length: 9 },
}));

async function seed({ command, compare }) {
  for (const [i, pipeline] of pipelines.entries()) {
    const result = await command('analysis.commit', { dataset_id: i + 1, pipeline });
    assert.ok(result.ok, result.error);
    await compare().addDataset(i + 1);
  }
}

test('X03 unified preview keeps native crops and saves a single panel patch to visible successful items only', async () => {
  const env = setup((cmd, p) => {
    if (cmd === 'analysis.preview' && p.dataset_id === 4) return { ok: false, error: '预览失败' };
  });
  const { command, compare, calls, run, defaults } = env;
  await seed(env);
  compare().updateItem(3, { visible: false });
  compare().patchUnifiedPipeline({ background: { ...defaults.background, enabled: true },
    peaks: { min_height_pct: 99 }, crop: invalid });
  await compare().commitAllPipelines();
  assert.ok(!calls.some(({ cmd }) => cmd === 'analysis.commit_preprocessing'));
  await run(80);
  for (const { payload: p } of calls.filter(({ cmd }) => cmd === 'analysis.preview')) {
    const base = pipelines[p.dataset_id - 1];
    assert.deepEqual(p.pipeline.crop, base.crop);
    assert.equal(p.pipeline.peaks.min_height_pct, base.peaks.min_height_pct);
    assert.equal(p.pipeline.background.iterations, base.background.iterations);
    assert.equal(p.pipeline.smoothing.enabled, base.smoothing.enabled);
  }
  await compare().commitAllPipelines();
  const writes = calls.filter(({ cmd }) => cmd.startsWith('analysis.commit'));
  assert.equal(writes.length, 1);
  assert.equal(writes[0].cmd, 'analysis.commit_preprocessing');
  assert.deepEqual(writes[0].payload.items.map((it) => it.dataset_id), [1, 2]);
  for (const { patch } of writes[0].payload.items) {
    assert.deepEqual(patch, { background: { enabled: true, method: 'asls', smoothness: 1e5, asymmetry: 0.01 } });
  }
  for (const [i, old] of pipelines.entries()) {
    const expected = structuredClone(old);
    if (i < 2) Object.assign(expected.background, writes[0].payload.items[i].patch.background);
    assert.deepEqual((await read(command, i + 1)).pipeline, expected);
  }
});

test('X03 individual copy keeps each target crop and peak settings, including when modes switch', async () => {
  const env = setup();
  const { compare, calls, run, command } = env;
  await seed(env);
  compare().patchUnifiedPipeline({ smoothing: { enabled: true, window_length: 99 } });
  compare().setProcessingMode('individual');
  await compare().refreshAll();
  await run(80);
  compare().copyItemPipelineToAll(2);
  await compare().refreshAll();
  await compare().commitAllPipelines();
  const writes = calls.filter(({ cmd }) => cmd === 'analysis.commit_preprocessing');
  assert.equal(writes.length, 1);
  for (const { dataset_id, patch } of writes[0].payload.items) {
    assert.deepEqual(patch, { smoothing: { enabled: true, window_length: 9, polyorder: 2 } });
    const saved = await read(command, dataset_id);
    assert.deepEqual(saved.pipeline.peaks, pipelines[dataset_id - 1].peaks);
    assert.deepEqual(saved.pipeline.crop, pipelines[dataset_id - 1].crop);
  }
});

test('X02/X03 mock refuses cropped SG overflow and rolls back the entire batch', async () => {
  const { command } = setup();
  const short = { crop: { enabled: true, x_min: 10, x_max: 10.8 } };
  const patch = { smoothing: { enabled: true, window_length: 7 } };
  assert.ok((await command('analysis.commit', { dataset_id: 2, pipeline: short })).ok);
  const bad = { ...short, ...patch };
  for (const cmd of ['analysis.preview', 'analysis.commit', 'processing.commit']) {
    assert.equal((await command(cmd, { dataset_id: 1, pipeline: bad })).ok, false);
  }
  const preset = await command('presets.save', { name: 'invalid', pipeline: bad });
  assert.equal((await command('presets.apply', { preset_id: preset.data.presetId, dataset_ids: [1] })).ok, false);
  for (const second of [patch, { crop: invalid }, { peaks: { min_height_pct: 5 } }]) {
    const result = await command('analysis.commit_preprocessing', { items: [
      { dataset_id: 1, patch }, { dataset_id: 2, patch: second },
    ] });
    assert.equal(result.ok, false);
    assert.deepEqual((await read(command, 1)).pipeline, {});
    assert.deepEqual((await read(command, 2)).pipeline, short);
  }
});
