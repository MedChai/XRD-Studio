const assert = require('node:assert/strict');
const test = require('node:test');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const ts = require('typescript');
const echarts = require('echarts');

function load(relative) {
  const { outputText } = ts.transpileModule(readFileSync(join(__dirname, '../src/features', relative), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const exports = {};
  new Function('exports', outputText)(exports);
  return exports;
}
const {
  dualBandBounds,
  filterSeriesByXRange,
  paddedValueBounds,
  parseAxisRange,
  resolveXBounds,
  visibleYBounds,
} = load('plot/axisBounds.ts');
const { captureEcView } = load('echem/ecExportView.ts');

test('axis limits place actual readings in separate halves, including negative, constant, zero and missing values', () => {
  for (const readings of [[35, 90, 0, 101], [-3, 4, -0.1, 0.2], [85, 85, 0, 0], [null, null, null, null]]) {
    const series = [0, 1].map(i => ({ yAxisIndex: i, data: [[5, readings[i * 2]], [210, readings[i * 2 + 1]]] }));
    const axes = dualBandBounds(series);
    for (const {yAxisIndex: i, data} of series) {
      const {min, max} = axes[i];
      assert.ok(Number.isFinite(min) && Number.isFinite(max) && min < max);
      for (const [,y] of data) {
        if (y == null) continue;
        const position = (y - min) / (max - min);
        assert.ok(i ? position > 0.5 && position < 1 : position > 0 && position < 0.5);
      }
    }
  }
});

test('export freezes resolved x and both y scales plus legend selection after zoom and pan', () => {
  const chart = echarts.init(null, null, { renderer: 'svg', ssr: true, width: 800, height: 480 });
  try {
    const series = [0, 1].map(i => ({name: `curve${i}`, type: 'line', yAxisIndex: i, data: [[5, 35], [210, 98]]}));
    chart.setOption({animation: false, grid: {top:40,bottom:40,outerBoundsMode:'none'}, legend: {}, xAxis: {type:'value',min:1,max:211},
      yAxis: dualBandBounds(series).map((b,i)=>({...b,type:'value',position:i?'right':'left'})), series,
      dataZoom:[{type:'inside',xAxisIndex:0,filterMode:'none'}, {type:'inside',yAxisIndex:[0,1],filterMode:'none'}],
    });
    chart.dispatchAction({type:'dataZoom',dataZoomIndex:0,start:25,end:75});
    chart.dispatchAction({type:'dataZoom',dataZoomIndex:1,start:10,end:90});
    chart.dispatchAction({type:'legendUnSelect', name:'curve1'});
    const snapshot = captureEcView(chart, 2);
    assert.deepEqual(snapshot.x,[53.5,158.5]);
    assert.equal(snapshot.selected.curve1,false);
    for (const [i,r] of snapshot.y.entries()) {
      const full = dualBandBounds(series)[i];
      assert.ok(r[0] > full.min && r[1] < full.max);
      // ECharts rounds zoom bounds. The exported range must match the actual frame edges.
      assert.ok(Math.abs(chart.convertToPixel({yAxisIndex:i}, r[0]) - 440) < 1e-6);
      assert.ok(Math.abs(chart.convertToPixel({yAxisIndex:i}, r[1]) - 40) < 1e-6);
    }
    chart.dispatchAction({type:'legendSelect', name:'curve1'});
    chart.dispatchAction({type:'dataZoom',start:0,end:100});
    assert.equal(snapshot.selected.curve1,false);
    assert.deepEqual(snapshot.x,[53.5,158.5]);
  } finally {chart.dispose();}
});

test('parseAxisRange validates numeric, ordered, and optional positive-only bounds', () => {
  assert.deepEqual(parseAxisRange('', ''), { range: undefined, invalid: '' });
  assert.deepEqual(parseAxisRange('3.5', '4.3'), { range: { min: 3.5, max: 4.3 }, invalid: '' });
  assert.deepEqual(parseAxisRange('3.5', ''), { range: { min: 3.5, max: undefined }, invalid: '' });
  assert.deepEqual(parseAxisRange('', '4.3'), { range: { min: undefined, max: 4.3 }, invalid: '' });
  assert.equal(parseAxisRange('4.3', '3.5').range, undefined);
  assert.match(parseAxisRange('4.3', '3.5').invalid, /小于/);
  assert.equal(parseAxisRange('abc', '4.3').range, undefined);
  assert.match(parseAxisRange('abc', '4.3').invalid, /有效数值/);
  assert.equal(parseAxisRange('0', '10', { positiveOnly: true }).range, undefined);
});

test('resolveXBounds and visibleYBounds clip to custom potential window in both linear and log scales', () => {
  const series = [
    {
      yAxisIndex: 0,
      data: [
        [2.9, 1e-14],
        [3.6, 2e-12],
        [4.0, 5e-11],
        [4.2, 8e-11],
        [4.5, 1e-9],
      ],
    },
  ];
  const xRange = { min: 3.5, max: 4.3 };
  const logBounds = visibleYBounds(series, xRange, { log: true });
  assert.deepEqual(logBounds, { min: 1e-12, max: 1e-10 });

  const linSeries = [{ yAxisIndex: 0, data: [[2.9, -14], [3.6, -11.7], [4.2, -10.1], [4.5, -9]] }];
  const linBounds = visibleYBounds(linSeries, xRange);
  assert.ok(linBounds && linBounds.min > -12 && linBounds.max < -9.9);

  const filtered = filterSeriesByXRange(linSeries, xRange);
  assert.deepEqual(filtered[0].data, [[3.6, -11.7], [4.2, -10.1]]);

  const resolved = resolveXBounds(paddedValueBounds(), { min: 3.5 });
  assert.equal(resolved.min, 3.5);
  assert.equal(typeof resolved.max, 'function');
  assert.ok(resolved.max({ min: 2.9, max: 4.2 }) > 4.2);
  // Even if user enters min larger than data max, resolved max stays strictly greater than min
  assert.ok(resolved.max({ min: 2.9, max: 3.2 }) > 3.5);
});

test('custom potential range freezes exact bounds on normal and inverted ECharts axes', () => {
  const chart = echarts.init(null, null, { renderer: 'svg', ssr: true, width: 640, height: 320 });
  try {
    const xRange = { min: 3.5, max: 4.3 };
    const xBounds = resolveXBounds(paddedValueBounds(), xRange);
    const data = [[3.0, -13], [3.6, -11.5], [4.2, -10.5], [4.4, -12.8]];
    const yBounds = visibleYBounds([{ yAxisIndex: 0, data }], xRange);
    chart.setOption({
      animation: false,
      grid: { top: 20, bottom: 30, left: 50, right: 20 },
      xAxis: { type: 'value', scale: true, inverse: true, ...xBounds },
      yAxis: { type: 'value', scale: true, ...yBounds },
      series: [{ name: 'Discharge', type: 'line', data }],
    });
    const snapshot = captureEcView(chart, 1);
    assert.deepEqual(snapshot.x, [3.5, 4.3]);
    assert.ok(snapshot.y[0][0] > -12 && snapshot.y[0][1] < -10.2);
  } finally {
    chart.dispose();
  }
});
