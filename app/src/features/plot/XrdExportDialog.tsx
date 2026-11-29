/** 导出 XRD 出版图:预览 + 尺寸/格式/峰标/缩放范围。 */

import { useEffect, useMemo, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { Button, Segmented } from "../../components/controls";
import {
  useAnalysisStore,
  useAppStore,
  usePlotStore,
  useProjectStore,
  useSelectionStore,
  useUiStore,
} from "../../stores";
import { exportFigure, exportFigureSvg } from "../../services/exports";
import { t } from "../../i18n";
import {
  buildXrdFigure,
  renderFigurePng,
  renderFigureSvg,
  withPhysicalSize,
  type FigureFormat,
  type FigureSize,
} from "./publication";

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
  const [format, setFormat] = useState<FigureFormat>(initialFormat);
  const [labels, setLabels] = useState(showLabels);
  const [useZoom, setUseZoom] = useState(false);
  const [preview, setPreview] = useState<string>();
  const [busy, setBusy] = useState(false);

  const view = curve && curve.xAxisType === "generic" ? "generic" : xView;

  const figure = useMemo(() => {
    if (!curve) return null;
    try {
      return buildXrdFigure({
        curve,
        peaks,
        compare: compareCurves.map((item) => ({ name: item.name, curve: item.curve })),
        mode,
        view,
        font,
        size,
        showPeaks: labels,
        range: useZoom && zoom ? [zoom.from, zoom.to] : null,
        title: sampleName ?? "",
      });
    } catch {
      return null;
    }
  }, [curve, peaks, compareCurves, mode, view, font, size, labels, useZoom, zoom, sampleName]);

  // 预览用 SVG(矢量、白底),与导出的 PNG/SVG 是同一份 option。
  useEffect(() => {
    if (!figure) {
      setPreview(undefined);
      return;
    }
    try {
      const svg = renderFigureSvg(figure.option, figure.width, figure.height);
      setPreview(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`);
    } catch {
      setPreview(undefined);
    }
  }, [figure]);

  async function save() {
    if (!figure || !curve || busy) return;
    const notify = useUiStore.getState().showToast;
    setBusy(true);
    try {
      const name = sampleName || "XRD";
      const result = format === "svg"
        ? await exportFigureSvg(
            name,
            withPhysicalSize(
              renderFigureSvg(figure.option, figure.width, figure.height),
              figure.widthMm,
              figure.heightMm,
              figure.width,
              figure.height,
            ),
          )
        : datasetId != null
          ? await exportFigure(
              datasetId,
              name,
              renderFigurePng(figure.option, figure.width, figure.height),
            )
          : { ok: false, error: t.plot.exportNoDataset };
      if (result.ok) {
        notify("success", t.command.exportSuccess);
        onClose();
      } else if (!result.cancelled) {
        notify("error", result.error ?? t.plot.exportFailed);
      }
    } catch (error) {
      notify("error", error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog.Root open={open} onOpenChange={(value) => { if (!value) onClose(); }}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-black/25 backdrop-blur-[2px]" />
        <Dialog.Content className="fixed left-1/2 top-1/2 z-50 w-[820px] max-w-[94vw] -translate-x-1/2 -translate-y-1/2 rounded-[var(--radius-dialog)] bg-[var(--bg-panel)] p-5 shadow-[var(--shadow-dialog)]">
          <Dialog.Title className="text-[17px] font-semibold">{t.plot.exportTitle}</Dialog.Title>

          <div className="mt-3 rounded-[var(--radius-panel)] border border-[var(--divider)] bg-white p-2">
            {preview ? (
              <img
                src={preview}
                alt={t.plot.exportTitle}
                className="mx-auto block max-h-[60vh] max-w-full"
                // 单栏印刷尺寸只有 85 mm,原尺寸预览太小;SVG 是矢量,放大不失真
                style={{ width: size === "single" ? 520 : "100%" }}
              />
            ) : (
              <div className="flex h-40 items-center justify-center text-[12px] text-[#666]">
                {t.plot.exportPreview}
              </div>
            )}
          </div>

          <div className="mt-3 flex flex-wrap items-center gap-x-6 gap-y-2 text-[12px] text-[var(--text-secondary)]">
            <span className="flex items-center gap-2">
              {t.plot.exportSize}
              <Segmented
                value={size}
                onChange={setSize}
                options={[
                  { value: "single", label: t.plot.exportSingle },
                  { value: "double", label: t.plot.exportDouble },
                ]}
              />
            </span>
            <span className="flex items-center gap-2">
              {t.plot.exportFormat}
              <Segmented
                value={format}
                onChange={setFormat}
                options={[
                  { value: "png", label: "PNG 600 dpi" },
                  { value: "svg", label: "SVG" },
                ]}
              />
            </span>
            <label className="flex items-center gap-1.5">
              <input type="checkbox" checked={labels} onChange={(event) => setLabels(event.target.checked)} />
              {t.plot.exportPeakLabels}
            </label>
            <label className="flex items-center gap-1.5" title={t.plot.exportUseZoomHint}>
              <input type="checkbox" checked={useZoom} onChange={(event) => setUseZoom(event.target.checked)} />
              {t.plot.exportUseZoom}
            </label>
          </div>

          <div className="mt-2 text-[11px] text-[var(--text-tertiary)]">{t.plot.exportHint}</div>

          <div className="mt-4 flex justify-end gap-2">
            <Button onClick={onClose}>{t.plot.exportCancel}</Button>
            <Button kind="primary" onClick={() => void save()} disabled={!figure || busy}>
              {busy ? t.plot.exportBusy : t.plot.exportConfirm}
            </Button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
