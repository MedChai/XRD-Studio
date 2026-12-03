const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const ts = require('typescript');

// Load the TypeScript builders and exercise ECharts' real SVG renderer in Node.
function load(filename) {
  const source = readFileSync(filename, 'utf8');
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const exports = {};
  new Function('require', 'exports', outputText)((name) => name.startsWith('.')
    ? load(path.resolve(path.dirname(filename), `${name}.ts`)) : require(name), exports);
  return exports;
}
const { buildBodeFigure, buildEcFigure, buildXrdFigure, renderEditablePreview } = load(path.join(__dirname, '../src/features/plot/publication.ts'));

function target(preview, id) {
  const box = preview.targets.find(item => item.id === id);
  assert.ok(box, `target ${id} missing`);
  return box;
}
function near(a, b, message) { assert.ok(Math.abs(a - b) < 1.5, `${message}: ${a} vs ${b}`); }

const curve = { x: Float32Array.from([10, 20, 21, 30]), y: Float32Array.from([1, 85, 55, 1]) };
const xrd = { curve, peaks: [
  { index: 1, position: 20, intensity: 85, hkl: '(006)', hkl_confidence: 'ambiguous' },
  { index: 2, position: 21, intensity: 55, hkl: '(102)', hkl_confidence: 'reliable' },
], compare: [{ name: 'Reference', curve }], mode: 'overlay', view: 'two_theta', font: 'times',
size: 'single', showPeaks: true, title: 'Sample', range: null };

test('XRD edits move the intended peak independently and move and scale the legend', () => {
  const figure = buildXrdFigure(xrd);
  const auto = renderEditablePreview(figure, {});
  const peakLayout = { peaks: { '1': { x: 36, y: 55 } } };
  const moved = renderEditablePreview(figure, peakLayout);
  near(target(moved, '1').x, 36, 'label x');
  near(target(moved, '1').y, 55, 'label y');
  assert.deepEqual(target(moved, '2'), target(auto, '2'));
  assert.match(moved.svg, /\(006\)/);
  const combined = renderEditablePreview(figure, { ...peakLayout, legend: { x: 22, y: 85, scale: 1.5 } });
  near(target(combined, 'legend').x, 22, 'legend x');
  near(target(combined, 'legend').y, 85, 'legend y');
  assert.ok(target(combined, 'legend').height > target(auto, 'legend').height * 1.3);
  assert.deepEqual(renderEditablePreview(figure, {}).targets, auto.targets);
});

test('XRD hidden and out-of-range peaks do not leave editable labels or leader lines', () => {
  for (const overrides of [{ range: [10, 18] }, { showPeaks: false }]) {
    const preview = renderEditablePreview(buildXrdFigure({ ...xrd, ...overrides }), { peaks: { '1': { x: 32, y: 55 } } });
    assert.deepEqual(preview.targets.map(target => target.id), ['legend']);
    assert.doesNotMatch(preview.svg, /\(006\)|\(102\)/);
  }
});

test('identical hkl labels keep independent identities and edited elements stay on the page', () => {
  const figure = buildXrdFigure({ ...xrd, peaks: xrd.peaks.map(p => ({ ...p, hkl: '(003)' })) });
  const base = renderEditablePreview(figure, {});
  const preview = renderEditablePreview(figure, { legend: { x: 5000, y: -100, scale: 2 }, peaks: { '2': { x: -42, y: 1234 } } });
  assert.equal(target(preview, '1').text, target(preview, '2').text);
  near(target(preview, '2').x, 0, 'clamped x');
  near(target(preview, '2').y + target(preview, '2').height, figure.height, 'clamped y');
  for (const box of preview.targets) assert.ok(box.x >= 0 && box.y >= 0 && box.x + box.width <= figure.width + 0.01 && box.y + box.height <= figure.height + 0.01);
  assert.notEqual(target(preview, '1').x, target(preview, '2').x);
  assert.deepEqual(renderEditablePreview(figure, {}).targets, base.targets);
});

test('Nyquist retains equal physical lengths per ohm when the legend band is reclaimed', () => {
  const figure = buildEcFigure({ title: 'Nyquist', size: 'single', font: 'times', equalAspect: true,
    x: { name: 'Real' }, y: { name: 'Imaginary' }, series: [
      { name: 'Equal increments', color: '#123456', data: [[0, 0], [10, 10]] },
      { name: 'Reference', data: [[0, 0], [12, 8]] },
    ],
  });
  for (const layout of [{}, { legend: { x: 50, y: 90, scale: 1.2, width: 100 } }]) {
    const { svg } = renderEditablePreview(figure, layout);
    const diagonal = svg.match(/<path d="M([\d.]+) ([\d.]+)L([\d.]+) ([\d.]+)"[^>]+stroke="#123456"/);
    assert.ok(diagonal);
    const [x1, y1, x2, y2] = diagonal.slice(1).map(Number);
    near(x2 - x1, y1 - y2, 'equal horizontal and vertical 10-ohm spans');
  }
});

