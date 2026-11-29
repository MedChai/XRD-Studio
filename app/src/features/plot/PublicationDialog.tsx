/** 出版图导出对话框(XRD / 电化学共用外壳)。
 *
 *  只负责:尺寸/格式选择、SVG 预览、调用渲染与保存回调。
 *  图怎么画由调用方通过 `build(size, font)` 决定 —— XRD 有峰标签/缩放,
 *  电化学有对数轴/双轴,Nyquist 还要等比例,这些差异留在各自模块里。
 */

import { useEffect, useMemo, useRef, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { Button, Segmented } from "../../components/controls";
import { useAppStore, useUiStore } from "../../stores";
import { t } from "../../i18n";
import type { FigureFont } from "../../services/figure";
import {
  renderFigurePng,
  renderFigureSvg,
  withPhysicalSize,
  type BuiltFigure,
  type FigureFormat,
  type FigureSize,
} from "./publication";

export interface ExportOutcome {
  ok: boolean;
  cancelled?: boolean;
  error?: string;
}

export interface PublicationDialogProps {
  open: boolean;
  onClose: () => void;
  /** 对话框标题(默认「导出 XRD 图」)。 */
  title?: string;
  /** 文件名片段(不含扩展名),同时作为默认图标题。 */
  name: string;
  hint: string;
  /** 打开期间数据应已冻结:本对话框只在尺寸/字体变化时重算。 */
  build: (size: FigureSize, font: FigureFont) => BuiltFigure | null;
  savePng: (dataUrl: string) => Promise<ExportOutcome>;
  saveSvg: (svg: string) => Promise<ExportOutcome>;
}

export function PublicationDialog({
  open,
  onClose,
  title = t.plot.exportTitle,
  hint,
  build,
  savePng,
  saveSvg,
}: PublicationDialogProps) {
  const font = useAppStore((s) => s.figureFont);
  const [size, setSize] = useState<FigureSize>("single");
  const [format, setFormat] = useState<FigureFormat>("png");
  const [preview, setPreview] = useState<string>();
  const [busy, setBusy] = useState(false);

  // 回调每次渲染都是新函数;用 ref 取最新值,useMemo 只跟随尺寸/字体,
  // 避免父组件悬停重渲染时反复重算上万点的 SSR。
  const buildRef = useRef(build);
  buildRef.current = build;

  const figure = useMemo(() => {
    try {
      return buildRef.current(size, font);
    } catch {
      return null;
    }
  }, [size, font]);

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
    if (!figure || busy) return;
    const notify = useUiStore.getState().showToast;
    setBusy(true);
    try {
      const result =
        format === "svg"
          ? await saveSvg(
              withPhysicalSize(
                renderFigureSvg(figure.option, figure.width, figure.height),
                figure.widthMm,
                figure.heightMm,
                figure.width,
                figure.height,
              ),
            )
          : await savePng(renderFigurePng(figure.option, figure.width, figure.height));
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
        <Dialog.Content className="fixed left-1/2 top-1/2 z-50 w-[820px] max-w-[94vw] max-h-[94dvh] -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-[var(--radius-dialog)] bg-[var(--bg-panel)] p-5 shadow-[var(--shadow-dialog)]">
          <Dialog.Title className="text-[17px] font-semibold">{title}</Dialog.Title>

          <div className="mt-3 rounded-[var(--radius-panel)] border border-[var(--divider)] bg-white p-2">
            {preview ? (
              <img
                src={preview}
                alt={t.plot.exportTitle}
                className="mx-auto block max-h-[60vh] max-w-full object-contain"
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
          </div>

          <div className="mt-2 text-[11px] text-[var(--text-tertiary)]">{hint}</div>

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
