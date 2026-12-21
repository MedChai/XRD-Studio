const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const ts = require("typescript");

// Exercise the actual store and export handlers with deterministic timers and IPC.
function loadSource(filename, imports, window) {
  const source = readFileSync(path.join(__dirname, "../src", filename), "utf8");
  const compiled = ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
  }).outputText;
  const exports = {};
  const run = new Function("require", "exports", "window", "localStorage", compiled);
  run((name) => imports[name] ?? require(name), exports, window, { getItem: () => null });
  return exports;
}

test("CEX dQ/dV auto-selects a two-direction cycle and cancellation preserves a completed batch", async () => {
  const document = { id: "file", name: "cell", filename: "cell.cex", counts: { cycles: 5 } };
  const settings = { gridMv: 2, smoothingMv: 0 };
  const cycle = (cycleNumber, paired) => ({ cycle: cycleNumber, paired,
    curves: paired ? [{ direction: "charge" }, { direction: "discharge" }] : [{ direction: "charge" }] });
  const requests = [];
  let cancel;
  const { calculateDqdv } = loadSource("features/echem/cex/dqdv.ts", { "./model": {
    cexCommand: async (_command, payload) => {
      requests.push(payload.offset);
      cancel?.();
      return { algorithm: "native", sha256: "sha", total: 5,
        results: payload.offset === 0 ? [cycle(1, false), cycle(2, false)] : [cycle(3, true), cycle(4, true)] };
    },
    errorText: (e) => e.message,
  } }, {});
  const auto = await calculateDqdv([{ doc: document, expression: "" }], settings, new AbortController().signal, () => {});
  assert.deepEqual(auto.sources[0].cycles.map((c) => c.cycle), [3]);
  assert.deepEqual(requests, [0, 2]);
  requests.length = 0;
  const controller = new AbortController();
  cancel = () => controller.abort();
  const batch = await calculateDqdv([{ doc: document, expression: "全部" }], settings, controller.signal, () => {});
  assert.deepEqual(requests, [0]);
  assert.deepEqual(batch.sources[0].cycles.map((c) => c.cycle), [1, 2]);
  assert.equal(batch.cancelled, true);
});

test("CEX peak metrics use absolute discharge capacity and keep clipped windows visible", () => {
  const { measurePeak } = loadSource("features/echem/cex/dqdv.ts", { "./model": {} }, {});
  const trace = { startBin: 3000, values: [-2, -3, -5, -9, -5, -3, -2] };
  const peak = measurePeak(trace, 1, 3, 3.007);
  assert.ok(Math.abs(peak.voltage - 3.0035) < 1e-10);
  assert.equal(peak.height, 7);
  assert.ok(Math.abs(peak.area - 0.029) < 1e-10);
  assert.ok(peak.width > 0);
  const clipped = measurePeak(trace, 1, 2.999, 3.007);
  assert.equal(clipped.voltage, null);
  assert.ok(clipped.coverage < 1);
  assert.ok(clipped.area > 0);
});

test("dataset menu locates the project copy and the original independently", () => {
  const calls = [];
  const store = (pick) => pick({ compareCurves: [], items: [] });
  const { RowMenuItems } = loadSource("features/library/TrashDialog.tsx", {
    "../../components/controls": {}, "../../components/cn": { cn: () => "" },
    "../../i18n": { t: { trash: {}, library: { revealStored: "定位项目副本", revealSource: "定位原始文件" } } },
    "../../stores": { useUiStore: store, usePlotStore: store, useProjectStore: store },
    "../echem/open": { showXrdCompareWorkspace: () => {} },
    "../compare/xrdCompareStore": { useXrdCompareStore: store },
    "../../services/engine": { revealInExplorer: async (...args) => {
      calls.push(args);
      return { ok: true, mode: "reveal" };
    } },
  }, {});
  const menu = RowMenuItems({ table: "datasets", id: 19, name: "scan.xy", onClose() {} });
  const children = menu.props.children.flat();
  for (const label of ["定位项目副本", "定位原始文件"]) {
    children.find((child) => child?.props?.children === label).props.onClick();
  }
  assert.deepEqual(calls, [["datasets", 19, "stored"], ["datasets", 19, "source"]]);
});

