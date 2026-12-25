const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const ts = require("typescript");
const React = require("react");
const { renderToStaticMarkup } = require("react-dom/server");

const srcRoot = path.join(__dirname, "../src");

function createLoader() {
  const cache = new Map();
  function load(relPath, overrides = {}) {
    const absPath = path.resolve(srcRoot, relPath);
    if (Object.prototype.hasOwnProperty.call(overrides, relPath)) return overrides[relPath];
    if (cache.has(absPath)) return cache.get(absPath).exports;

    const candidates = [absPath, `${absPath}.ts`, `${absPath}.tsx`];
    let resolved = null;
    for (const c of candidates) {
      try {
        readFileSync(c, "utf8");
        resolved = c;
        break;
      } catch {
        /* try next */
      }
    }
    if (!resolved) return require(relPath);

    const source = readFileSync(resolved, "utf8");
    if (resolved.endsWith(".json")) {
      const parsed = JSON.parse(source);
      cache.set(absPath, { exports: parsed });
      return parsed;
    }
    const compiled = ts.transpileModule(source, {
      fileName: resolved,
      compilerOptions: {
        target: ts.ScriptTarget.ES2020,
        module: ts.ModuleKind.CommonJS,
        jsx: ts.JsxEmit.ReactJSX,
        esModuleInterop: true,
      },
    }).outputText;

    const mod = { exports: {} };
    cache.set(absPath, mod);
    const run = new Function("require", "exports", "module", compiled);
    run(
      (name) => {
        if (Object.prototype.hasOwnProperty.call(overrides, name)) return overrides[name];
        if (name.startsWith(".")) {
          const nextRel = path.relative(srcRoot, path.resolve(path.dirname(resolved), name));
          return load(nextRel, overrides);
        }
        return require(name);
      },
      mod.exports,
      mod,
    );
    return mod.exports;
  }
  return { load };
}

test("CapsuleIsland, Divider, Segment and CapsuleButton expose tones and accessibility attributes", () => {
  const { load } = createLoader();
  const { CapsuleIsland, CapsuleDivider, CapsuleSegment, CapsuleButton } = load(
    "components/CapsuleIsland.tsx",
  );

  const glassHtml = renderToStaticMarkup(
    React.createElement(
      CapsuleIsland,
      { tone: "glass", size: "sm", interactive: true },
      React.createElement(
        CapsuleSegment,
        { tone: "glass" },
        React.createElement(CapsuleButton, { active: true }, "收件箱"),
        React.createElement(CapsuleButton, { active: false }, "档案"),
      ),
      React.createElement(CapsuleDivider, { tone: "glass" }),
      React.createElement(CapsuleButton, { primary: true, circle: true, "aria-label": "新增" }, "+"),
    ),
  );

  assert.match(glassHtml, /data-capsule-tone="glass"/);
  assert.match(glassHtml, /data-capsule-size="sm"/);
  assert.match(glassHtml, /capsule-glass/);
  assert.match(glassHtml, /aria-pressed="true"/);
  assert.match(glassHtml, /aria-pressed="false"/);
  assert.match(glassHtml, /aria-hidden="true"/);
  assert.match(glassHtml, /focus-visible:outline-2/);
  assert.match(glassHtml, /type="button"/);

  const darkHtml = renderToStaticMarkup(
    React.createElement(
      CapsuleIsland,
      { tone: "dark", size: "md" },
      React.createElement(CapsuleButton, { tone: "dark", accent: true }, "归入"),
    ),
  );
  assert.match(darkHtml, /capsule-glass-dark/);
  assert.match(darkHtml, /data-capsule-size="md"/);

  const successHtml = renderToStaticMarkup(
    React.createElement(
      CapsuleIsland,
      { tone: "success", size: "md", role: "status" },
      React.createElement(CapsuleButton, { tone: "success", primary: true }, "撤销"),
    ),
  );
  assert.match(successHtml, /capsule-glass-success/);
  assert.match(successHtml, /role="status"/);
});

test("FloatingCapsuleDock handles open state, alignment, offset, zIndex and pointer-events", () => {
  const { load } = createLoader();
  const { FloatingCapsuleDock } = load("components/FloatingCapsuleDock.tsx");

  const closedHtml = renderToStaticMarkup(
    React.createElement(FloatingCapsuleDock, { open: false }, "hidden"),
  );
  assert.equal(closedHtml, "");

  const bottomHtml = renderToStaticMarkup(
    React.createElement(
      FloatingCapsuleDock,
      {
        position: "bottom",
        align: "center",
        offsetPx: 14,
        zIndex: 42,
        safeInsetClassName: "px-5",
      },
      React.createElement("span", null, "island"),
    ),
  );
  assert.match(bottomHtml, /data-floating-dock="bottom"/);
  assert.match(bottomHtml, /data-floating-dock-align="center"/);
  assert.match(bottomHtml, /pointer-events-none/);
  assert.match(bottomHtml, /pointer-events-auto/);
  assert.match(bottomHtml, /justify-center/);
  assert.match(bottomHtml, /px-5/);
  assert.match(bottomHtml, /bottom:14px/);
  assert.match(bottomHtml, /z-index:42/);
  assert.match(bottomHtml, /capsule-dock-enter-bottom/);

  const topHtml = renderToStaticMarkup(
    React.createElement(
      FloatingCapsuleDock,
      { position: "top", align: "between", offsetPx: 10 },
      React.createElement("span", null, "left"),
      React.createElement("span", null, "right"),
    ),
  );
  assert.match(topHtml, /data-floating-dock="top"/);
  assert.match(topHtml, /justify-between/);
  assert.match(topHtml, /top:10px/);
  assert.match(topHtml, /capsule-dock-enter-top/);
});

