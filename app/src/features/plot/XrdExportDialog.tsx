/** XRD 出版图使用采集窗口、峰标和当前对比谱构图，再进入共用排版预览。 */
import { useEffect, useMemo, useState } from "react";
import { useAnalysisStore, useAppStore, usePlotStore, useProjectStore, useSelectionStore } from "../../stores";
import { exportFigure, exportFigureSvg } from "../../services/exports";
import { t } from "../../i18n";
import { buildXrdFigure, type FigureFormat, type FigureSize } from "./publication";
import { PublicationSheet } from "./PublicationDialog";

export function XrdExportDialog({ open, initialFormat, onClose }: {
  open: boolean;
  initialFormat: FigureFormat;
  onClose: () => void;
}) {
  const curve = useAnalysisStore((s) => s.curve);
  const peaks = useAnalysisStore((s) => s.peaks);
  const datasetId = useAnalysisStore((s) => s.loadedDatasetId);
  const compareCurves = usePlotStore((s) => s.compareCurves);
  const mode = usePlotStore((s) => s.mode);
  const xView = usePlotStore((s) => s.xView);
  const showLabels = usePlotStore((s) => s.showLabels);
  const zoom = usePlotStore((s) => s.zoom);
  const font = useAppStore((s) => s.figureFont);
  const sampleId = useSelectionStore((s) => s.sampleId);
  const sampleName = useProjectStore((s) => s.samples.find((item) => item.id === sampleId)?.name);
  const [size, setSize] = useState<FigureSize>("single");
  const [labels, setLabels] = useState(showLabels);
  const [useZoom, setUseZoom] = useState(false);
  const [figureTitle, setFigureTitle] = useState(sampleName ?? "");
  useEffect(() => {
    if (open) setFigureTitle(sampleName ?? "");
  }, [open, sampleName]);
  const view = curve?.xAxisType === "generic" ? "generic" : xView;

  const figure = useMemo(() => {
    if (!curve) return null;
    try {
      return buildXrdFigure({
        curve, peaks, compare: compareCurves.map((item) => ({ name: item.name, curve: item.curve, color: item.color })),
        mode, view, font, size, showPeaks: labels, range: useZoom && zoom ? [zoom.from, zoom.to] : null,
        title: figureTitle,
      });
    } catch {
      return null;
    }
  }, [curve, peaks, compareCurves, mode, view, font, size, labels, useZoom, zoom, figureTitle]);

  const name = sampleName || "XRD";
  return (
    <PublicationSheet key={datasetId} open={open} onClose={onClose} hint={t.plot.exportHint}
      size={size} onSizeChange={setSize} initialFormat={initialFormat} figure={figure}
      figureTitle={figureTitle} onFigureTitleChange={setFigureTitle}
      saveSvg={(svg) => exportFigureSvg(name, svg)}
      savePng={async (url) => datasetId != null ? exportFigure(datasetId, name, url) : { ok: false, error: t.plot.exportNoDataset }}>
      <label className="flex items-center gap-1.5">
        <input type="checkbox" checked={labels} onChange={(event) => setLabels(event.target.checked)} />
        {t.plot.exportPeakLabels}
      </label>
      <label className="flex items-center gap-1.5" title={t.plot.exportUseZoomHint}>
        <input type="checkbox" checked={useZoom} onChange={(event) => setUseZoom(event.target.checked)} />
        {t.plot.exportUseZoom}
      </label>
    </PublicationSheet>
  );
}
