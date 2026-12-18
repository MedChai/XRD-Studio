/** 出版图的编辑层与 SVG 分离：导出的图不含选框，拖动时也不重画谱线。 */
import { useId, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { X } from "lucide-react";
import { Button } from "../../components/controls";
import { t } from "../../i18n";
import type { BuiltFigure, FigureLayout, renderEditablePreview } from "./publication";

type Preview = ReturnType<typeof renderEditablePreview>;
type Target = Preview["targets"][number];
type Box = Pick<Target, "x" | "y" | "width" | "height">;
type Action = "move" | "scale" | "left" | "right";
type Point = { x: number; y: number };
type Frame = Box & { scale: number; wrapWidth?: number };
interface Props {
  figure: BuiltFigure;
  preview: Preview;
  layout: FigureLayout;
  onChange: (layout: FigureLayout) => void;
}

const MIN_SCALE = 0.5, MAX_SCALE = 3, MIN_WIDTH = 24;
const clamp = (n: number, lo: number, hi: number) => Math.max(lo, Math.min(n, hi));
const clampToPage = (n: number, size: number, page: number) => clamp(n, 0, page - size);

function frameOf(target: Target, layout: FigureLayout): Frame {
  const legend = target.id === "legend" ? layout.legend : undefined;
  return { ...target, scale: legend?.scale ?? 1, wrapWidth: legend?.width };
}

/** 位移、换行宽度与字号都是页面像素；屏幕缩放仅发生在指针输入和 CSS 输出两端。 */
function adjust(start: Frame, action: Action, dx: number, dy: number, page: Pick<BuiltFigure, "width" | "height">): Frame {
  const { x, y, width: w, height: h } = start;
  if (action === "move") return { ...start, x: clampToPage(x + dx, w, page.width), y: clampToPage(y + dy, h, page.height) };
  if (action === "scale") {
    // 将指针投影到对角线，使沿任何方向拖角都保持长宽比。
    const ratio = clamp(1 + (dx * w + dy * h) / Math.max(1, w*w + h*h), MIN_SCALE / start.scale,
      Math.min(MAX_SCALE / start.scale, page.width / w, page.height / h));
    const width = w * ratio, height = h * ratio;
    return { x: clampToPage(x, width, page.width), y: clampToPage(y, height, page.height), width, height,
      scale: start.scale * ratio, wrapWidth: start.wrapWidth === undefined ? undefined : start.wrapWidth * ratio };
  }
  const left = action === "left";
  const width = clamp(w + (left ? -dx : dx), Math.min(MIN_WIDTH, w), left ? x + w : page.width - x);
  return { ...start, x: left ? x + w - width : x, width, wrapWidth: width };
}

interface Gesture {
  pointerId: number;
  control: HTMLElement;
  target: Target;
  action: Action;
  start: Frame;
  origin: Point;
  preview: Preview;
}

export function FigureLayoutEditor({ figure, preview, layout, onChange }: Props) {
  const [selected, select] = useState<string | null>(null);
  const [ghost, setGhost] = useState<Frame | null>(null);
  const page = useRef<HTMLDivElement>(null);
  const gesture = useRef<Gesture | null>(null);
  const hintId = useId();
  const src = useMemo(() => `data:image/svg+xml;charset=utf-8,${encodeURIComponent(preview.svg)}`, [preview.svg]);
  const legend = preview.targets.find(target => target.id === "legend");

  function pagePoint(e: PointerEvent): Point | null {
    const rect = page.current?.getBoundingClientRect();
    if (!rect?.width || !rect.height) return null;
    return { x: (e.clientX - rect.left) * figure.width / rect.width, y: (e.clientY - rect.top) * figure.height / rect.height };
  }

  function commit(target: Target, frame: Frame) {
    const { x, y, scale, wrapWidth: width } = frame;
    if (target.id === "legend") onChange({ ...layout, legend: { x, y, scale, ...(width !== undefined ? { width } : {}) } });
    else onChange({ ...layout, peaks: { ...layout.peaks, [target.id]: { x, y } } });
  }

  function begin(e: PointerEvent<HTMLElement>, target: Target, action: Action) {
    const origin = pagePoint(e);
    if (!origin || gesture.current || !e.isPrimary || e.button !== 0) return;
    e.preventDefault();
    const control = e.currentTarget;
    control.focus({ preventScroll: true });
    control.setPointerCapture(e.pointerId);
    select(target.id);
    gesture.current = { pointerId: e.pointerId, control, target, action, start: frameOf(target, layout), origin, preview };
  }

  function end() {
    const g = gesture.current;
    gesture.current = null;
    setGhost(null);
    if (g?.control.hasPointerCapture(g.pointerId)) g.control.releasePointerCapture(g.pointerId);
  }

  function track(e: PointerEvent, release: boolean) {
    const g = gesture.current;
    if (!g || e.pointerId !== g.pointerId) return;
    const p = pagePoint(e);
    if (g.preview !== preview || !p) { end(); return; }
    const dx = p.x - g.origin.x, dy = p.y - g.origin.y;
    const next = dx || dy ? adjust(g.start, g.action, dx, dy, figure) : g.start;
    const changed = next.x !== g.start.x || next.y !== g.start.y || next.width !== g.start.width || next.height !== g.start.height;
    if (release) {
      end();
      if (changed) commit(g.target, next);
    } else setGhost(changed ? next : null);
  }

  function hideLegend() {
    end();
    select(null);
    onChange({ ...layout, legendHidden: true });
  }

  function excludeLegendItem(id: string) {
    const next = [...new Set([...(layout.legendExcluded ?? []), id])];
    if (next.length >= preview.legendItems.length) select(null);
    onChange({ ...layout, legendExcluded: next });
  }

  function renameLegendItem(id: string, value: string) {
    onChange({
      ...layout,
      legendLabels: { ...(layout.legendLabels ?? {}), [id]: value },
    });
  }

  function cleanupLegendItemName(id: string, value: string, defaultLabel: string) {
    const trimmed = value.trim();
    if (!trimmed || trimmed === defaultLabel) {
      const next = { ...(layout.legendLabels ?? {}) };
      delete next[id];
      const { legendLabels: _prev, ...rest } = layout;
      onChange(Object.keys(next).length ? { ...rest, legendLabels: next } : rest);
    }
  }

  function resetLegendNames() {
    const { legendLabels: _prev, ...rest } = layout;
    onChange(rest);
  }

  function restoreLegend() {
    const { legendHidden: _hidden, legendExcluded: _excluded, ...rest } = layout;
    onChange(rest);
  }

  function key(e: KeyboardEvent, target: Target, action: Action) {
    if (e.key === "Escape" && gesture.current) { e.preventDefault(); e.stopPropagation(); end(); return; }
    if (gesture.current || e.altKey || e.ctrlKey || e.metaKey) return;
    if (target.id === "legend" && (e.key === "Delete" || e.key === "Backspace")) {
      e.preventDefault();
      e.stopPropagation();
      hideLegend();
      return;
    }
    const step = e.shiftKey ? 10 : 1;
    let dx = 0, dy = 0;
    switch (e.key) {
      case "ArrowLeft": dx = -step; break;
      case "ArrowRight": dx = step; break;
      case "ArrowUp": dy = -step; break;
      case "ArrowDown": dy = step; break;
      default: return;
    }
    e.preventDefault();
    e.stopPropagation();
    if (action === "scale") {
      const ratio = (dx - dy) * 0.02;
      dx = target.width * ratio; dy = target.height * ratio;
    } else if (action !== "move" && !dx) return;
    commit(target, adjust(frameOf(target, layout), action, dx, dy, figure));
  }

  function handle(target: Target, action: Exclude<Action, "move">, frame: Frame) {
    const scale = action === "scale", left = action === "left";
    const label = scale ? t.plot.layoutScale : left ? t.plot.layoutWrapLeft : t.plot.layoutWrapRight;
    return <span key={action} role="slider" tabIndex={0} title={label} aria-label={label}
      aria-valuemin={scale ? MIN_SCALE * 100 : Math.round(Math.min(MIN_WIDTH, frame.width))}
      aria-valuemax={scale ? MAX_SCALE * 100 : figure.width}
      aria-valuenow={Math.round(scale ? frame.scale * 100 : frame.width)}
      aria-valuetext={scale ? `${Math.round(frame.scale * 100)}%` : t.plot.layoutPixels(Math.round(frame.width))}
      onPointerDown={e => begin(e, target, action)} onKeyDown={e => key(e, target, action)}
      className={`pointer-events-auto absolute grid h-4 w-4 touch-none place-items-center focus-visible:outline-2 focus-visible:outline-accent ${scale ? "cursor-nwse-resize" : "cursor-ew-resize"}`}
      style={{ left: left ? "0%" : "100%", top: scale ? "100%" : "50%", transform: scale ? "translate(-15%, 0)" : "translate(-50%, -50%)" }}>
      <span aria-hidden="true" className={`pointer-events-none border border-accent bg-white ${scale ? "h-2.5 w-2.5" : "h-2 w-1.5"}`} />
    </span>;
  }

  return <div className="min-w-0">
    <div className="rounded-[var(--radius-panel)] border border-line bg-white px-3 py-4">
      <div ref={page} className="relative mx-auto isolate select-none" style={{
        width: `min(100%, ${figure.width < 400 ? 520 : 800}px, ${60 * figure.width / figure.height}dvh)`, aspectRatio: `${figure.width} / ${figure.height}`,
      }} onPointerMove={e => track(e, false)} onPointerUp={e => track(e, true)}
        onPointerCancel={e => { if (gesture.current?.pointerId === e.pointerId) end(); }}
        onLostPointerCapture={e => { if (gesture.current?.pointerId === e.pointerId) end(); }}
        onPointerDown={e => { if (e.target === e.currentTarget && !gesture.current) select(null); }}>
        <img src={src} alt={t.plot.layoutPreview} draggable={false} className="pointer-events-none absolute inset-0 block h-full w-full" />
        {preview.targets.map(target => {
          const active = selected === target.id;
          const dragging = active && ghost && gesture.current?.preview === preview;
          const box = dragging ? ghost : frameOf(target, layout);
          const label = target.id === "legend" ? t.plot.layoutLegend : t.plot.layoutPeak(target.text);
          return <div key={target.id} className={`pointer-events-none absolute ${active ? "z-10" : ""}`} style={{
            left: `${100 * box.x / figure.width}%`, top: `${100 * box.y / figure.height}%`,
            width: `${100 * box.width / figure.width}%`, height: `${100 * box.height / figure.height}%`,
          }}>
            <button type="button" aria-label={label} aria-pressed={active} aria-describedby={hintId} title={label}
              onFocus={() => select(target.id)} onClick={() => select(target.id)}
              onPointerDown={e => begin(e, target, "move")} onKeyDown={e => key(e, target, "move")}
              className={`pointer-events-auto absolute inset-0 h-full w-full touch-none border border-dashed hover:border-accent focus-visible:outline-2 focus-visible:outline-accent ${active ? "border-accent" : "border-transparent"} ${dragging ? "cursor-grabbing bg-selected" : "cursor-grab"}`} />
            {active && target.id === "legend" && <>
              {target.canWrap && <>{handle(target, "left", box)}{handle(target, "right", box)}</>}
              {handle(target, "scale", box)}
              <button
                type="button"
                aria-label={t.plot.layoutDeleteLegend}
                title={t.plot.layoutDeleteLegend}
                onPointerDown={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation();
                  hideLegend();
                }}
                className="pointer-events-auto absolute -right-2 -top-2 grid h-4 w-4 place-items-center rounded-full border border-danger bg-white text-danger shadow-sm hover:bg-danger hover:text-white focus-visible:outline-2 focus-visible:outline-accent"
              >
                <X size={10} />
              </button>
            </>}
          </div>;
        })}
      </div>
    </div>
    {preview.legendItems.length > 0 && (() => {
      const excludedSet = new Set(layout.legendExcluded ?? []);
      const visibleItems = layout.legendHidden ? [] : preview.legendItems.filter((item) => !excludedSet.has(item.id));
      const hiddenCount = layout.legendHidden ? preview.legendItems.length : preview.legendItems.length - visibleItems.length;
      const customLabels = layout.legendLabels ?? {};
      const hasCustomLabels = Object.values(customLabels).some((value) => value.trim() !== "");
      return (
        <div className="mt-2 flex flex-wrap items-center gap-1.5 rounded-[var(--radius-control)] border border-line bg-[var(--bg-sidebar)]/50 px-2.5 py-1.5 text-[11px]">
          <span className="shrink-0 font-medium text-ink-2" title={t.plot.layoutLegendRenameHint}>
            {t.plot.layoutLegend}
          </span>
          {visibleItems.map((item) => {
            const draft = Object.prototype.hasOwnProperty.call(customLabels, item.id)
              ? customLabels[item.id]
              : item.label;
            const displayName = draft.trim() || item.label;
            return (
              <span
                key={item.id}
                className="inline-flex items-center gap-1 rounded border border-line bg-panel px-1.5 py-0.5 text-ink focus-within:border-accent"
              >
                <input
                  type="text"
                  aria-label={t.plot.layoutRenameLegendItem(item.label)}
                  title={t.plot.layoutLegendRenameHint}
                  placeholder={item.label}
                  value={draft}
                  size={Math.min(26, Math.max(8, (draft || item.label).length + 2))}
                  onChange={(e) => renameLegendItem(item.id, e.target.value)}
                  onBlur={(e) => cleanupLegendItemName(item.id, e.target.value, item.label)}
                  className="min-w-[68px] max-w-[190px] bg-transparent text-[11px] text-ink outline-none placeholder:text-ink-3"
                />
                <button
                  type="button"
                  aria-label={t.plot.layoutDeleteLegendItem(displayName)}
                  title={t.plot.layoutDeleteLegendItem(displayName)}
                  onClick={() => excludeLegendItem(item.id)}
                  className="shrink-0 rounded p-0.5 text-ink-2 hover:bg-hover hover:text-danger"
                >
                  <X size={11} />
                </button>
              </span>
            );
          })}
          <span className="ml-auto flex shrink-0 items-center gap-2">
            {hasCustomLabels && (
              <button
                type="button"
                onClick={resetLegendNames}
                className="text-ink-2 hover:text-accent hover:underline"
              >
                {t.plot.layoutResetLegendNames}
              </button>
            )}
            {hiddenCount > 0 && (
              <>
                <span className="text-ink-3">
                  {visibleItems.length === 0 ? t.plot.layoutLegendDeleted : t.plot.layoutLegendPartial(hiddenCount)}
                </span>
                <button
                  type="button"
                  onClick={restoreLegend}
                  className="text-accent hover:underline"
                >
                  {t.plot.layoutRestoreLegend}
                </button>
              </>
            )}
            {visibleItems.length > 0 && (
              <button
                type="button"
                onClick={hideLegend}
                className="text-ink-2 hover:text-danger hover:underline"
              >
                {t.plot.layoutHideAllLegend}
              </button>
            )}
          </span>
        </div>
      );
    })()}
    <div className="mt-2 flex flex-wrap items-start justify-between gap-2">
      <p id={hintId} className="min-w-48 flex-1 text-[12px] text-ink-2">
        {preview.targets.length ? t.plot.layoutMoveHint : t.plot.layoutNoTargets}
        {legend && t.plot.layoutScaleHint}{legend?.canWrap && t.plot.layoutWrapHint}
        {legend && t.plot.layoutDeleteHint}
      </p>
      <Button
        disabled={!layout.legend && !layout.legendHidden && !(layout.legendExcluded?.length) && !Object.keys(layout.legendLabels ?? {}).length && !Object.keys(layout.peaks ?? {}).length}
        onClick={() => { end(); select(null); onChange({}); }}
      >
        {t.plot.layoutReset}
      </Button>
    </div>
  </div>;
}
