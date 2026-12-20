const assert = require('node:assert/strict');
const test = require('node:test');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const ts = require('typescript');

function load(relative, { ResizeObserver, imports = {} } = {}) {
  const { outputText } = ts.transpileModule(readFileSync(join(__dirname, '../src/features', relative), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const exports = {};
  const resolve = (name) => imports[name] ?? require(name);
  new Function('exports', 'require', 'ResizeObserver', outputText)(exports, resolve, ResizeObserver);
  return exports;
}

const { DocumentCache, invalidateCexCache, plotCache, overviewCache, pageCache } = load('echem/cex/cache.ts');
const { MAX_MOUNTED_EC_TABS, rememberDocument, samePath, syncTabs, keepOpen, refreshSources } = load('echem/tabs.ts');

test('cache promotes reads and overwrites, evicts the oldest and invalidates by exact document id', () => {
  const cache = new DocumentCache(2);
  cache.set('a', 'a:1', 1);
  cache.set('ab', 'ab:1', 2);
  assert.equal(cache.get('a:1'), 1);
  cache.set('a', 'a:2', 3);
  assert.equal(cache.get('ab:1'), undefined);
  cache.set('a', 'a:1', 4);
  cache.set('ab', 'ab:1', 5);
  assert.equal(cache.get('a:1'), 4);
  assert.equal(cache.get('a:2'), undefined);
  cache.invalidateDoc('a');
  assert.equal(cache.get('a:1'), undefined);
  assert.equal(cache.get('ab:1'), 5);
});

test('close clears all frontend caches, including pending requests without poisoning a retry', async () => {
  for (const cache of [plotCache, overviewCache, pageCache]) {
    cache.set('a', 'a:cached', []);
    let finish;
    const pending = cache.load('a', 'a:query', () => new Promise(resolve => { finish = resolve; }));
    assert.equal(cache.load('a', 'a:query', () => assert.fail()), pending);
    invalidateCexCache('a');
    assert.equal(cache.get('a:cached'), undefined);
    await cache.load('a', 'a:query', async () => ['fresh']);
    finish(['old']);
    await pending;
    assert.deepEqual(await cache.load('a', 'a:query', () => assert.fail()), ['fresh']);
    await assert.rejects(cache.load('a', 'a:retry', async () => { throw new Error('read'); }));
    assert.deepEqual(await cache.load('a', 'a:retry', async () => []), []);
    invalidateCexCache('a');
  }
});

test('CEX and CHI share eight mounts, comparison preserves LRU and closed tools are forgotten', () => {
  assert.equal(MAX_MOUNTED_EC_TABS, 8);
  const open = new Set(['a', 'b', 'chi', 'd', 'e', 'f', 'g', 'h', 'i']);
  let memory = { mounted: [], views: { a: 'dqdv', b: 'gitt' } };
  for (const id of [...open].slice(0, 8)) memory = syncTabs(memory, open, id);
  memory = syncTabs(memory, open, 'a');
  assert.equal(syncTabs(memory, open, null), memory);
  assert.equal(syncTabs(memory, open, 'a'), memory);
  memory = syncTabs(memory, open, 'i');
  assert.deepEqual(memory.mounted, ['chi', 'd', 'e', 'f', 'g', 'h', 'a', 'i']);
  assert.equal(memory.views.b, 'gitt');
  open.delete('b'); // evicted
  open.delete('a'); // mounted
  memory = syncTabs(memory, open, 'i');
  assert.deepEqual(memory.views, {});
  assert.deepEqual(memory.mounted, ['chi', 'd', 'e', 'f', 'g', 'h', 'i']);
});

test('same id and reloaded Windows paths replace the original slot and only retire obsolete ids', () => {
  const a = { id: 'a', path: 'D:/Files/A.cex' };
  const b = { id: 'b', path: 'D:/Files/b.cex' };
  const renamed = { ...a, name: 'renamed' };
  const reloaded = { id: 'c', path: 'd:\\files\\a.cex' };
  const docs = [a, b];
  assert.deepEqual(rememberDocument(docs, 'a', renamed), {
    documents: [renamed, b], active: 'a', replacedId: undefined,
  });
  assert.deepEqual(rememberDocument(docs, 'a', reloaded), {
    documents: [reloaded, b], active: 'c', replacedId: 'a',
  });
  assert.equal(rememberDocument(docs, 'b', reloaded).active, 'b');
  assert.deepEqual(rememberDocument([a], 'a', b).documents, docs);
  assert.deepEqual(docs, [a, b]);
});

for (const kind of ['cex', 'chi']) {
  test(kind + ' session reload releases the replaced backend document exactly once and selects the new id', async () => {
    const ids = ['a', 'b', 'a', 'c'];
    const closed = [];
    const selection = { cexActive: true, ecDocKind: kind, selectCex() {}, selectChi() {} };
    const command = async (name, { id, path }) => {
      if (name === 'close') closed.push(id);
      else return { id: ids.shift(), path };
    };
    const session = load('echem/' + kind + '/session.ts', { imports: {
      '../tabs': { rememberDocument, samePath },
      '../../../stores': { useSelectionStore: { getState: () => selection } },
      '../../../stores/loadingToast': { beginLoadingToast: () => ({ id: 1, update() {}, finish() {} }) },
      './model': { cexCommand: command, chiCommand: command },
      './cache': { invalidateCexCache },
      '../chi/session': {},
      '../cex/session': {},
    } });
    const store = session.useCexSession ?? session.useChiSession;
    const open = session.openCexFiles ?? session.openChiFiles;
    await open(['first', 'second']);
    await open(['first']);
    assert.deepEqual(closed, []);
    assert.deepEqual(store.getState().documents.map(d => d.id), ['a', 'b']);
    if (kind === 'cex') pageCache.set('a', 'a:page', []);
    await open(['first']);
    assert.deepEqual(closed, ['a']);
    assert.equal(pageCache.get('a:page'), undefined);
    assert.equal(store.getState().active, 'c');
    assert.equal(store.getState().pending, 0);
    assert.deepEqual(store.getState().documents.map(d => d.id), ['c', 'b']);
    store.getState().close('c');
    assert.deepEqual(closed, ['a', 'c']);
    assert.equal(store.getState().active, 'b');
  });
}

test('kept analysis views drop closed sources and refer to the latest mass without copying curves', () => {
  const a = { id: 'a', path: 'a', massMg: 1 };
  const b = { id: 'b', path: 'b' };
  const rows = [{ doc: a, result: [1] }, { doc: b, result: [2] }];
  const docs = new Map([['a', a], ['b', b]]);
  assert.equal(refreshSources(rows, docs), rows);
  docs.delete('b');
  docs.set('a', { ...a, massMg: 2 });
  const updated = refreshSources(rows, docs);
  assert.equal(updated.length, 1);
  assert.equal(updated[0].doc.massMg, 2);
  assert.equal(updated[0].result, rows[0].result);
  assert.deepEqual(keepOpen({ a: '1', b: '2' }, new Set(docs.keys())), { a: '1' });
});

test('chart resize skips hidden and unchanged rounded bounds, including after a tab switch', () => {
  class Observer {
    constructor(fn) { this.emit = (width, height) => fn([{ contentRect: { width, height } }]); }
  }
  const { chartResizeObserver } = load('plot/chartLifecycle.ts', { ResizeObserver: Observer });
  const sizes = [];
  const observer = chartResizeObserver((...size) => sizes.push(size));
  observer.emit(0, 50);
  observer.emit(100.3, 50.7);
  observer.emit(100, 0);
  observer.emit(0, 0);
  observer.emit(100.4, 51);
  observer.emit(101, 51);
  assert.deepEqual(sizes, [[100, 51], [101, 51]]);
});
