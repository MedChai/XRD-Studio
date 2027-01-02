/** 统一轻量科研作图微调胶囊浮层（供 dQ/dV、循环对比、比容量–电压共用）。
 *
 *  收口色板、线宽/点大小、充放电线型、X/Y 轴上下限（含复位自动）、图例位置
 *  与中/英文论文标签切换，并透传至 EcLineChart 与 PublicationDialog。
 */

import { useEffect, useRef } from "react";
import * as Popover from "@radix-ui/react-popover";
import { Palette, RotateCcw } from "lucide-react";
import { t } from "../../i18n";
import {
  CATEGORICAL_PALETTES,
  palettePreviewSwatches,
  SEQUENTIAL_PALETTES,
  type CategoricalPaletteId,
  type SequentialPaletteId,
} from "./cex/palettes";
import {
  LINE_WIDTH_OPTIONS,
  resolvePlotAxisRanges,
  SYMBOL_SIZE_OPTIONS,
  type EcPlotStyle,
  type PlotLegendPosition,
} from "./plotStyle";

export interface EcPlotStylePopoverProps {
  style: EcPlotStyle;
  onChange: (next: EcPlotStyle) => void;
  /** 决定展示分类色板还是渐变色板（或两者同时展示）。 */
  paletteMode?: "categorical" | "sequential" | "both";
  /** 是否显示充放电线型与合并同圈图例开关（dQ/dV 与 V-Q 适用）。 */
  showChargeDischarge?: boolean;
  /** 是否显示散点大小档位（散点/点线模式适用）。 */
  showSymbolSize?: boolean;
  /** 是否存在右 Y 轴（允许配置右轴范围）。 */
  hasY2?: boolean;
  /** 是否显示 dQ/dV 专用的零线、纵轴对称与英文单位写法。 */
  showDqdvOptions?: boolean;
  /** 外部请求聚焦指定坐标轴输入框（点击图表轴标题触发）。 */
  focusAxis?: "x" | "y1" | "y2" | null;
  focusSeq?: number;
}

