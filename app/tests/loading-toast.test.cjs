const assert = require('node:assert/strict');
const test = require('node:test');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const ts = require('typescript');

function loadTs(relative) {
  const { outputText } = ts.transpileModule(
    readFileSync(join(__dirname, '../src', relative), 'utf8'),
    { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } },
  );
  const exports = {};
  new Function('exports', 'require', outputText)(exports, require);
  return exports;
}

function createFakeScheduler() {
  let now = 0;
  let nextHandle = 1;
  const timers = new Map();
  return {
    scheduler: {
      setTimeout(cb, ms) {
        const handle = nextHandle++;
        timers.set(handle, { cb, at: now + ms });
        return handle;
      },
      clearTimeout(handle) {
        timers.delete(handle);
      },
      now: () => now,
    },
    advance(ms) {
      const target = now + ms;
      while (true) {
        const due = [...timers.entries()]
          .filter(([, entry]) => entry.at <= target)
          .sort((a, b) => a[1].at - b[1].at)[0];
        if (!due) break;
        const [handle, entry] = due;
        timers.delete(handle);
        now = entry.at;
        entry.cb();
      }
      now = target;
    },
    pendingTimers: () => timers.size,
  };
}

const { createLoadingToastStore, LOADING_TOAST_DELAY_MS } = loadTs('stores/loadingToast.ts');

test('loading toast stays silent for fast tasks under 150ms and avoids flicker', () => {
  const fake = createFakeScheduler();
  const store = createLoadingToastStore(fake.scheduler, LOADING_TOAST_DELAY_MS);

  const id = store.getState().start('正在打开 A01.cex…', '读取数据');
  assert.equal(store.getState().visible, false);
  assert.equal(store.getState().tasks.length, 1);

  fake.advance(149);
  assert.equal(store.getState().visible, false);

  store.getState().finish(id);
  assert.equal(store.getState().visible, false);
  assert.equal(store.getState().tasks.length, 0);
  assert.equal(fake.pendingTimers(), 0);

  // Even after original deadline elapses, toast must never flash open
  fake.advance(50);
  assert.equal(store.getState().visible, false);
});

test('loading toast reveals at 150ms and manages concurrent task IDs independently', () => {
  const fake = createFakeScheduler();
  const store = createLoadingToastStore(fake.scheduler, LOADING_TOAST_DELAY_MS);

  const a = store.getState().start('正在打开 A.cex…', '文件 A');
  fake.advance(100);
  const b = store.getState().start('正在打开 B.cex…', '文件 B');
  assert.equal(store.getState().visible, false);

  fake.advance(50); // total 150ms since task A started
  assert.equal(store.getState().visible, true);
  assert.equal(store.getState().tasks.length, 2);

  // Update task A subtitle without affecting task B
  store.getState().update(a, { subtitle: '文件 A · 第 2 阶段' });
  assert.equal(store.getState().tasks.find((t) => t.id === a).subtitle, '文件 A · 第 2 阶段');
  assert.equal(store.getState().tasks.find((t) => t.id === b).subtitle, '文件 B');

  // Finishing task A keeps toast visible for task B
  store.getState().finish(a);
  assert.equal(store.getState().visible, true);
  assert.deepEqual(store.getState().tasks.map((t) => t.id), [b]);

  // Finishing non-existent or already-finished ID is a safe no-op
  store.getState().finish(a);
  assert.equal(store.getState().visible, true);

  // Finishing task B immediately hides the toast
  store.getState().finish(b);
  assert.equal(store.getState().visible, false);
  assert.equal(store.getState().tasks.length, 0);
});

test('loading toast clear removes all tasks and cancels pending timer', () => {
  const fake = createFakeScheduler();
  const store = createLoadingToastStore(fake.scheduler, LOADING_TOAST_DELAY_MS);

  store.getState().start('任务 1');
  store.getState().start('任务 2');
  store.getState().clear();
  assert.equal(store.getState().visible, false);
  assert.equal(store.getState().tasks.length, 0);
  assert.equal(fake.pendingTimers(), 0);
});