function makeStore({ holdPreview = false } = {}) {
  const timers = new Map();
  let id = 0;
  const window = {
    setTimeout(fn, ms) { timers.set(++id, { fn, ms }); return id; },
    clearTimeout(key) { timers.delete(key); },
  };
  const saved = new Map();
  const curve = { x: new Float32Array([10, 20]), y: new Float32Array([100, 200]) };
  let resumePreview;
  const engineCommand = async (cmd, payload) => {
    switch (cmd) {
      case "datasets.curve": return { ok: true, data: curve };
      case "analysis.state": return { ok: true, data: {
        pipeline: saved.get(payload.dataset_id) ?? {}, curve,
        peaks: [], annotation: null, peaksStored: false,
      }};
      case "analysis.preview":
        if (holdPreview) {
          holdPreview = false;
          await new Promise((resolve) => { resumePreview = resolve; });
        }
        return { ok: true, data: { curve, peaks: [] }};
      case "analysis.commit":
        saved.set(payload.dataset_id, structuredClone(payload.pipeline));
        return { ok: true, data: {} };
      default: throw Error(cmd);
    }
  };
  const mod = loadSource("stores/index.ts", {
    "../services/engine": { engineCommand, DISPLAY_MAX_POINTS: 100 },
    "../services/figure": loadSource("services/figure.ts", {}, window),
    "../services/coords": loadSource("services/coords.ts", {}, window),
    "../i18n": { t: {} },
  }, window);
  return {
    state: () => mod.useAnalysisStore.getState(), saved,
    finishPreview: () => resumePreview(),
    startCommitTimer: () => [...timers.values()].find((timer) => timer.ms === 300).fn(),
  };
}

const cropA = { enabled: true, x_min: 30, x_max: 40 };
const cropB = { enabled: true, x_min: 42, x_max: 55 };

test("switching before debounce saves the original dataset, including undo and redo", async () => {
  const { state, saved } = makeStore();
  await state().loadDataset(1);
  state().patchPipeline({ crop: cropA });
  state().undo();
  await state().loadDataset(2);
  assert.equal(saved.get(1).crop.enabled, false);
  state().patchPipeline({ crop: cropB });
  state().undo();
  state().redo();
  await state().loadDataset(1);
  assert.deepEqual(saved.get(2).crop, cropB);
  assert.equal(state().pipeline.crop.enabled, false);
});

test("a late preview cannot write another sample's settings", async () => {
  const { state, saved, finishPreview, startCommitTimer } = makeStore({ holdPreview: true });
  await state().loadDataset(1);
  state().patchPipeline({ crop: cropA });
  const oldRequest = startCommitTimer();
  const switching = state().loadDataset(2);
  assert.equal(saved.has(1), false, "切谱也要等收尾预览通过");
  finishPreview();
  await Promise.all([oldRequest, switching]);
  assert.equal(state().pipeline.crop.enabled, false);
  state().patchPipeline({ crop: cropB });
  await state().loadDataset(1);
  assert.deepEqual(state().pipeline.crop, cropA);
  assert.deepEqual(saved.get(2).crop, cropB);
});

test("bulk export gives same-name scans unique paths and reports partial failures", async () => {
  const files = new Set();
  let fail = false;
  const exports = loadSource("services/exports.ts", {
    "@tauri-apps/plugin-dialog": { open: async () => "exports" },
    "./engine": { engineCommand: async (cmd, payload) => {
      assert.equal(payload.overwrite, false);
      if (fail && cmd === "export.data") return { ok: false, error: "写入失败" };
      files.add(payload.path);
      return { ok: true, data: {} };
    }},
  }, { __TAURI_INTERNALS__: {} });
  const scans = [1, 2].map((id) => ({ id, sampleName: "sample/A", name: "scan.xy" }));
  const opts = { peaks: true, data: true };
  const result = await exports.exportBatch(scans, opts);
  assert.equal(result.exported, 4);
  assert.equal(files.size, 4);
  assert.ok([...files].every((name) => !name.includes("sample/A")));
  fail = true;
  const partial = await exports.exportBatch(scans, opts);
  assert.equal(partial.ok, false);
  assert.equal(partial.exported, 2);
  assert.match(partial.error, /2 个失败/);
});

test("native d-axis zoom bounds round-trip in each display view", () => {
  const { orderedRange, toDisplayX, fromDisplayX } = loadSource("services/coords.ts", {}, {});
  for (const view of ["two_theta", "d", "q"]) {
    const projected = [1.2, 4.8].map((v) => toDisplayX(v, view, "d", 1.789));
    const range = orderedRange(...projected);
    assert.ok(range[0] < range[1]);
    const native = orderedRange(...range.map((v) => fromDisplayX(v, view, "d", 1.789)));
    assert.ok(Math.abs(native[0] - 1.2) < 1e-9 && Math.abs(native[1] - 4.8) < 1e-9);
  }
});

