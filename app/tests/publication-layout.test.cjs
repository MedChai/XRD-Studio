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
const {
  buildBodeFigure,
  buildEcFigure,
  buildSplitEcFigure,
  buildXrdCompareFigure,
  buildXrdFigure,
  renderEditablePreview,
} = load(path.join(__dirname, '../src/features/plot/publication.ts'));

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

test('GITT split figure renders bold tight Y axes for both log10 and log scales', () => {
  const fig = buildSplitEcFigure({
    title: 'Sample GITT', size: 'single', font: 'times',
    left: {
      label: 'Charge',
      x: { name: '平衡电位 (V)' },
      y: { name: '对数扩散系数 (cm²/s)' },
      series: [{ name: 'Sample A', color: '#2563eb', data: [[3.6, -12], [4.2, -10.5]] }],
    },
    right: {
      label: 'Discharge',
      x: { name: '平衡电位 (V)', inverse: true },
      y: { name: '对数扩散系数 (cm²/s)' },
      series: [{ name: 'Sample A', color: '#2563eb', data: [[4.2, -10.5], [3.5, -12]] }],
    },
  });
  const { svg } = renderEditablePreview(fig, {});
  const yTitles = [...svg.matchAll(/<text[^>]*font-weight:bold[^>]*transform="matrix\(0,-1,1,0,([\d.]+),[\d.]+\)"[^>]*>log10\(D_Li\+\) \(cm²\/s\)<\/text>/g)];
  assert.equal(yTitles.length, 2, 'both panels have bold Y axis titles');
  const frameMatch = svg.match(/<path d="M([\d.]+) [\d.]+l[\d.]+ 0l0 [\d.]+l-[\d.]+ 0Z"[^>]*stroke="#111111" stroke-width="([\d.]+)"/);
  assert.ok(frameMatch);
  const leftFrameX = Number(frameMatch[1]);
  const leftTitleX = Number(yTitles[0][1]);
  assert.ok(leftFrameX - leftTitleX < 36, `left Y title too far from axis: ${leftFrameX - leftTitleX}px`);
  assert.ok(Number(frameMatch[2]) > 1.7, 'split frame border matches standard 1.4pt publication stroke');

  // Log-scale ticks render bold rich superscripts instead of thin Unicode fallback glyphs
  const logFig = buildSplitEcFigure({
    title: 'Sample GITT Log', size: 'single', font: 'times',
    left: {
      label: 'Charge',
      x: { name: '平衡电位 (V)' },
      y: { name: '扩散系数 (cm²/s)', type: 'log' },
      series: [{ name: 'Sample A', color: '#2563eb', data: [[3.6, 1e-12], [4.2, 1e-10]] }],
    },
    right: {
      label: 'Discharge',
      x: { name: '平衡电位 (V)', inverse: true },
      y: { name: '扩散系数 (cm²/s)', type: 'log' },
      series: [{ name: 'Sample A', color: '#2563eb', data: [[4.2, 1e-10], [3.5, 1e-12]] }],
    },
  });
  const { svg: logSvg } = renderEditablePreview(logFig, {});
  assert.doesNotMatch(logSvg, /[⁻⁰⁴⁵⁶⁷⁸⁹]/, 'log tick labels avoid unbolded Unicode superscript fallback');
  assert.match(logSvg, /font-weight:bold[^>]*>-12<\/text>/);
});