test("Toast suppression helpers deduplicate cleanly without swallowing unrelated errors", () => {
  const { load } = createLoader();
  const toastMod = load("components/Toast.tsx", {
    "../stores": { useUiStore: () => null },
    "../stores/loadingToast": { useLoadingToastStore: () => null },
  });

  const {
    suppressGlobalToast,
    clearGlobalToastSuppression,
    isGlobalToastSuppressed,
    shouldRenderGlobalToast,
  } = toastMod;

  const successToast = { kind: "success", text: "已归入 2 份到「A」" };
  const errorToast = { kind: "error", text: "数据库写入失败" };

  assert.equal(isGlobalToastSuppressed(successToast), false);
  assert.equal(shouldRenderGlobalToast(successToast), true);
  assert.equal(shouldRenderGlobalToast(successToast, { silent: true }), false);

  // Default suppression hides success toasts while keeping errors visible
  const release = suppressGlobalToast("hub-dock");
  assert.equal(shouldRenderGlobalToast(successToast), false);
  assert.equal(shouldRenderGlobalToast(errorToast), true);
  release();
  assert.equal(shouldRenderGlobalToast(successToast), true);

  // Targeted text matcher suppresses only matching feedback (including error)
  suppressGlobalToast("hub-dock-exact", {
    kinds: ["success", "error"],
    matchText: (text) => text === errorToast.text,
  });
  assert.equal(shouldRenderGlobalToast(errorToast), false);
  assert.equal(shouldRenderGlobalToast({ kind: "error", text: "其他错误" }), true);
  clearGlobalToastSuppression("hub-dock-exact");
  assert.equal(shouldRenderGlobalToast(errorToast), true);
});

test("StatusBar prevents clipping with nowrap left labels and truncating right text", () => {
  const { load } = createLoader();
  const { StatusBar } = load("components/StatusBar.tsx", {
    "../stores": {
      useAnalysisStore: (sel) => sel({ curve: null, status: "idle", editError: null, peaksDirty: false }),
      usePlotStore: (sel) => sel({ crosshair: false, cursor: null, xView: "two_theta" }),
      useSelectionStore: (sel) =>
        sel({ activeWorkspace: "hub", cexActive: false, xrdCompareActive: false, ecDocKind: "cex" }),
    },
    "../features/compare/xrdCompareStore": {
      useXrdCompareStore: (sel) => sel({ items: [], mode: "overlay" }),
    },
    "../features/hub/store": {
      useHubStore: (sel) =>
        sel({
          viewTab: "inbox",
          selectedItemKeys: ["ec:1", "ec:2"],
          undoStack: [{ id: "u1", message: "已将很长很长的一批文件归入样品测试名" }],
          undoLatest: () => {},
        }),
    },
    "../services/coords": { formatAxisReadout: () => "20.00°" },
    "../i18n": {
      t: {
        workspace: { xrd: "XRD", xrdCompare: "对比" },
        status: {
          pointsDisplay: (a, b) => `${a}/${b}`,
          points: (a) => a,
          peaksDirty: "未固化",
          saved: "已保存",
          saving: "保存中",
          unsaved: "未保存",
          computing: "计算中",
        },
      },
    },
  });

  const html = renderToStaticMarkup(React.createElement(StatusBar));
  assert.match(html, /height:var\(--statusbar-h\)/);
  assert.match(html, /shrink-0 whitespace-nowrap/);
  assert.match(html, /min-w-0 truncate/);
  assert.match(html, /已选 2 份/);
  assert.match(html, /撤销/);
});

test("globals.css defines capsule utility classes, fallback, reduced motion and zero Object.hasOwn", () => {
  const css = readFileSync(path.join(srcRoot, "styles/globals.css"), "utf8");
  for (const cls of [
    ".capsule-glass",
    ".capsule-glass-dark",
    ".capsule-glass-success",
    ".capsule-popover",
    ".capsule-fade-top",
    ".capsule-fade-bottom",
    "@supports not",
    "prefers-reduced-motion: reduce",
  ]) {
    assert.ok(css.includes(cls), `globals.css missing ${cls}`);
  }

  for (const rel of [
    "components/CapsuleIsland.tsx",
    "components/FloatingCapsuleDock.tsx",
    "components/Toast.tsx",
    "components/StatusBar.tsx",
    "App.tsx",
    "features/hub/store.ts",
  ]) {
    const content = readFileSync(path.join(srcRoot, rel), "utf8");
    assert.equal(content.includes("Object.hasOwn"), false, `${rel} must not use Object.hasOwn`);
  }
});
