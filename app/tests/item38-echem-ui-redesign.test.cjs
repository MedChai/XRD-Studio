/** Item 38 前端回归测试：共享工作区状态、三层渐进披露架构、防卡顿轴步长守卫、主人三项定案与代码卫生检查。 */

const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const ts = require("typescript");

function loadTs(relPath, customDeps = {}, globals = {}) {
  const abs = path.resolve(__dirname, "../src", relPath);
  const source = readFileSync(abs, "utf8");
  const { outputText } = ts.transpileModule(source, {
    fileName: abs,
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  });
  const exports = {};
  const customRequire = (spec) => {
    if (Object.prototype.hasOwnProperty.call(customDeps, spec)) return customDeps[spec];
    if (spec.startsWith(".")) {
      const target = path.resolve(path.dirname(abs), spec);
      const withExt = target.endsWith(".ts") ? target : `${target}.ts`;
      const rel = path.relative(path.resolve(__dirname, "../src"), withExt).replace(/\\/g, "/");
      return loadTs(rel, customDeps);
    }
    return require(spec);
  };
  new Function("require", "exports", ...Object.keys(globals), outputText)(customRequire, exports, ...Object.values(globals));
  return exports;
}

const plotStyle = loadTs("features/echem/plotStyle.ts");
const workspaceStoreMod = loadTs("features/echem/cex/workspaceStore.ts");
const vqMetricsMod = loadTs("features/echem/cex/vqMetrics.ts");
const dqdvMod = loadTs("features/echem/cex/dqdv.ts", {
  "./model": { cexCommand: async () => ({}), errorText: String },
});
const pubLabelsMod = loadTs("features/plot/publicationLabels.ts");

test("R3: real ECharts keeps series on matching grids across simultaneous paper, CE, retention and theme changes", () => {
  // 只模拟挂载和换肤。直接执行 EcLineChart 的两轮 setOption，保留同一个真实 ECharts 实例。
  const chart = require("echarts").init(null, null, { renderer: "svg", ssr: true, width: 900, height: 600 });
  const refs = [];
  const pending = [];
  let refIndex = 0;
  let mounted = false;
  let theme = "light";
  const { EcLineChart } = loadTs("features/echem/EcLineChart.tsx", {
    react: {
      useRef: (value) => refs[refIndex++] ??= { current: value },
      useState: (value) => [value, () => {}],
      useEffect: (effect, deps) => { if (!mounted || deps.length) pending.push(effect); },
    },
    echarts: { init: () => chart },
    "../plot/chartLifecycle": {
      useChartTheme: () => theme, chartInitOptions: () => ({}), chartResizeObserver: () => ({ observe() {} }),
    },
    "../../i18n": { t: { ecPlot: { compare: { metrics: { retention: "容量保持率" } } } } },
    "../plot/publication": {}, "../../stores": {}, "../../services/exports": {}, "./EcExportDialog": {},
  }, { document: { documentElement: {} }, getComputedStyle: () => ({ getPropertyValue: () => "black" }) });
  function render(paper, ce, retention) {
    theme = theme === "light" ? "dark" : "light";
    refIndex = 0;
    const series = [{ name: "capacity", data: [[1, 205], [2, 200]] }];
    if (ce) series.push({ name: "CE", ce: true, yAxisIndex: 1, data: [[1, 86.5], [2, 99.4]] });
    if (retention) series.push({ name: "retention", yAxisIndex: 1, data: [[1, 100], [2, 89.37]] });
    const tree = EcLineChart({
      xName: "cycle", y1Name: "capacity", y2Name: ce || retention ? "%" : undefined,
      mode: "scatter", paperPreview: paper, paperTopCeBand: ce, series,
    });
    tree.props.children[0].props.ref.current = {};
    for (const effect of pending.splice(0)) effect();
    mounted = true;
    const option = chart.getOption();
    const split = paper && ce;
    assert.equal(option.grid.length, split ? 2 : 1);
    assert.equal(option.xAxis.length, option.grid.length);
    assert.equal(option.yAxis.length, split && retention ? 3 : ce || retention ? 2 : 1);
    assert.equal(option.series.length, series.length);
    for (const line of option.series) {
      const grid = line.name === "CE" && split ? 1 : 0;
      assert.equal(option.xAxis[line.xAxisIndex].gridIndex ?? 0, grid);
      assert.equal(option.yAxis[line.yAxisIndex].gridIndex ?? 0, grid);
    }
    if (split) {
      const axis = (i) => chart.getModel().getComponent("yAxis", i).axis.scale;
      const [lower, upper] = axis(retention ? 2 : 1).getExtent();
      assert.ok(lower < 86.5 && upper > 100);
      assert.equal(lower, Number(lower.toFixed(1)));
      assert.ok(!chart.renderToSVGString().includes("85.468"));
      if (retention) {
        assert.ok(axis(1).getExtent()[1] > 100);
        assert.ok(axis(1).getTicks().some((tick) => tick.value === 100));
      }
    }
  }
  try {
    for (let repeat = 0; repeat < 3; repeat++) {
      render(false, true, false);
      render(true, true, false);
      render(true, true, true);
      render(true, true, false);
      render(false, true, true);
      render(true, true, true);
      render(true, false, true);
      render(true, false, false);
      render(false, false, false);
    }
    chart.dispatchAction({ type: "dataZoom", dataZoomIndex: 0, start: 15, end: 85 });
    render(false, false, false);
    assert.equal(chart.getOption().dataZoom[0].start, 15);
  } finally {
    chart.dispose();
  }
});