function loadPublication() {
  return loadSource("features/plot/publication.ts", {
    "../../services/coords": loadSource("services/coords.ts", {}, {}),
    "../../services/figure": loadSource("services/figure.ts", {}, {}),
    "./axisBounds": loadSource("features/plot/axisBounds.ts", {}, {}),
    "./publicationLabels": loadSource("features/plot/publicationLabels.ts", {}, {}),
  }, {});
}

test("cycle publication exports keep equal plot gutters, the real x extent, and marker shapes", () => {
  const { buildEcFigure, renderFigureSvg } = loadPublication();
  const figure = buildEcFigure({
    title: "Cycle test", size: "single", font: "times",
    x: { name: "循环序号", minInterval: 1 }, y: { name: "capacity" },
    series: [{ name: "capacity", data: [[1, 2000], [210, 1891]], scatter: true, symbol: "diamond" }],
  });
  const { option, width, height } = figure;
  const axis = option.xAxis;
  const dataDomain = { min: 1, max: 210 };
  const min = axis.min(dataDomain);
  const max = axis.max(dataDomain);
  assert.ok(Math.abs((1 - min) - (max - 210)) < 1e-9);
  assert.ok(max > 210 && max < 220);
  assert.equal(axis.minInterval, 1);
  assert.equal(option.series[0].symbol, "diamond");
  const svg = renderFigureSvg(option, width, height);
  const frame = svg.match(/<path d="M([\d.]+) [\d.]+l([\d.]+) 0l0 [\d.]+l-[\d.]+ 0Z"[^>]*stroke="#111111"/);
  assert.ok(frame, "SVG should contain the publication frame");
  assert.ok(Math.abs(2 * Number(frame[1]) + Number(frame[2]) - width) < 1, "the frame is centered");
  assert.doesNotMatch(svg, />250<\/text>/);
});

test("dual-axis publication uses one frame with efficiency above capacity across missing readings", () => {
  const { buildEcFigure, renderFigureSvg } = loadPublication();
  const echarts = require("echarts");
  for (const size of ["single", "double"]) {
    for (const first of [1, 5, 210]) {
      const { option, width, height } = buildEcFigure({
        title: "Cycle test", size, font: "times",
        x: { name: "循环序号", minInterval: 1 }, y: { name: "比容量 (mAh/g)" }, y2: { name: "库仑效率 (%)" },
        series: [
          { name: "充电", data: [[first, 81], [210, 35]], scatter: true },
          { name: "库仑效率", yAxisIndex: 1, data: [[first, 100], [210, null]] },
        ],
      });
      const chart = echarts.init(null, undefined, { renderer: "svg", ssr: true, width, height });
      try {
        chart.setOption(option);
        assert.equal(chart.getOption().grid.length, 1);
        assert.equal(chart.getOption().xAxis.length, 1);
        assert.deepEqual(option.yAxis.map((axis) => axis.position), ["left", "right"]);
        assert.ok(option.yAxis.every((axis) => Number.isFinite(axis.min) && Number.isFinite(axis.max)));
        const pixel = (seriesIndex, x, y) => chart.convertToPixel({ seriesIndex }, [x, y]);
        assert.equal(pixel(0, first, 81)[0], pixel(1, first, 100)[0]);
        assert.equal(pixel(0, 210, 35)[0], pixel(1, 210, 100)[0]);
        assert.ok(pixel(0, first, 81)[1] > pixel(1, first, 100)[1]);
        const svg = renderFigureSvg(option, width, height);
        assert.match(svg, /Coulombic Efficiency \(%\)/);
        assert.match(svg, /Specific Capacity \(mAh\/g\)/);
      } finally { chart.dispose(); }
    }
  }
});