test('horizontal electrochemical legend reflows and preserves visible series', () => {
  const figure = buildEcFigure({ title: 'Cell', size: 'single', font: 'times',
    x: { name: 'Cycle' }, y: { name: 'Capacity' }, y2: { name: 'Efficiency' },
    series: ['Charge', 'Discharge', 'Efficiency', 'Hidden'].map((name, i) => ({
      name, yAxisIndex: i === 2 ? 1 : 0, data: [[1, 0.2], [2, 0.7]],
    })), view: { x: [1, 2], y: [[0, 1], [0, 1]], selected: { Hidden: false } },
  });
  const auto = renderEditablePreview(figure, {});
  const wrapped = renderEditablePreview(figure, { legend: { x: 50, y: 90, scale: 1, width: 80 } });
  const box = target(wrapped, 'legend');
  assert.equal(box.canWrap, true);
  near(box.x, 50, 'wrapped legend x');
  near(box.y, 90, 'wrapped legend y');
  assert.ok(box.height > target(auto, 'legend').height * 1.5);
  const frameTop = svg => Number(svg.match(/<path d="M[\d.]+ ([\d.]+)l[\d.]+ 0l0 [\d.]+l-[\d.]+ 0Z"[^>]*stroke="#111111"/)[1]);
  assert.ok(frameTop(auto.svg) - frameTop(wrapped.svg) >= target(auto, 'legend').height, 'moving into the frame frees the old legend band');
  assert.doesNotMatch(wrapped.svg, /Hidden/);
  assert.deepEqual(renderEditablePreview(figure, {}).targets, auto.targets);
});

test('legend supports deleting whole block or individual items while keeping curves plotted', () => {
  const figure = buildEcFigure({ title: 'Cell', size: 'single', font: 'times',
    x: { name: 'Cycle' }, y: { name: 'Capacity' },
    series: [
      { name: 'Charge', color: '#1b60a2', data: [[1, 100], [2, 110]] },
      { name: 'Discharge', color: '#b7472a', data: [[1, 95], [2, 105]] },
    ],
  });
  const base = renderEditablePreview(figure, {});
  assert.deepEqual(base.legendItems, [
    { id: 'Charge', label: 'Charge' },
    { id: 'Discharge', label: 'Discharge' },
  ]);

  const partial = renderEditablePreview(figure, { legendExcluded: ['Discharge'] });
  assert.ok(partial.targets.some((item) => item.id === 'legend'));
  assert.match(partial.svg, /Charge/);
  assert.doesNotMatch(partial.svg, /Discharge/);
  assert.match(partial.svg, /#b7472a/, 'curve remains plotted even when legend entry is deleted');
  assert.deepEqual(partial.legendItems, base.legendItems);

  const hidden = renderEditablePreview(figure, { legendHidden: true });
  assert.equal(hidden.targets.some((item) => item.id === 'legend'), false);
  assert.doesNotMatch(hidden.svg, /Charge|Discharge/);
  const frameTop = (svg) => Number(svg.match(/<path d="M[\d.]+ ([\d.]+)l[\d.]+ 0l0 [\d.]+l-[\d.]+ 0Z"[^>]*stroke="#111111"/)[1]);
  assert.ok(frameTop(base.svg) > frameTop(hidden.svg), 'hiding legend reclaims top band');

  const allExcluded = renderEditablePreview(figure, { legendExcluded: ['Charge', 'Discharge'] });
  assert.equal(allExcluded.targets.some((item) => item.id === 'legend'), false);
  assert.ok(frameTop(base.svg) > frameTop(allExcluded.svg));
});

test('Bode two-panel export deduplicates legend items, honors zoomed view, and supports legend deletion', () => {
  const figure = buildBodeFigure({
    title: 'Sample Bode', size: 'single', font: 'times',
    x: { name: '频率 (Hz)', type: 'log' },
    y: { name: '|Z| (Ω)', type: 'log' },
    y2: { name: '相位 (°)' },
    view: { x: [1, 1000], y: [[10, 1000], [-60, 0]], selected: {} },
    series: [
      { name: '原始点', color: '#1b60a2', scatter: true, yAxisIndex: 0, data: [[1, 100], [1000, 15]] },
      { name: '原始点', color: '#1b60a2', scatter: true, yAxisIndex: 1, data: [[1, -45], [1000, -5]] },
      { name: '拟合曲线', color: '#b7472a', yAxisIndex: 0, data: [[1, 98], [1000, 16]] },
      { name: '拟合曲线', color: '#b7472a', yAxisIndex: 1, data: [[1, -44], [1000, -6]] },
    ],
  });
  const base = renderEditablePreview(figure, {});
  assert.deepEqual(base.legendItems, [
    { id: 'Measured', label: 'Measured' },
    { id: 'Fit', label: 'Fit' },
  ]);
  assert.match(base.svg, /Sample Bode/);
  assert.match(base.svg, /Frequency \(Hz\)/);
  assert.match(base.svg, /Phase \(°\)/);
  const partial = renderEditablePreview(figure, { legendExcluded: ['Fit'] });
  assert.match(partial.svg, /Measured/);
  assert.doesNotMatch(partial.svg, />Fit</);
  const hidden = renderEditablePreview(figure, { legendHidden: true });
  assert.equal(hidden.targets.some((item) => item.id === 'legend'), false);
});

test('Nyquist preserves equal aspect with zoomed view and allows clearing top title', () => {
  const withView = buildEcFigure({
    title: '', size: 'single', font: 'times', equalAspect: true,
    x: { name: 'Z′ (Ω)' }, y: { name: '−Z″ (Ω)' },
    view: { x: [0, 100], y: [[0, 60]], selected: {} },
    series: [
      { name: 'Measured', color: '#1b60a2', data: [[0, 0], [50, 50]] },
      { name: 'Fit', color: '#b7472a', data: [[0, 0], [50, 50]] },
    ],
  });
  const { svg } = renderEditablePreview(withView, {});
  const diagonal = svg.match(/<path d="M([\d.]+) ([\d.]+)L([\d.]+) ([\d.]+)"[^>]+stroke="#1b60a2"/);
  assert.ok(diagonal);
  const [x1, y1, x2, y2] = diagonal.slice(1).map(Number);
  near(x2 - x1, y1 - y2, 'Nyquist equalAspect with view preserves 1:1 increments');
});
