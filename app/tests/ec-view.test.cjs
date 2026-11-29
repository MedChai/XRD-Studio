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
const { dualBandBounds } = load('plot/axisBounds.ts');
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
