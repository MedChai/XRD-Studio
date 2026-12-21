const assert = require("node:assert/strict");
const test = require("node:test");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const ts = require("typescript");

const source = readFileSync(join(__dirname, "../src/features/echem/cex/gittConsistency.ts"), "utf8");
const compiled = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
});
const helpers = {};
new Function("exports", compiled.outputText)(helpers);
const { gittAxes, gittConfigKey, gittExportSnapshot, gittFigureMetadata } = helpers;

const settings = { areaCm2: 1.15, method: "sqrt_fit", fitSkipSec: 15 };
function run(id, massMg, massSource = massMg == null ? "missing" : "cex") {
  return {
    doc: { id, name: id, massMg: massSource === "manual" ? null : massMg },
    result: {
      sha256: "digest-" + id, fitId: "fit-" + id, massMg, massSource, settings,
      segments: [{ id: "seg-2", stepSpan: [2, 10], summary: { validPulses: 1 }, pulses: [{
        cumCapacityMah: 0.2, cumSpecificCapacity: massMg ? 200 / massMg : null,
        socPct: 25, eOcvV: 3.6,
      }] }],
    },
  };
}

test("A03 blocks stale, pending, and empty exports, and uses only applied fit values", () => {
  const runs = [run("A", 2), run("B", 4, "manual")];
  assert.equal(gittExportSnapshot([], false, false), null);
  const docs = runs.map(r => r.doc);
  const selection = { A: ["seg-2"], B: ["seg-2"] };
  const overrides = { B: "4" };
  const applied = gittConfigKey(settings, docs, selection, overrides);
  const drafts = [
    gittConfigKey({ ...settings, areaCm2: 2 }, docs, selection, overrides),
    gittConfigKey({ ...settings, method: "two_point" }, docs, selection, overrides),
    gittConfigKey({ ...settings, fitSkipSec: 0 }, docs, selection, overrides),
    gittConfigKey(settings, docs, selection, { B: "5" }),
    gittConfigKey(settings, docs, { ...selection, A: ["seg-1"] }, overrides),
    gittConfigKey(settings, docs.slice(1), selection, overrides),
    gittConfigKey(settings, [{ ...docs[0], sha256: "changed" }, docs[1]], selection, overrides),
  ];
  for (const draft of drafts) {
    assert.equal(gittExportSnapshot(runs, draft !== applied, false), null);
  }
  assert.equal(gittExportSnapshot(runs, false, true), null);
  const payload = gittExportSnapshot(runs, false, false);
  assert.deepEqual(payload.settings, { areaCm2: 1.15, method: "sqrt_fit", fitSkipSec: 15 });
  assert.equal(payload.capacityUnit, "mAh/g");
  assert.deepEqual(payload.sources, [
    { id: "A", displayName: "A", massOverrideMg: null, sha256: "digest-A", fitId: "fit-A", segments: ["seg-2"] },
    { id: "B", displayName: "B", massOverrideMg: 4, sha256: "digest-B", fitId: "fit-B", segments: ["seg-2"] },
  ]);
});

const a = run("A", 2);
const b = run("B", null);
for (const [title, runs, unit, values] of [
  ["mass available", [a], "mAh/g", [100]],
  ["mass missing", [b], "mAh", [0.2]],
  ["mixed masses", [a, b], "mAh", [0.2, 0.2]],
  ["mixed masses reversed", [b, a], "mAh", [0.2, 0.2]],
  ["manual mass", [a, run("B", 4, "manual")], "mAh/g", [100, 50]],
]) {
  test("A04 consistent axes, values, and export metadata for " + title, () => {
    const axes = gittAxes(runs);
    const pulses = runs.map(r => r.result.segments[0].pulses[0]);
    assert.equal(axes.capacityUnit, unit);
    assert.equal(axes.label("capacity"), unit === "mAh/g" ? "比容量 (mAh/g)" : "容量 (mAh)");
    assert.equal(axes.key("capacity"), unit === "mAh/g" ? "specificCapacity" : "capacity");
    assert.deepEqual(pulses.map(p => axes.value(p, "capacity")), values);
    assert.deepEqual(pulses.map(axes.capacity), values);
    assert.equal(gittExportSnapshot(runs, false, false).capacityUnit, unit);
    const figure = gittFigureMetadata(runs, "capacity");
    assert.equal(figure.capacityUnit, unit);
    assert.equal(figure.xLabel, axes.label("capacity"));
    assert.deepEqual(figure.settings, settings);
    assert.deepEqual(figure.sources.map(s => s.fitId), runs.map(r => r.result.fitId));
    assert.ok(figure.sources.every(s => s.validPulses === 1));
    assert.equal(axes.value(pulses[0], "voltage"), 3.6);
    assert.equal(axes.value(pulses[0], "soc"), 25);
  });
}

test("A04 missing specific data never falls back to mAh on a specific axis", () => {
  assert.equal(gittAxes([a]).value(b.result.segments[0].pulses[0], "capacity"), null);
  for (const mass of [0, -1, NaN, Infinity]) {
    assert.equal(gittAxes([a, run("X", mass)]).capacityUnit, "mAh");
  }
});
