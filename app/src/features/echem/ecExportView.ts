import type { ECharts } from "echarts";

type Range = [number, number];
export type EcExportView = { x: Range; y: Range[]; selected: Record<string, boolean> };

// getOption() contains configured bounds and zoom percentages, not the final value
// range after zoom, pan and tick rounding. Read the resolved linear scales instead.
// ECharts 6 exposes getModel() at runtime but omits it from the public declarations.
interface AxesModel {
  getComponent(type: "xAxis" | "yAxis", index: number): { axis: { scale: { getExtent(): Range } } };
  getComponent(type: "legend"): { option: { selected?: Record<string, boolean> } } | undefined;
}
function modelOf(chart: ECharts) {
  return (chart as unknown as { getModel(): AxesModel }).getModel();
}
export function legendSelection(chart: ECharts) {
  return modelOf(chart).getComponent("legend")?.option.selected ?? {};
}
export function captureEcView(chart: ECharts, axisCount: number): EcExportView {
  const model = modelOf(chart);
  const range = (type: "xAxis" | "yAxis", i: number): Range => {
    const [lo, hi] = model.getComponent(type, i).axis.scale.getExtent();
    return [lo, hi];
  };
  return { x: range("xAxis", 0), y: Array.from({ length: axisCount }, (_, i) => range("yAxis", i)),
    selected: { ...legendSelection(chart) } };
}
