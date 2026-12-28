/** 电化学曲线(EcLineChart)的出版导出包装。
 *
 *  将 EcSeries 与 EcPlotStyle 完整透传至 PublicationDialog / buildEcFigure，
 *  保证线宽、散点大小、零线、峰位标注线、图例位置与中/英文标签所见即所得。
 */

import { useState } from "react";
import { Segmented } from "../../components/controls";
import { t } from "../../i18n";
import { exportEcFigure, exportFigureSvg } from "../../services/exports";
import { buildEcFigure } from "../plot/publication";
import { PublicationDialog } from "../plot/PublicationDialog";
import type { EcChartMode, EcSeries } from "./EcLineChart";
import type { EcExportView } from "./ecExportView";
import type { DqdvUnitStyle, EcMarkLine, EcPlotStyle, PlotLanguage } from "./plotStyle";

export interface EcExportDialogProps {
  open: boolean;
  onClose: () => void;
  /** 文件名片段,同时作为图内标题。 */
  name: string;
  series: EcSeries[];
  view: EcExportView;
  mode: EcChartMode;
  xName: string;
  y1Name: string;
  y2Name?: string;
  y1Scale?: "value" | "log";
  formatY1?: (value: number) => string;
  y2Percent?: boolean;
  formatX?: (value: number) => string;
  xMinInterval?: number;
  xInterval?: number;
  y1Interval?: number;
  zeroLine?: boolean;
  markLines?: EcMarkLine[];
  plotStyle?: Partial<EcPlotStyle>;
  metadata?: Record<string, unknown>;
}

export function EcExportDialog(props: EcExportDialogProps) {
  const { open, onClose, name } = props;

  // 打开时冻结一次数据:对话框存续期间父组件可能因悬停/定位重渲染并重建 series。
  const [snapshot] = useState(() => ({
    series: props.series,
    view: props.view,
    accent: getComputedStyle(document.documentElement).getPropertyValue("--accent").trim(),
    mode: props.mode,
    xName: props.xName,
    y1Name: props.y1Name,
    y2Name: props.y2Name,
    y1Scale: props.y1Scale,
    formatY1: props.formatY1,
    y2Percent: props.y2Percent,
    formatX: props.formatX,
    xMinInterval: props.xMinInterval,
    xInterval: props.xInterval,
    y1Interval: props.y1Interval,
    zeroLine: props.zeroLine ?? props.plotStyle?.zeroLine ?? false,
    markLines: props.markLines,
    plotStyle: props.plotStyle,
    metadata: props.metadata,
  }));

  const [language, setLanguage] = useState<PlotLanguage>(snapshot.plotStyle?.language ?? "en");
  const [dqdvUnitStyle, setDqdvUnitStyle] = useState<DqdvUnitStyle>(snapshot.plotStyle?.dqdvUnitStyle ?? "slash");
  const isDqdv = /mAh\/g\/V|mAh\/\(g·V\)/i.test(snapshot.y1Name);

  return (
    <PublicationDialog
      open={open}
      onClose={onClose}
      title={t.plot.exportEcTitle}
      name={name}
      hint={t.plot.exportEcHint}
      buildKey={`${language}:${dqdvUnitStyle}`}
      build={(size, font, figureTitle) =>
        buildEcFigure({
          title: figureTitle,
          view: snapshot.view,
          language,
          dqdvUnitStyle,
          lineWidthPx: snapshot.plotStyle?.lineWidth,
          symbolSizePx: snapshot.plotStyle?.symbolSize,
          legendPosition: snapshot.plotStyle?.legendPosition,
          zeroLine: snapshot.zeroLine,
          markLines: snapshot.markLines,
          series: snapshot.series.map((item) => ({
            name: item.name,
            data: item.data,
            color: item.color ?? snapshot.accent,
            dashed: item.dashed,
            lineType: item.lineType,
            hollow: item.hollow,
            symbol: item.symbol,
            showSymbol: snapshot.mode === "lineAndPoints",
            scatter: snapshot.mode === "scatter",
            yAxisIndex: item.yAxisIndex,
            kind: item.kind,
          })),
          x: {
            name: snapshot.xName,
            formatter: snapshot.formatX,
            minInterval: snapshot.xMinInterval,
            interval: snapshot.xInterval,
          },
          y: {
            name: snapshot.y1Name,
            type: snapshot.y1Scale,
            interval: snapshot.y1Interval,
            formatter: snapshot.y1Scale === "log" ? undefined : snapshot.formatY1,
          },
          y2: snapshot.y2Name
            ? {
                name: snapshot.y2Name,
                formatter: snapshot.y2Percent
                  ? (value: number) => `${(value * 100).toFixed(0)}%`
                  : undefined,
              }
            : undefined,
          size,
          font,
        })
      }
      savePng={(dataUrl) => exportEcFigure(name, dataUrl, snapshot.metadata)}
      saveSvg={(svg) => exportFigureSvg(name, svg)}
    >
      <span className="flex items-center gap-2">
        {t.ecPlot.labelLang}
        <Segmented<PlotLanguage>
          value={language}
          onChange={setLanguage}
          options={[
            { value: "zh", label: t.ecPlot.langZh },
            { value: "en", label: t.ecPlot.langEn },
          ]}
        />
      </span>
      {isDqdv && language === "en" && (
        <span className="flex items-center gap-2">
          <Segmented<DqdvUnitStyle>
            value={dqdvUnitStyle}
            onChange={setDqdvUnitStyle}
            options={[
              { value: "slash", label: "mAh/g/V" },
              { value: "superscript", label: "mAh g⁻¹ V⁻¹" },
            ]}
          />
        </span>
      )}
    </PublicationDialog>
  );
}
