/** 电化学曲线(EcLineChart)的出版导出包装。
 *
 *  只把 EcSeries 翻译成出版图的数据模型;对话框外壳、尺寸/格式与渲染
 *  统一走 PublicationDialog,保证与 XRD 图同一套版式。 */

import { useState } from "react";
import { t } from "../../i18n";
import { exportEcFigure, exportFigureSvg } from "../../services/exports";
import { buildEcFigure } from "../plot/publication";
import { PublicationDialog } from "../plot/PublicationDialog";
import type { EcChartMode, EcSeries } from "./EcLineChart";
import type { EcExportView } from "./ecExportView";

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
  metadata?: Record<string, unknown>;
}

export function EcExportDialog(props: EcExportDialogProps) {
  const { open, onClose, name } = props;

  // 打开时冻结一次数据:对话框存续期间父组件可能因悬停/定位重渲染并
  // 重建 series,预览没必要跟着重算。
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
    metadata: props.metadata,
  }));

  return (
    <PublicationDialog
      open={open}
      onClose={onClose}
      title={t.plot.exportEcTitle}
      name={name}
      hint={t.plot.exportEcHint}
      build={(size, font, figureTitle) =>
        buildEcFigure({
          title: figureTitle,
          view: snapshot.view,
          series: snapshot.series.map((item) => ({
            name: item.name,
            data: item.data,
            color: item.color ?? snapshot.accent,
            dashed: item.dashed,
            hollow: item.hollow,
            symbol: item.symbol,
            showSymbol: snapshot.mode === "lineAndPoints",
            scatter: snapshot.mode === "scatter",
            yAxisIndex: item.yAxisIndex,
            kind: item.kind,
          })),
          x: { name: snapshot.xName, formatter: snapshot.formatX, minInterval: snapshot.xMinInterval },
          y: {
            name: snapshot.y1Name,
            type: snapshot.y1Scale,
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
    />
  );
}