test("safeAxisInterval guards against >200 ticks ECharts freeze while preserving valid step intervals", () => {
  assert.equal(plotStyle.MAX_AXIS_TICKS, 200);
  // 0.001 step over 0..5 -> 5000 ticks -> guarded to undefined
  assert.equal(plotStyle.safeAxisInterval(0.001, 0, 5), undefined);
  // 0.5 step over 2.5..4.5 -> 4 ticks -> allowed
  assert.equal(plotStyle.safeAxisInterval(0.5, 2.5, 4.5), 0.5);
  // 0 or negative or NaN -> undefined
  assert.equal(plotStyle.safeAxisInterval(0, 0, 10), undefined);
  assert.equal(plotStyle.safeAxisInterval(-1, 0, 10), undefined);
  assert.equal(plotStyle.safeAxisInterval(undefined, 0, 10), undefined);

  const st = plotStyle.createDefaultPlotStyle({ xMin: "0", xMax: "100", xStep: "0.1" });
  const resolved = plotStyle.resolvePlotAxisRanges(st);
  // 100 / 0.1 = 1000 > 200 -> automatically suppressed
  assert.equal(resolved.xInterval, undefined);
});

test("useEcWorkspaceStore honors Owner decisions & whitelist isolation across views", () => {
  const store = workspaceStoreMod.useEcWorkspaceStore;
  const init = store.getState();

  // 主人拍板定案 #1 & #3 + L3 默认收起
  assert.equal(init.activeView, "vq");
  assert.equal(init.inspectorOpen, false);
  assert.equal(init.dataSheetOpen, false);
  assert.equal(init.paperViewMode, false);
  assert.deepEqual(init.checkedIds, []);

  // 显式外部对比白名单
  init.applyExternalCompare(["cex-2", "cex-5"], "cycle");
  assert.deepEqual(store.getState().checkedIds, ["cex-2", "cex-5"]);
  assert.equal(store.getState().activeView, "cycle");
  assert.equal(store.getState().vqScope, "multi");

  // 外部 compare(null) 绝不自动全选
  init.applyExternalCompare(null, "cycle");
  assert.deepEqual(store.getState().checkedIds, []);

  // 勾选与剪枝：新开文件不自动勾入，已关闭文件被自动移除
  init.setCheckedIds(["cex-1", "cex-2"]);
  init.setAlias("cex-1", "NCM811-空白");
  init.setColorOverride("cex-1", "#0072B2");
  init.pruneClosedIds(new Set(["cex-1", "cex-99"]), new Set());
  assert.deepEqual(store.getState().checkedIds, ["cex-1"]);
  assert.equal(store.getState().aliases["cex-1"], "NCM811-空白");
  assert.equal(store.getState().colorOverrides["cex-1"], "#0072B2");

  // 点击轴标题自动打开 Inspector 样式页并递增聚焦序号
  const seqBefore = store.getState().inspectorFocusSeq;
  init.openInspectorForAxis("y1");
  assert.equal(store.getState().inspectorOpen, true);
  assert.equal(store.getState().inspectorTab, "style");
  assert.equal(store.getState().inspectorFocusAxis, "y1");
  assert.equal(store.getState().inspectorFocusSeq, seqBefore + 1);
});