test("publication uses the live bounds, series selection, units and styles", () => {
  const { buildEcFigure, renderFigureSvg } = loadPublication();
  const input = {
    title: "Cycle test", size: "single", font: "times",
    x: { name: "循环序号" }, y: { name: "比容量 (mAh/g)" },
    y2: { name: "库仑效率 (%)", formatter: (value) => `${Math.round(value * 100)}%` },
    view: { x: [12, 24], y: [[100, 200], [0.9, 1.1]], selected: { 放电: false } },
    series: [
      { name: "放电", color: "#333333", data: [[1, 111], [60, 179]] },
      { name: "充电", color: "#0072b2", dashed: true, showSymbol: true, symbol: "diamond",
        data: [[5, 50], [15, 130], [18, null], [20, 170], [26, 230]] },
      { name: "库仑效率", color: "#d55e00", yAxisIndex: 1, scatter: true, hollow: true,
        data: [[5, 0.98], [20, 1.03], [24, 1.15]] },
    ],
  };
  const { option, width, height } = buildEcFigure(input);
  assert.deepEqual([option.xAxis, ...option.yAxis].map(({ min, max }) => [min, max]), [input.view.x, ...input.view.y]);
  assert.deepEqual(option.legend.data, ["Charge", "Coulombic Efficiency"]);
  assert.deepEqual(option.series.map((s) => [s.name, s.type, s.symbol, s.xAxisIndex, s.yAxisIndex]), [
    ["Charge", "line", "diamond", 0, 0], ["Coulombic Efficiency", "scatter", "emptyCircle", 0, 1],
  ]);
  assert.ok(option.series.every((s) => s.clip));
  assert.equal(option.series[0].connectNulls, false);
  assert.deepEqual(option.series[0].data, input.series[1].data);
  const svg = renderFigureSvg(option, width, height);
  assert.match(svg, /stroke="#0072b2"[^>]*stroke-dasharray=/);
  assert.match(svg, /stroke="#d55e00"/);
  assert.match(svg, /clip-path=/);
  assert.match(svg, />100%<\/text>/);
  assert.doesNotMatch(svg, /Discharge|#333333/);

  const onlyCharge = buildEcFigure({ ...input, view: { ...input.view, selected: { 放电: false, 库仑效率: false } } });
  assert.deepEqual(onlyCharge.option.legend.data, ["Charge"]);
  const all = buildEcFigure({ ...input, view: { ...input.view, selected: {} } });
  assert.equal(all.option.series.length, 3);
  const hiddenView = { ...input.view, selected: { 放电: false, 充电: false, 库仑效率: false } };
  const hidden = buildEcFigure({ ...input, view: hiddenView }).option;
  assert.deepEqual(hidden.series, []);
  assert.equal(hidden.legend, undefined);
  const emptySvg = renderFigureSvg(hidden, width, height);
  assert.doesNotMatch(emptySvg, /#0072b2|#d55e00|#333333/);
  assert.match(emptySvg, /Specific Capacity \(mAh\/g\)/);
  assert.match(emptySvg, /Coulombic Efficiency \(%\)/);

  const single = buildEcFigure({ ...input, y2: undefined, series: [input.series[1]] }).option;
  assert.deepEqual([single.xAxis.min, single.xAxis.max], input.view.x);
  assert.deepEqual([single.yAxis.min, single.yAxis.max], input.view.y[0]);
});

test("exported EC legends stay between the title and frame; right and left axis titles read opposite ways", () => {
  const { buildEcFigure, renderFigureSvg } = loadPublication();
  for (const size of ["single", "double"]) {
    const names = ["Charge", "Discharge", "Coulombic Efficiency", "Reference Charge", "Reference Discharge"];
    const {option, width, height} = buildEcFigure({ size, font: "times", title: "Cycle comparison",
      x: {name: "循环序号"}, y: {name: "比容量 (mAh/g)"}, y2: {name: "库仑效率 (%)"},
      series: names.map((name, i) => ({ name, scatter: true, yAxisIndex: i === 2 ? 1 : 0,
        data: [[5, 99], [50, 98], [210, 0]] })),
    });
    const svg = renderFigureSvg(option, width, height);
    const frame = svg.match(/<path d="M[\d.]+ ([\d.]+)l[\d.]+ 0l0 [\d.]+l-[\d.]+ 0Z"[^>]*stroke="#111111"/);
    const labels = [...svg.matchAll(/<text\b[^>]*transform="translate\([^ ]+ ([\d.]+)\)"[^>]*>([^<]+)<\/text>/g)];
    const yOf = name => Number(labels.find(([, , label]) => label === name)?.[1]);
    assert.ok(frame);
    const ys = names.map(yOf);
    assert.ok(Math.min(...ys) - yOf("Cycle comparison") >= 10);
    assert.ok(Number(frame[1]) - Math.max(...ys) >= 5);
    if (size === "single") assert.ok(new Set(ys).size > 1, "narrow columns wrap the legend");
    assert.match(svg, /transform="matrix\(0,1,-1,0,[^"]+"[^>]*>Coulombic Efficiency \(%\)<\/text>/);
    assert.match(svg, /transform="matrix\(0,-1,1,0,[^"]+"[^>]*>Specific Capacity \(mAh\/g\)<\/text>/);
  }
});

test("step export keeps the full frame and legend when the live bounds have long decimals", () => {
  const { buildEcFigure, renderFigureSvg } = loadPublication();
  for (const size of ["single", "double"]) {
    const view = { x: [-19.95, 859.95], y: [[-0.04572517485015, 0.83527148571836], [-1.8680017590522766, 1.5319982409477235]], selected: {} };
    const {option, width, height} = buildEcFigure({ title: "Step chart", size, font: "times", view,
      x: { name: "工步序号", minInterval: 1 }, y: { name: "容量 (mAh)" }, y2: { name: "能量 (mWh)" },
      series: [{ name: "工步容量", data: [[1, 0.35], [839, 0.11]] },
        { name: "工步能量", yAxisIndex: 1, data: [[1, 1.42], [839, 0.49]] }],
    });
    assert.deepEqual([option.xAxis, ...option.yAxis].map(a => [a.min, a.max]), [view.x, ...view.y]);
    const svg = renderFigureSvg(option, width, height);
    assert.doesNotMatch(svg, />-?\d+\.\d{8,}<\/text>/);
    assert.match(svg, />Step Capacity<\/text>/);
    assert.match(svg, />Step Energy<\/text>/);
    const frame = svg.match(/<path d="M([\d.]+) [\d.]+l([\d.]+) 0l0 [\d.]+l-[\d.]+ 0Z"[^>]*stroke="#111111"/);
    assert.ok(frame && Number(frame[2]) > width * 0.66, `usable frame width (${size}): ${frame?.[2]} of ${width}`);
  }
});

test("electrochemistry snapshots render 8.5 pt axis titles and preserve the original chart", () => {
  const { buildEcFigure, ecSnapshotOption, renderFigureSvg } = loadPublication();
  const { option: publication } = buildEcFigure({
    title: "Reference", size: "single", font: "times", series: [],
    x: { name: "频率 (Hz)" }, y: { name: "|Z| (Ω)" },
  });
  const source = {
    animation: false, grid: { left: 70, right: 70 },
    legend: { data: ["reference trace"] },
    xAxis: { type: "log", name: "频率 (Hz)", nameLocation: "middle", nameGap: 28, nameTextStyle: { fontSize: 12 } },
    yAxis: [{ type: "value", name: "|Z| (Ω)", nameLocation: "middle", nameGap: 48 }],
    series: [{ type: "line", name: "reference trace", data: [[1, 2], [50, 40]] }],
  };
  const option = ecSnapshotOption(source);
  assert.equal(publication.xAxis.nameTextStyle.fontSize, 8.5 * 96 / 72);
  assert.ok(publication.xAxis.nameGap < 3 * 96 / 72);
  assert.equal(option.xAxis.nameGap, publication.xAxis.nameGap);
  assert.equal(option.yAxis[0].nameGap, publication.yAxis.nameGap);
  assert.equal(source.xAxis.nameGap, 28);
  assert.equal(source.xAxis.nameTextStyle.fontSize, 12);
  assert.equal(source.yAxis[0].nameGap, 48);
  const svg = renderFigureSvg(option, 400, 300);
  assert.match(svg, /reference trace/);
  const titles = [...svg.matchAll(/<text\b[^>]*font-size:([\d.]+)px[^>]*font-weight:bold[^>]*>[^<]+<\/text>/g)];
  assert.equal(titles.filter(([, size]) => Math.abs(Number(size) - 8.5 * 96 / 72) < 1e-6).length, 2);
  const previous = renderFigureSvg(source, 400, 300);
  const titleY = (output, title) => Number(output.match(new RegExp(`transform="translate\\([\\d.]+ ([\\d.]+)\\)"[^>]*>${title}<`))?.[1]);
  assert.ok(titleY(svg, "Frequency \\(Hz\\)") < titleY(previous, "频率 \\(Hz\\)"), "the x title moves closer to the plot");
});

test("cycle retention series and specific-capacity voltage axis translate cleanly for publication", () => {
  const { buildEcFigure, renderFigureSvg } = loadPublication();
  const figure = buildEcFigure({
    title: "Cycling Retention", size: "single", font: "times",
    x: { name: "循环序号", minInterval: 1 }, y: { name: "比容量 (mAh/g)" }, y2: { name: "效率 / 保持率 (%)" },
    series: [
      { name: "放电", yAxisIndex: 0, scatter: true, symbol: "diamond", data: [[2, 180], [50, 162]] },
      { name: "容量保持率", yAxisIndex: 1, dashed: true, scatter: true, symbol: "rect", data: [[2, 100], [50, 90]] },
    ],
  });
  assert.deepEqual(figure.option.legend.data, ["Discharge", "Capacity Retention"]);
  assert.equal(figure.option.series[1].symbol, "rect");
  const svg = renderFigureSvg(figure.option, figure.width, figure.height);
  assert.match(svg, /Efficiency \/ Retention \(%\)/);
  assert.match(svg, /Capacity Retention/);
});
