/** 出版图预览、排版与保存。单栏和双栏各自保留本次导出的手动布局。 */
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { Button, Segmented } from "../../components/controls";
import { useAppStore, useUiStore } from "../../stores";
import { t } from "../../i18n";
import type { FigureFont } from "../../services/figure";
import { FigureLayoutEditor } from "./FigureLayoutEditor";
import {
  renderEditablePreview,
  renderFigurePng,
  withPhysicalSize,
  type BuiltFigure,
  type FigureFormat,
  type FigureLayout,
  type FigureSize,
} from "./publication";

export interface ExportOutcome {
  ok: boolean;
  cancelled?: boolean;
  error?: string;
}

interface PublicationProps {
  open: boolean;
  onClose: () => void;
  title?: string;
  hint: string;
  savePng: (dataUrl: string) => Promise<ExportOutcome>;
  saveSvg: (svg: string) => Promise<ExportOutcome>;
}

export interface PublicationDialogProps extends PublicationProps {
  name: string;
  build: (size: FigureSize, font: FigureFont, figureTitle: string) => BuiltFigure | null;
  /** 外部参数改变时触发重新构图（如语言切换）。 */
  buildKey?: string;
  children?: ReactNode;
}

/** 电化学入口在打开时冻结曲线。父图悬停时重建的回调无需重新绘制预览。 */
export function PublicationDialog({ build, buildKey = "", name, children, ...props }: PublicationDialogProps) {
  const font = useAppStore((s) => s.figureFont);
  const [size, setSize] = useState<FigureSize>("single");
  const [figureTitle, setFigureTitle] = useState(name);
  useEffect(() => {
    if (props.open) setFigureTitle(name);
  }, [props.open, name]);
  const buildRef = useRef(build);
  buildRef.current = build;
  const figure = useMemo(() => {
    try {
      return buildRef.current(size, font, figureTitle);
    } catch {
      return null;
    }
  }, [size, font, figureTitle, buildKey]);
  return (
    <PublicationSheet
      {...props}
      figure={figure}
      size={size}
      onSizeChange={setSize}
      figureTitle={figureTitle}
      onFigureTitleChange={setFigureTitle}
    >
      {children}
    </PublicationSheet>
  );
}

interface PublicationSheetProps extends PublicationProps {
  figure: BuiltFigure | null;
  size: FigureSize;
  onSizeChange: (size: FigureSize) => void;
  figureTitle?: string;
  onFigureTitleChange?: (value: string) => void;
  initialFormat?: FigureFormat;
  children?: ReactNode;
}

const AUTO_LAYOUT: FigureLayout = {};

export function PublicationSheet({
  open, onClose, title = t.plot.exportTitle, hint, figure, size, onSizeChange,
  figureTitle, onFigureTitleChange, initialFormat = "png", savePng, saveSvg, children,
}: PublicationSheetProps) {
  const [format, setFormat] = useState<FigureFormat>(initialFormat);
  const [dpi, setDpi] = useState<300 | 600>(600);
  const [layouts, setLayouts] = useState<Partial<Record<FigureSize, FigureLayout>>>({});
  const layout = layouts[size] ?? AUTO_LAYOUT;
  const updateLayout = (next: FigureLayout) => {
    setLayouts((previous) => {
      const otherSize: FigureSize = size === "single" ? "double" : "single";
      const otherPrev = previous[otherSize];
      const sharedLegend: Pick<FigureLayout, "legendHidden" | "legendExcluded" | "legendLabels"> = {
        ...(next.legendHidden ? { legendHidden: true } : {}),
        ...(next.legendExcluded?.length ? { legendExcluded: next.legendExcluded } : {}),
        ...(next.legendLabels && Object.keys(next.legendLabels).length ? { legendLabels: next.legendLabels } : {}),
      };
      const otherNext: FigureLayout | undefined = otherPrev || Object.keys(sharedLegend).length
        ? {
            ...(otherPrev?.legend ? { legend: otherPrev.legend } : {}),
            ...(otherPrev?.peaks ? { peaks: otherPrev.peaks } : {}),
            ...sharedLegend,
          }
        : undefined;
      return {
        ...previous,
        [size]: next,
        ...(otherNext ? { [otherSize]: otherNext } : {}),
      };
    });
  };
  const [busy, setBusy] = useState(false);
  const preview = useMemo(() => {
    if (!figure) return null;
    try {
      return renderEditablePreview(figure, layout);
    } catch {
      return null;
    }
  }, [figure, layout]);

  async function save() {
    if (!figure || !preview || busy) return;
    const notify = useUiStore.getState().showToast;
    setBusy(true);
    try {
      const result = format === "svg"
        ? await saveSvg(withPhysicalSize(preview.svg, figure.widthMm, figure.heightMm, figure.width, figure.height))
        : await savePng(renderFigurePng(figure.option, figure.width, figure.height, dpi / 96, layout));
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
        <Dialog.Content aria-describedby={undefined} className="fixed left-1/2 top-1/2 z-50 w-[820px] max-w-[94vw] max-h-[94dvh] -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-[var(--radius-dialog)] bg-[var(--bg-panel)] p-5 shadow-[var(--shadow-dialog)]">
          <Dialog.Title className="text-[17px] font-semibold">{title}</Dialog.Title>
          {figure && preview ? (
            <FigureLayoutEditor key={size} figure={figure} preview={preview} layout={layout}
              onChange={updateLayout} />
          ) : (
            <div role="status" className="flex h-40 items-center justify-center text-[12px]">{t.plot.exportFailed}</div>
          )}
          {onFigureTitleChange && (
            <label className="mt-3 flex items-center gap-2 text-[12px] text-[var(--text-secondary)]">
              <span className="shrink-0">{t.plot.exportFigureTitle}</span>
              <input
                type="text"
                aria-label={t.plot.exportFigureTitle}
                placeholder={t.plot.exportFigureTitlePlaceholder}
                value={figureTitle ?? ""}
                onChange={(event) => onFigureTitleChange(event.target.value)}
                className="min-w-0 flex-1 rounded-[var(--radius-input)] border border-[var(--divider)] bg-[var(--bg-elevated)] px-2.5 py-1 text-[12px] text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
              />
            </label>
          )}
          <div className="mt-3 flex flex-wrap items-center gap-x-6 gap-y-2 text-[12px] text-[var(--text-secondary)]">
            <span className="flex items-center gap-2">
              {t.plot.exportSize}
              <Segmented value={size} onChange={onSizeChange} options={[
                { value: "single", label: t.plot.exportSingle }, { value: "double", label: t.plot.exportDouble },
              ]} />
            </span>
            <span className="flex items-center gap-2">
              {t.plot.exportFormat}
              <Segmented value={format} onChange={setFormat} options={[
                { value: "png", label: "PNG" }, { value: "svg", label: "SVG" },
              ]} />
            </span>
            {format === "png" && (
              <span className="flex items-center gap-2">
                {t.ecPlot.exportDpi}
                <Segmented value={String(dpi)} onChange={(v) => setDpi(v === "300" ? 300 : 600)} options={[
                  { value: "300", label: t.ecPlot.dpi300 }, { value: "600", label: t.ecPlot.dpi600 },
                ]} />
              </span>
            )}
            {children}
          </div>
          <div className="mt-2 text-[11px] text-[var(--text-tertiary)]">{hint}</div>
          <div className="mt-4 flex justify-end gap-2">
            <Button onClick={onClose}>{t.plot.exportCancel}</Button>
            <Button kind="primary" onClick={() => void save()} disabled={!preview || busy}>
              {busy ? t.plot.exportBusy : t.plot.exportConfirm}
            </Button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