export function EcPlotStylePanel({
  style,
  onChange,
  paletteMode = "categorical",
  showChargeDischarge = false,
  showSymbolSize = true,
  hasY2 = false,
  showDqdvOptions = false,
  focusAxis = null,
  focusSeq = 0,
}: EcPlotStylePopoverProps) {
  const ep = t.ecPlot;
  const { errors } = resolvePlotAxisRanges(style);
  const xMinRef = useRef<HTMLInputElement | null>(null);
  const y1MinRef = useRef<HTMLInputElement | null>(null);
  const y2MinRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!focusSeq || !focusAxis) return;
    const target = focusAxis === "x" ? xMinRef.current : focusAxis === "y2" ? y2MinRef.current : y1MinRef.current;
    if (target) {
      target.scrollIntoView({ block: "nearest" });
      target.focus();
      target.select();
    }
  }, [focusAxis, focusSeq]);

  function patch(partial: Partial<EcPlotStyle>) {
    onChange({ ...style, ...partial });
  }

  function resetAxes() {
    patch({
      xMin: "",
      xMax: "",
      y1Min: "",
      y1Max: "",
      y2Min: "",
      y2Max: "",
      xInterval: "",
      y1Interval: "",
      zeroLine: false,
      symmetricY: false,
    });
  }

  const hasAxisOverrides = Boolean(
    style.xMin || style.xMax || style.y1Min || style.y1Max || style.y2Min || style.y2Max || style.xInterval || style.y1Interval || style.zeroLine || style.symmetricY,
  );

  const chipBtn = (active: boolean) =>
    active
      ? "h-6 rounded-[var(--radius-control)] border border-[var(--accent)] bg-[var(--selected)] px-2 text-[11px] font-medium text-[var(--accent)]"
      : "h-6 rounded-[var(--radius-control)] border border-[var(--divider)] bg-[var(--bg-panel)] px-2 text-[11px] text-[var(--text-secondary)] hover:bg-[var(--hover)] hover:text-[var(--text-primary)]";

  return (
    <div className="space-y-3 text-[11px] text-[var(--text-primary)]">
            {/* 色板选择 */}
            {(paletteMode === "categorical" || paletteMode === "both") && (
              <div className="space-y-1.5">
                <div className="font-medium text-[var(--text-secondary)]">{ep.paletteCategorical}</div>
                <div className="grid gap-1">
                  {CATEGORICAL_PALETTES.map((pal) => {
                    const active = style.categoricalPalette === pal.id;
                    const swatches = palettePreviewSwatches("categorical", pal.id);
                    return (
                      <button
                        key={pal.id}
                        type="button"
                        onClick={() => patch({ categoricalPalette: pal.id as CategoricalPaletteId })}
                        className={`flex items-center justify-between gap-2 rounded-[var(--radius-input)] border px-2 py-1.5 text-left ${
                          active
                            ? "border-[var(--accent)] bg-[var(--selected)] text-[var(--text-primary)]"
                            : "border-[var(--divider)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--hover)]"
                        }`}
                      >
                        <span className="truncate">{ep.palettes[pal.id]}</span>
                        <span className="flex shrink-0 items-center gap-1">
                          {swatches.map((color, idx) => (
                            <i
                              key={idx}
                              className="inline-block h-2.5 w-2.5 rounded-full"
                              style={{ backgroundColor: color }}
                            />
                          ))}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {(paletteMode === "sequential" || paletteMode === "both") && (
              <div className="space-y-1.5">
                <div className="font-medium text-[var(--text-secondary)]">{ep.paletteSequential}</div>
                <div className="grid gap-1">
                  {SEQUENTIAL_PALETTES.map((pal) => {
                    const active = style.sequentialPalette === pal.id;
                    const swatches = palettePreviewSwatches("sequential", pal.id);
                    return (
                      <button
                        key={pal.id}
                        type="button"
                        onClick={() => patch({ sequentialPalette: pal.id as SequentialPaletteId })}
                        className={`flex items-center justify-between gap-2 rounded-[var(--radius-input)] border px-2 py-1.5 text-left ${
                          active
                            ? "border-[var(--accent)] bg-[var(--selected)] text-[var(--text-primary)]"
                            : "border-[var(--divider)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--hover)]"
                        }`}
                      >
                        <span className="truncate">{ep.palettes[pal.id]}</span>
                        <span className="flex shrink-0 items-center gap-0.5">
                          {swatches.map((color, idx) => (
                            <i
                              key={idx}
                              className="inline-block h-2.5 w-3 first:rounded-l-sm last:rounded-r-sm"
                              style={{ backgroundColor: color }}
                            />
                          ))}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {/* 线宽 & 散点大小（304px 抽屉内单行齐整不折行） */}
            <div className="space-y-2 border-t border-[var(--divider)] pt-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="shrink-0 text-[var(--text-secondary)]">{ep.lineWidth}</span>
                <div className="flex shrink-0 flex-nowrap gap-1">
                  {LINE_WIDTH_OPTIONS.map((w) => (
                    <button
                      key={w}
                      type="button"
                      className={chipBtn(Math.abs(style.lineWidth - w) < 0.05)}
                      onClick={() => patch({ lineWidth: w })}
                    >
                      {w.toFixed(1)}
                    </button>
                  ))}
                </div>
              </div>
              {showSymbolSize && (
                <div className="flex items-center justify-between gap-2">
                  <span className="shrink-0 text-[var(--text-secondary)]">{ep.symbolSize}</span>
                  <div className="flex shrink-0 flex-nowrap gap-1">
                    {SYMBOL_SIZE_OPTIONS.map((s) => (
                      <button
                        key={s}
                        type="button"
                        className={chipBtn(style.symbolSize === s)}
                        onClick={() => patch({ symbolSize: s })}
                      >
                        {s}
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>

            {/* 充放电线型 & 合并图例 */}
            {showChargeDischarge && (
              <div className="space-y-1.5 border-t border-[var(--divider)] pt-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[var(--text-secondary)]">{ep.cdLineStyle}</span>
                  <div className="flex gap-1">
                    <button
                      type="button"
                      className={chipBtn(style.chargeDischargeStyle === "solid")}
                      onClick={() => patch({ chargeDischargeStyle: "solid" })}
                    >
                      {ep.cdSolid}
                    </button>
                    <button
                      type="button"
                      className={chipBtn(style.chargeDischargeStyle === "dischargeDashed")}
                      onClick={() => patch({ chargeDischargeStyle: "dischargeDashed" })}
                    >
                      {ep.cdDischargeDashed}
                    </button>
                  </div>
                </div>
                <label className="flex cursor-pointer items-center gap-2 text-[var(--text-primary)]">
                  <input
                    type="checkbox"
                    checked={style.mergeCycleLegend}
                    onChange={(e) => patch({ mergeCycleLegend: e.target.checked })}
                  />
                  {ep.mergeCycleLegend}
                </label>
              </div>
            )}

            {/* 图例位置 & 标签语言 */}
            <div className="space-y-2 border-t border-[var(--divider)] pt-2.5">
              <div className="space-y-1">
                <div className="text-[var(--text-secondary)]">{ep.legendPos}</div>
                <div className="flex flex-wrap gap-1">
                  {([
                    ["top", ep.legendTop],
                    ["insideTopRight", ep.legendInsideTopRight],
                    ["insideBottomLeft", ep.legendInsideBottomLeft],
                    ["hidden", ep.legendHidden],
                  ] as [PlotLegendPosition, string][]).map(([pos, label]) => (
                    <button
                      key={pos}
                      type="button"
                      className={chipBtn(style.legendPosition === pos)}
                      onClick={() => patch({ legendPosition: pos })}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="flex items-center justify-between gap-2">
                <span className="text-[var(--text-secondary)]">{ep.labelLang}</span>
                <div className="flex gap-1">
                  <button
                    type="button"
                    className={chipBtn(style.language === "zh")}
                    onClick={() => patch({ language: "zh" })}
                  >
                    {ep.langZh}
                  </button>
                  <button
                    type="button"
                    className={chipBtn(style.language === "en")}
                    onClick={() => patch({ language: "en" })}
                  >
                    {ep.langEn}
                  </button>
                </div>
              </div>

              {showDqdvOptions && (
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[var(--text-secondary)]">{ep.dqdvUnitStyle}</span>
                  <div className="flex gap-1">
                    <button
                      type="button"
                      className={chipBtn(style.dqdvUnitStyle === "slash")}
                      onClick={() => patch({ dqdvUnitStyle: "slash" })}
                    >
                      mAh/g/V
                    </button>
                    <button
                      type="button"
                      className={chipBtn(style.dqdvUnitStyle === "superscript")}
                      onClick={() => patch({ dqdvUnitStyle: "superscript" })}
                    >
                      mAh g⁻¹ V⁻¹
                    </button>
                  </div>
                </div>
              )}
            </div>

            {/* dQ/dV 参考线与纵轴对称 */}
            {showDqdvOptions && (
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 border-t border-[var(--divider)] pt-2.5">
                <label className="flex cursor-pointer items-center gap-1.5">
                  <input
                    type="checkbox"
                    checked={style.zeroLine}
                    onChange={(e) => patch({ zeroLine: e.target.checked })}
                  />
                  {ep.zeroLine}
                </label>
                <label className="flex cursor-pointer items-center gap-1.5">
                  <input
                    type="checkbox"
                    checked={style.symmetricY}
                    onChange={(e) => patch({ symmetricY: e.target.checked })}
                  />
                  {ep.symmetricY}
                </label>
              </div>
            )}

            {/* X / Y 轴上下限与刻度步长 */}
            <div className="space-y-1.5 border-t border-[var(--divider)] pt-2.5">
              <div className="flex items-center justify-between">
                <span className="font-medium text-[var(--text-secondary)]">{ep.axisBounds}</span>
                {hasAxisOverrides && (
                  <button
                    type="button"
                    onClick={resetAxes}
                    className="inline-flex items-center gap-1 text-[11px] text-[var(--accent)] hover:underline"
                  >
                    <RotateCcw size={11} />
                    {ep.axisReset}
                  </button>
                )}
              </div>
              <div className="grid grid-cols-3 gap-1.5">
                <input
                  ref={xMinRef}
                  type="number"
                  step="any"
                  aria-label={ep.xMin}
                  placeholder={ep.xMin}
                  className="cex-input h-7 text-[11px] tabular-nums"
                  value={style.xMin}
                  onChange={(e) => patch({ xMin: e.target.value })}
                />
                <input
                  type="number"
                  step="any"
                  aria-label={ep.xMax}
                  placeholder={ep.xMax}
                  className="cex-input h-7 text-[11px] tabular-nums"
                  value={style.xMax}
                  onChange={(e) => patch({ xMax: e.target.value })}
                />
                <input
                  type="number"
                  step="any"
                  min="0"
                  aria-label={ep.xInterval}
                  placeholder={ep.xInterval}
                  className="cex-input h-7 text-[11px] tabular-nums"
                  value={style.xInterval}
                  onChange={(e) => patch({ xInterval: e.target.value })}
                />
                <input
                  ref={y1MinRef}
                  type="number"
                  step="any"
                  aria-label={ep.y1Min}
                  placeholder={ep.y1Min}
                  className="cex-input h-7 text-[11px] tabular-nums"
                  value={style.y1Min}
                  onChange={(e) => patch({ y1Min: e.target.value })}
                />
                <input
                  type="number"
                  step="any"
                  aria-label={ep.y1Max}
                  placeholder={ep.y1Max}
                  className="cex-input h-7 text-[11px] tabular-nums"
                  value={style.y1Max}
                  onChange={(e) => patch({ y1Max: e.target.value })}
                />
                <input
                  type="number"
                  step="any"
                  min="0"
                  aria-label={ep.y1Interval}
                  placeholder={ep.y1Interval}
                  className="cex-input h-7 text-[11px] tabular-nums"
                  value={style.y1Interval}
                  onChange={(e) => patch({ y1Interval: e.target.value })}
                />
                {hasY2 && (
                  <>
                    <input
                      ref={y2MinRef}
                      type="number"
                      step="any"
                      aria-label={ep.y2Min}
                      placeholder={ep.y2Min}
                      className="cex-input h-7 text-[11px] tabular-nums"
                      value={style.y2Min}
                      onChange={(e) => patch({ y2Min: e.target.value })}
                    />
                    <input
                      type="number"
                      step="any"
                      aria-label={ep.y2Max}
                      placeholder={ep.y2Max}
                      className="cex-input h-7 text-[11px] tabular-nums"
                      value={style.y2Max}
                      onChange={(e) => patch({ y2Max: e.target.value })}
                    />
                  </>
                )}
              </div>
              {errors.length > 0 && (
                <div role="alert" className="text-[11px] text-[var(--danger)]">
                  {errors.join("；")}
                </div>
              )}
            </div>
          </div>
  );
}

export function EcPlotStylePopover(props: EcPlotStylePopoverProps) {
  const ep = t.ecPlot;
  return (
    <Popover.Root>
      <Popover.Trigger asChild>
        <button
          type="button"
          className="inline-flex h-7 items-center gap-1.5 rounded-[var(--radius-button)] border border-[var(--divider)] bg-[var(--bg-panel)] px-2.5 text-[12px] text-[var(--text-primary)] hover:bg-[var(--hover)]"
        >
          <Palette size={13} className="text-[var(--text-secondary)]" />
          <span>{ep.styleBtn}</span>
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          align="end"
          sideOffset={6}
          className="z-50 max-h-[80vh] w-[320px] max-w-[92vw] overflow-y-auto rounded-[var(--radius-panel)] border border-[var(--divider)] bg-[var(--bg-elevated)] p-3.5 text-[11px] text-[var(--text-primary)] shadow-[var(--shadow-dialog)] backdrop-blur-xl"
        >
          <EcPlotStylePanel {...props} />
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