test("Item 38 static architecture & hygiene checks across unified echem workspace", () => {
  const srcRoot = path.resolve(__dirname, "../src");
  const read = (rel) => readFileSync(path.join(srcRoot, rel), "utf8");

  const workspaceSrc = read("features/echem/cex/CexWorkspace.tsx");
  const dqdvSrc = read("features/echem/cex/CexDqdvView.tsx");
  const cmpSrc = read("features/echem/cex/CexComparisonView.tsx");
  const gittSrc = read("features/echem/cex/CexGittView.tsx");
  const rateSrc = read("features/echem/cex/CexRateView.tsx");
  const sheetSrc = read("features/echem/EcFloatingDataSheet.tsx");
  const inspectorSrc = read("features/echem/EcInspectorDrawer.tsx");
  const exportMenuSrc = read("features/echem/EcUnifiedExportMenu.tsx");
  const worksetSrc = read("features/echem/EcWorksetList.tsx");
  const folderSrc = read("features/echem/EcFolderSidebar.tsx");
  const chartSrc = read("features/echem/EcLineChart.tsx");
  const chiSrc = read("features/echem/chi/ChiWorkspace.tsx");
  const chiChartSrc = read("features/echem/chi/ChiChart.tsx");
  const globalsCss = read("styles/globals.css");

  // L1 单行主顶栏 + 移除 49% 硬分屏（react-resizable-panels）
  assert.match(workspaceSrc, /data-ec-l1-bar="true"/);
  assert.doesNotMatch(workspaceSrc, /react-resizable-panels/);
  assert.match(workspaceSrc, /EcFloatingDataSheet/);
  assert.match(workspaceSrc, /EcUnifiedExportMenu/);

  // 底部液态玻璃悬浮数据表（主人拍板定案 #3）
  assert.match(sheetSrc, /ec-glass-sheet/);
  assert.match(sheetSrc, /data-ec-datasheet-trigger="true"/);
  assert.match(sheetSrc, /data-ec-floating-datasheet="true"/);
  assert.match(globalsCss, /\.ec-glass-sheet/);
  assert.match(globalsCss, /--paper-bg/);
  assert.match(globalsCss, /--paper-ink/);

  // dQ/dV 一键 H2→H3 聚焦 + 双图对照（主人拍板定案 #2）
  assert.match(dqdvSrc, /data-ec-h2h3-zoom="true"/);
  assert.match(dqdvSrc, /data-ec-h2h3-split="true"/);
  assert.match(dqdvSrc, /data-ec-dqdv-dual="true"/);

  // 统一左侧栏：工作集 | 文件夹，且各子视图无第二道侧栏
  assert.match(folderSrc, /EcWorksetList/);
  assert.doesNotMatch(cmpSrc, /选择对比循环/);
  assert.doesNotMatch(dqdvSrc, /dQ\/dV 数据选择/);
  assert.doesNotMatch(gittSrc, /GITT 拟合配置/);

  // 论文视图 + 独立参考线 series + 点轴题聚焦 + 隐形垂直 markLine 倍率标注 + Alt+Click 改名不劫持普通单击
  assert.match(chartSrc, /paperPreview/);
  assert.match(chartSrc, /__ec_ref_lines__/);
  assert.match(chartSrc, /onAxisTitleClick/);
  assert.doesNotMatch(chartSrc, /coord:\s*\[\s*band\.x,\s*"max"\s*\]/);
  assert.match(chartSrc, /altKey/);
  assert.doesNotMatch(chartSrc, /rgba\(255,255,255,0\.92\)/);
  assert.doesNotMatch(chartSrc, /#d4d4d8/);
  assert.match(chiChartSrc, /paperPreview/);
  assert.match(chiChartSrc, /onAxisTitleClick/);

  // B1: CHI 三个视图外层容器采用 flex min-h-0 flex-1 flex-col 防止 2px 高度塌陷
  const chiFlexMatches = chiSrc.match(/className="flex min-h-0 flex-1 flex-col p-2"/g) || [];
  assert.equal(chiFlexMatches.length, 3);
  assert.match(chiChartSrc, /className="chi-chart h-full w-full"/);

  // M4: GITT 与 CHI 接入工作集共享 aliases 与 colorOverrides
  assert.match(gittSrc, /useEcWorkspaceStore\(\(s\) => s\.aliases\)/);
  assert.match(gittSrc, /useEcWorkspaceStore\(\(s\) => s\.colorOverrides\)/);
  assert.match(chiSrc, /useEcWorkspaceStore\(\(s\) => s\.aliases\)/);
  assert.match(chiSrc, /useEcWorkspaceStore\(\(s\) => s\.colorOverrides\)/);

  // 所有单文件入口共用清除 comparing 的路径，避免被外部对比状态拉回。
  assert.match(workspaceSrc, /if \(comparing\) useCexSession\.setState\(\{ comparing: false \}\);[\s\S]*?setActiveView\(view\)/);
  assert.match(workspaceSrc, /onClick=\{\(\) => openSingleView\(view\)\}/);
  const classic = workspaceSrc.match(/const CLASSIC_VIEWS = \[([^\]]+)\]/)[1];
  const original = [...read("features/echem/cex/model.ts").split("const CEX_PLOTS:")[1].split("];", 1)[0].matchAll(/value: "(\w+)"/g)].map((m) => m[1]);
  assert.deepEqual(original.sort(), ["cycles", "specificCycles", "steps", "time", "voltageCapacity"]);
  assert.deepEqual(["voltageCapacity", ...JSON.parse(`[${classic}]`)].sort(), original);
  assert.match(workspaceSrc, /\["vq", \.\.\.CLASSIC_VIEWS, "rawSteps"\]/);
  assert.match(workspaceSrc, /initialView="steps"/);
  for (const key of ["info", "mass", "archive", "data", "export", "overview"]) assert.ok(workspaceSrc.includes(`more.${key}`));
  assert.match(cmpSrc, /cycling: DEFAULT_CYCLING.mode/);
  assert.match(cmpSrc, /hollow: isCharge/);
  assert.match(cmpSrc, /data-ec-overlay="retention"/);
  assert.match(chartSrc, /grid: ceBand \? \[grid,/);

  // M7: CexRateView 展示协议不一致警告
  assert.match(rateSrc, /data-ec-rate-mismatch-warning="true"/);

  // M8: EcPlotStylePopover 线宽单行不换行 + dQ/dV 单位中英文均可选
  const stylePopoverSrc = read("features/echem/EcPlotStylePopover.tsx");
  assert.match(stylePopoverSrc, /flex-nowrap/);
  assert.doesNotMatch(stylePopoverSrc, /showDqdvOptions && style\.language === "en"/);

  // 全局代码卫生：0 Object.hasOwn / 0 console.log / 0 时钟异常
  const allSources = [
    workspaceSrc, dqdvSrc, cmpSrc, gittSrc, rateSrc,
    sheetSrc, inspectorSrc, exportMenuSrc, worksetSrc, folderSrc,
    chartSrc, chiSrc, chiChartSrc,
  ];
  for (const src of allSources) {
    assert.doesNotMatch(src, /Object\.hasOwn\b/);
    assert.doesNotMatch(src, /\bconsole\.log\s*\(/);
    assert.doesNotMatch(src, /时钟异常/);
  }
});

test("B3 + M1: per-view axis bounds, zeroLine, and symmetricY stay strictly isolated while appearance stays shared", () => {
  const store = workspaceStoreMod.useEcWorkspaceStore;
  const { getViewPlotStyle } = workspaceStoreMod;

  // 在 dQ/dV 中开启 y=0、纵轴对称与坐标轴范围，并同步调整线宽与语言
  const dqdvStyle = getViewPlotStyle(store.getState(), "dqdv");
  store.getState().setViewPlotStyle("dqdv", {
    ...dqdvStyle,
    lineWidth: 2.0,
    language: "en",
    xMin: "4.0",
    xMax: "4.35",
    y1Max: "500",
    zeroLine: true,
    symmetricY: true,
  });

  const s = store.getState();
  const dqdvNow = getViewPlotStyle(s, "dqdv");
  const vqNow = getViewPlotStyle(s, "vq");
  const cycleNow = getViewPlotStyle(s, "cycle");
  const rateNow = getViewPlotStyle(s, "rate");
  const gittNow = getViewPlotStyle(s, "gitt");
  const chiNow = getViewPlotStyle(s, "chi");

  // dQ/dV 保留自身轴范围与 zeroLine/symmetricY
  assert.equal(dqdvNow.zeroLine, true);
  assert.equal(dqdvNow.symmetricY, true);
  assert.equal(dqdvNow.xMin, "4.0");
  assert.equal(dqdvNow.y1Max, "500");

  // 其他视图绝不被跨量纲污染
  for (const other of [vqNow, cycleNow, rateNow, gittNow, chiNow]) {
    assert.equal(other.zeroLine, false);
    assert.equal(other.symmetricY, false);
    assert.equal(other.xMin, "");
    assert.equal(other.xMax, "");
    assert.equal(other.y1Max, "");
    // 全局外观属性跨视图共享
    assert.equal(other.lineWidth, 2.0);
    assert.equal(other.language, "en");
  }

  // 复位当前视图同时清除轴范围与 zeroLine/symmetricY
  store.getState().resetViewAxisStyle("dqdv");
  const dqdvReset = getViewPlotStyle(store.getState(), "dqdv");
  assert.equal(dqdvReset.zeroLine, false);
  assert.equal(dqdvReset.symmetricY, false);
  assert.equal(dqdvReset.xMin, "");
  assert.equal(dqdvReset.y1Max, "");
});

test("M2 + B4 + M8: dQ/dV H2->H3 outOfRange detection, Origin CSV sanitization/disambiguation, and bilingual dQ/dV units", () => {
  // M2: LFP (2.5–3.8 V) 与 [4.00, 4.35] 无交集 -> outOfRange: true 且保留实测范围
  const lfp = dqdvMod.resolveH2h3FocusRange([2.5, 3.8]);
  assert.equal(lfp.outOfRange, true);
  assert.deepEqual(lfp.range, [2.5, 3.8]);

  // 高镍 (2.8–4.349 V) 有交集且边界整洁取整，不出现 4.349 长小数
  const highNi = dqdvMod.resolveH2h3FocusRange([2.8, 4.349]);
  assert.equal(highNi.outOfRange, false);
  assert.deepEqual(highNi.range, [4.0, 4.35]);

  // B4 前端回退：重名消歧 + CSV 公式注入防护（保留合法负数）
  assert.deepEqual(vqMetricsMod.disambiguateLabels(["A", "A", "B", "A"]), ["A", "A_2", "B", "A_3"]);
  const csv = vqMetricsMod.buildOriginWideCsv([
    { longName: "=SUM(A1:A2)_Rate", unit: "mAh/g", comment: "+CMD", values: [-398.53, "-2+3", "@SUM(1)", "\t=1"] },
  ]);
  const lines = csv.replace(/^\uFEFF/, "").split("\r\n");
  assert.equal(lines[0], "'=SUM(A1:A2)_Rate");
  assert.equal(lines[2], "'+CMD");
  assert.equal(lines[3], "-398.53");
  assert.equal(lines[4], "'-2+3");
  assert.equal(lines[5], "'@SUM(1)");
  assert.equal(lines[6], "'\t=1");

  // M8: 中英文模式下 mAh g⁻¹ V⁻¹ 均生效
  assert.equal(pubLabelsMod.ecPublicationAxis("dQ/dV (mAh/g/V)", "zh", "superscript"), "dQ/dV (mAh g⁻¹ V⁻¹)");
  assert.equal(pubLabelsMod.ecPublicationAxis("dQ/dV (mAh/g/V)", "en", "superscript"), "dQ/dV (mAh g⁻¹ V⁻¹)");
});

test("Cycle opens focused battery without mutating the shared whitelist, except an explicit empty comparison", () => {
  const { cyclingSources } = loadTs("features/echem/cex/cycling.ts");
  const store = workspaceStoreMod.useEcWorkspaceStore;
  const actions = store.getState();
  const docs = ["A", "B", "C"].map((id) => ({ id, counts: { cycles: 20 } }));
  const selected = (focus) => {
    const { checkedIds, cycleClearedFor } = store.getState();
    return cyclingSources(docs, new Set(checkedIds), focus, cycleClearedFor).map((d) => d.id);
  };
  actions.setCheckedIds([]);
  actions.setActiveView("cycle");
  assert.deepEqual(selected("B"), ["B"]);
  assert.deepEqual(store.getState().checkedIds, []);
  actions.setCheckedIds(["A"]);
  assert.deepEqual(selected("B"), ["B"]);
  actions.applyExternalCompare(["A", "B"]);
  assert.deepEqual(selected("C"), ["A", "B"]);
  actions.clearCheckedIds("C");
  assert.deepEqual(selected("C"), []);
  assert.deepEqual(selected("B"), ["B"]);
  actions.setActiveView("cycle");
  assert.deepEqual(selected("C"), ["C"]);
  assert.deepEqual(store.getState().checkedIds, []);
});

test("Cycling defaults, optional retention and consistent mass fallback across files", () => {
  const { DEFAULT_CYCLING: defaults, cyclingOptions } = loadTs("features/echem/cex/cycling.ts");
  const a = { massMg: 2 }, b = { massMg: 1.8 }, missing = { massMg: null };
  const options = (sources, retention = defaults.showRetention, charge, metric = defaults.metric) =>
    cyclingOptions(sources, metric, charge, defaults.showEfficiency, retention);
  assert.equal(defaults.mode, "scatter");
  assert.deepEqual(options([a]), {
    metric: "specificDischarge", pair: true, capacity: true, missing: undefined,
    showCharge: true, showEfficiency: true, showRetention: false,
  });
  assert.deepEqual(options([a], true), { ...options([a]), showRetention: true });
  assert.equal(options([a], false).showRetention, false);
  assert.equal(options([a, b]).showCharge, false);
  assert.equal(options([a, b], true, true).showCharge, true);
  assert.equal(options([missing]).metric, "discharge");
  assert.equal(options([missing]).showCharge, true);
  assert.equal(options([a, missing]).metric, "discharge");
  assert.equal(options([missing], false, false, "specificCharge").metric, "charge");
  for (const key of ["efficiency", "retention"]) {
    const single = options([a], true, true, key);
    assert.equal(single.showCharge || single.showEfficiency || single.showRetention, false);
  }
});