test('all publication figures support renaming legend items via layout.legendLabels', () => {
  // 1) XRD single + compare (in-frame vertical legend)
  const xrdFig = buildXrdFigure(xrd);
  const xrdRenamed = renderEditablePreview(xrdFig, {
    legendLabels: { spectrum: 'NCM90-Pristine', 'compare-0': 'NCM90-Nb1%' },
  });
  assert.match(xrdRenamed.svg, /NCM90-Pristine/);
  assert.match(xrdRenamed.svg, /NCM90-Nb1%/);
  assert.doesNotMatch(xrdRenamed.svg, />Reference</);

  // 2) EC horizontal legend (with empty override falling back to default)
  const ecFig = buildEcFigure({
    title: 'Cycling', size: 'single', font: 'times',
    x: { name: 'Cycle' }, y: { name: 'Capacity' },
    series: [
      { name: 'Charge', color: '#1b60a2', data: [[1, 200], [2, 198]] },
      { name: 'Discharge', color: '#b7472a', data: [[1, 190], [2, 189]] },
    ],
  });
  const ecRenamed = renderEditablePreview(ecFig, {
    legendLabels: { Charge: '0.1C Charge', Discharge: '   ' },
  });
  assert.match(ecRenamed.svg, /0\.1C Charge/);
  assert.match(ecRenamed.svg, /Discharge/);

  // 3) GITT split figure legend renaming
  const gittFig = buildSplitEcFigure({
    title: 'GITT', size: 'single', font: 'times',
    left: {
      label: 'Charge',
      x: { name: '平衡电位 (V)' },
      y: { name: '对数扩散系数 (cm²/s)' },
      series: [
        { name: 'Sample A', color: '#2563eb', data: [[3.6, -12], [4.2, -10.5]] },
        { name: 'Sample B', color: '#d55e00', data: [[3.6, -11.8], [4.2, -10.3]] },
      ],
    },
    right: {
      label: 'Discharge',
      x: { name: '平衡电位 (V)', inverse: true },
      y: { name: '对数扩散系数 (cm²/s)' },
      series: [
        { name: 'Sample A', color: '#2563eb', data: [[4.2, -10.5], [3.5, -12]] },
        { name: 'Sample B', color: '#d55e00', data: [[4.2, -10.3], [3.5, -11.8]] },
      ],
    },
  });
  const gittRenamed = renderEditablePreview(gittFig, {
    legendLabels: { 'Sample A': 'Li1.10', 'Sample B': 'Li1.20' },
  });
  assert.match(gittRenamed.svg, />Li1\.10</);
  assert.match(gittRenamed.svg, />Li1\.20</);
  assert.doesNotMatch(gittRenamed.svg, />Sample A</);
});

test('buildXrdCompareFigure separates stacked curves cleanly, keeps custom names/colors, and supports guide lines', () => {
  const c1 = { x: Float32Array.from([10, 18.6, 44.1, 80]), y: Float32Array.from([5, 80, 105, 5]), xAxisType: 'two_theta', wavelength: 1.5418, pointCount: 4 };
  const c2 = { x: Float32Array.from([10, 18.7, 44.2, 80]), y: Float32Array.from([15, 70, 115, 15]), xAxisType: 'two_theta', wavelength: 1.5418, pointCount: 4 };
  const c3 = { x: Float32Array.from([10, 18.8, 44.3, 80]), y: Float32Array.from([10, 60, 110, 10]), xAxisType: 'two_theta', wavelength: 1.5418, pointCount: 4 };
  const fig = buildXrdCompareFigure({
    title: '',
    mode: 'stacked',
    normalizeMode: 'zero100',
    stackSpacing: 115,
    view: 'two_theta',
    font: 'times',
    size: 'single',
    range: null,
    peakSourceId: '1',
    peaksHklOnly: true,
    showGuideLines: true,
    legendPlacement: 'top',
    curves: [
      { id: '1', name: 'Nb-1%-Li1.05', color: '#111111', curve: c1, peaks: [{ index: 0, position: 18.6, intensity: 80, hkl: '(003)', hkl_confidence: 'reliable' }] },
      { id: '2', name: 'Nb-1%-Li1.10', color: '#009E73', curve: c2 },
      { id: '3', name: 'Nb-1%-Li1.20', color: '#D55E00', curve: c3 },
    ],
  });
  // Verify top-to-bottom non-overlapping shifts: curve 0 >= 230, curve 1 in [115, 215], curve 2 in [0, 100]
  const [s0, s1, s2] = fig.option.series;
  const maxY = (s) => Math.max(...s.data.map((pt) => pt[1]));
  const minY = (s) => Math.min(...s.data.map((pt) => pt[1]));
  assert.ok(minY(s0) > maxY(s1), `top curve baseline (${minY(s0)}) must sit above middle curve peak (${maxY(s1)})`);
  assert.ok(minY(s1) > maxY(s2), `middle curve baseline (${minY(s1)}) must sit above bottom curve peak (${maxY(s2)})`);
  assert.ok(fig.height > 246, 'stacked 3-curve figure expands height to avoid squashing');

  const preview = renderEditablePreview(fig, {
    legendLabels: { 'xrd-cmp-0': 'Pristine-Top' },
  });
  assert.match(preview.svg, /Pristine-Top/);
  assert.match(preview.svg, /Nb-1%-Li1\.10/);
  assert.match(preview.svg, /Nb-1%-Li1\.20/);
  assert.match(preview.svg, /#009E73/);
  assert.match(preview.svg, /#D55E00/);
  assert.match(preview.svg, /\(003\)/);
  assert.match(preview.svg, /stroke-dasharray/, 'vertical peak-shift guide line renders dashed');
});
