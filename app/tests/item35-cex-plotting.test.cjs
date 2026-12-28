const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const ts = require("typescript");

function loadTs(relPath, customDeps = {}) {
  const abs = path.resolve(__dirname, "../src", relPath);
  const source = readFileSync(abs, "utf8");
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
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
  new Function("require", "exports", outputText)(customRequire, exports);
  return exports;
}

const palettes = loadTs("features/echem/cex/palettes.ts");
const cycleSelection = loadTs("features/echem/cex/cycleSelection.ts");
const comparisonState = loadTs("features/echem/cex/comparisonState.ts");
const vqMetrics = loadTs("features/echem/cex/vqMetrics.ts");
const plotStyle = loadTs("features/echem/plotStyle.ts");
const pubLabels = loadTs("features/plot/publicationLabels.ts");

test("palettes: categorical & sequential gradient palettes produce valid hex colors without <=6 chaotic fallback", () => {
  for (const pal of palettes.CATEGORICAL_PALETTES) {
    const style0 = palettes.sampleCategoricalStyle(pal.id, 0);
    const style1 = palettes.sampleCategoricalStyle(pal.id, 1);
    assert.match(style0.color, /^#[0-9a-fA-F]{6}$/);
    assert.match(style1.color, /^#[0-9a-fA-F]{6}$/);
  }
  const mono0 = palettes.sampleCategoricalStyle("mono", 0);
  const mono1 = palettes.sampleCategoricalStyle("mono", 1);
  assert.notEqual(mono0.lineType, mono1.lineType);
  assert.notEqual(mono0.symbol, mono1.symbol);

  // Sequential gradient with 3 curves smoothly interpolates from first stop to last stop
  for (const seq of palettes.SEQUENTIAL_PALETTES) {
    const c0 = palettes.sampleSequentialColor(seq.id, 0, 3);
    const c1 = palettes.sampleSequentialColor(seq.id, 1, 3);
    const c2 = palettes.sampleSequentialColor(seq.id, 2, 3);
    assert.match(c0, /^#[0-9a-fA-F]{6}$/);
    assert.notEqual(c0, c1);
    assert.notEqual(c1, c2);
  }
});

test("CycleSelector logic: paper presets clamp out-of-range and append last cycle, stride & step work accurately", () => {
  assert.deepEqual(cycleSelection.buildPresetCycles("first", 120).cycles, [1]);
  assert.deepEqual(cycleSelection.buildPresetCycles("initial3", 120).cycles, [1, 2, 3]);

  // 80 cycles -> longCycle (1,2,10,50,100,200) clamps >80 and appends 80
  const long80 = cycleSelection.buildPresetCycles("longCycle", 80);
  assert.deepEqual(long80.cycles, [1, 2, 10, 50, 80]);
  assert.equal(long80.clampedLast, true);

  // 250 cycles -> full longCycle without extra clamp
  const long250 = cycleSelection.buildPresetCycles("longCycle", 250);
  assert.deepEqual(long250.cycles, [1, 2, 10, 50, 100, 200]);
  assert.equal(long250.clampedLast, false);

  // firstBaseLast
  assert.deepEqual(cycleSelection.buildPresetCycles("firstBaseLast", 150, 4).cycles, [1, 4, 150]);

  // every50
  assert.deepEqual(cycleSelection.buildPresetCycles("every50", 180).cycles, [1, 50, 100, 150]);

  // strideCycles capped at 20 and total
  assert.deepEqual(cycleSelection.buildStrideCycles(1, 10, 6, 100), [1, 11, 21, 31, 41, 51]);
  assert.equal(cycleSelection.buildStrideCycles(1, 1, 99, 500).length, 20);
  assert.deepEqual(cycleSelection.buildStrideCycles(1, 20, 6, 55), [1, 21, 41]);

  // stepSelectedCycles single & multi
  assert.deepEqual(cycleSelection.stepSelectedCycles([1], 1, 50), [2]);
  assert.deepEqual(cycleSelection.stepSelectedCycles([1], -1, 50), [1]);
  assert.deepEqual(cycleSelection.stepSelectedCycles([10, 20], 1, 50), [11, 21]);
  assert.deepEqual(cycleSelection.stepSelectedCycles([1, 20], -1, 50), [1, 20]);

  // Ordinal labels
  assert.equal(cycleSelection.formatOrdinalCycle(1, "en"), "1st");
  assert.equal(cycleSelection.formatOrdinalCycle(2, "en"), "2nd");
  assert.equal(cycleSelection.formatOrdinalCycle(3, "en"), "3rd");
  assert.equal(cycleSelection.formatOrdinalCycle(11, "en"), "11th");
  assert.equal(cycleSelection.formatOrdinalCycle(50, "en"), "50th");
  assert.equal(cycleSelection.formatOrdinalCycle(50, "zh"), "第50圈");
});

test("ComparisonView & ChiCompareView whitelist: default empty when compareIds is null, exact when provided, new tabs never auto-checked", () => {
  // 顶部点「循环对比」进入（compareIds == null） -> 空集合，不自动全选
  const empty = comparisonState.initialCheckedIds(null);
  assert.equal(empty.size, 0);
  assert.equal(comparisonState.initialCheckedIds(undefined).size, 0);

  // 从总览/档案亲手勾选带入 compareIds -> 精准勾选传入那批
  const picked = comparisonState.initialCheckedIds(["doc-2", "doc-5"]);
  assert.deepEqual([...picked].sort(), ["doc-2", "doc-5"]);

  // 后续新开标签（doc-6, doc-7）时，白名单绝不把新开文件自动勾入；仅移除已关闭文件
  const afterNewAndClose = comparisonState.pruneClosedCheckedIds(
    picked,
    new Set(["doc-1", "doc-2", "doc-6", "doc-7"]),
  );
  assert.deepEqual([...afterNewAndClose], ["doc-2"]);
  assert.equal(afterNewAndClose.has("doc-6"), false);

  // 超过 12 个文件全选触发确认阈值
  assert.equal(comparisonState.needsSelectAllConfirm(12), false);
  assert.equal(comparisonState.needsSelectAllConfirm(13), true);

  // 静态核查 ChiWorkspace 与 CexComparisonView 均走白名单 initialCheckedIds
  const chiSrc = readFileSync(path.resolve(__dirname, "../src/features/echem/chi/ChiWorkspace.tsx"), "utf8");
  assert.match(chiSrc, /initialCheckedIds\(selectedIds\)/);
  assert.doesNotMatch(chiSrc, /return new Set\(docs\.map\(\(d\) => d\.id\)\)/);

  const cmpSrc = readFileSync(path.resolve(__dirname, "../src/features/echem/cex/CexComparisonView.tsx"), "utf8");
  assert.match(cmpSrc, /initialCheckedIds\(selectedIds\)/);
  assert.match(cmpSrc, /useState\("1"\)/); // V-Q 对比默认第 1 圈
});

test("CexDqdvView defaults: normalized follows primary.massMg, unit is mAh/g/V, smoothing defaults to 10 mV", () => {
  const dqdvSrc = readFileSync(path.resolve(__dirname, "../src/features/echem/cex/CexDqdvView.tsx"), "utf8");
  assert.match(dqdvSrc, /DQDV_DEFAULT_SETTINGS:\s*DqdvSettings\s*=\s*\{\s*gridMv:\s*2,\s*smoothingMv:\s*10\s*\}/);
  assert.match(dqdvSrc, /useState<boolean>\(\(\)\s*=>\s*primary\.massMg\s*!=\s*null\)/);
  assert.match(dqdvSrc, /const unit = normalized \? "mAh\/g\/V" : "mAh\/V"/);
  assert.doesNotMatch(dqdvSrc, /mAh\/\(g·V\)/);
});

test("EcPlotStyle & publicationLabels: Chinese preserves Chinese axes/samples; English translates axes & 1st/2nd/50th while keeping aliases", () => {
  // 中文模式完整保留中文轴名与中文样品名
  assert.equal(pubLabels.ecPublicationAxis("比容量 (mAh/g)", "zh"), "比容量 (mAh/g)");
  assert.equal(pubLabels.ecPublicationAxis("dQ/dV (mAh/(g·V))", "zh"), "dQ/dV (mAh/g/V)");
  assert.deepEqual(
    pubLabels.ecPublicationNames(["高镍空白 (第1圈)", "铝掺杂-0.5%"], "zh"),
    ["高镍空白 (第1圈)", "铝掺杂-0.5%"],
  );

  // 英文模式转换标准英文轴名与 1st/2nd/50th，且不再抹杀中文样品名为 Sample 1 / Sample 2
  assert.equal(pubLabels.ecPublicationAxis("比容量 (mAh/g)", "en"), "Specific Capacity (mAh/g)");
  assert.equal(pubLabels.ecPublicationAxis("dQ/dV (mAh/g/V)", "en", "slash"), "dQ/dV (mAh/g/V)");
  assert.equal(pubLabels.ecPublicationAxis("dQ/dV (mAh/g/V)", "en", "superscript"), "dQ/dV (mAh g⁻¹ V⁻¹)");
  assert.deepEqual(
    pubLabels.ecPublicationNames(["NCM811-空白 · 第 1 圈 · 充电", "第 2 圈", "第 50 圈"], "en"),
    ["NCM811-空白 · 1st · Charge", "2nd", "50th"],
  );

  // EcPlotStyle 轴范围解析与线宽映射
  const st = plotStyle.createDefaultPlotStyle({ xMin: "3.0", xMax: "4.3", y1Min: "-800", y1Max: "800", lineWidth: 2.0 });
  const ranges = plotStyle.resolvePlotAxisRanges(st);
  assert.deepEqual(ranges.xRange, { min: 3.0, max: 4.3 });
  assert.deepEqual(ranges.y1Range, { min: -800, max: 800 });
  assert.equal(ranges.errors.length, 0);
  assert.equal(plotStyle.lineWidthPxToPt(2.0), 1.35);
});

test("vqMetrics: average charge/discharge voltage, polarization ΔV (mV), and Origin 3-row CSV generation", () => {
  const metrics = vqMetrics.computeVoltageMetrics({
    qCharge: 0.4,
    qDischarge: 0.39,
    eCharge: 0.4 * 3.88,
    eDischarge: 0.39 * 3.74,
  });
  assert.ok(Math.abs(metrics.avgChargeV - 3.88) < 1e-9);
  assert.ok(Math.abs(metrics.avgDischargeV - 3.74) < 1e-9);
  assert.ok(Math.abs(metrics.polarizationMv - 140) < 1e-6);

  const missing = vqMetrics.computeVoltageMetrics({
    qCharge: 0,
    qDischarge: null,
    eCharge: 1.2,
    eDischarge: null,
  });
  assert.equal(missing.avgChargeV, null);
  assert.equal(missing.avgDischargeV, null);
  assert.equal(missing.polarizationMv, null);

  const csv = vqMetrics.buildOriginWideCsv([
    { longName: "Voltage", unit: "V", comment: "grid=2mV", values: [3.6, 3.7] },
    { longName: "NCM_C1_Chg", unit: "mAh/g/V", comment: "Cycle 1", values: [120, 340] },
  ]);
  const lines = csv.replace(/^\uFEFF/, "").split("\r\n");
  assert.equal(lines[0], "Voltage,NCM_C1_Chg");
  assert.equal(lines[1], "V,mAh/g/V");
  assert.equal(lines[2], "grid=2mV,Cycle 1");
  assert.equal(lines[3], "3.6,120");
});
