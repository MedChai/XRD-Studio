/** 通用三合一科研选圈器（单电池 V-Q、dQ/dV、多电池 V-Q 复用）：
 *  1. 论文常用圈一键预设；
 *  2. 步长跳圈器（起始圈 + 步长 + 最多条数，实时预览并即刻生效）；
 *  3. 已选圈可删小胶囊 + 手动表达式输入 + < 上一圈 / 下一圈 > 步进。
 */

import { useEffect, useMemo, useState } from "react";
import * as Popover from "@radix-ui/react-popover";
import { ChevronLeft, ChevronRight, SlidersHorizontal, X } from "lucide-react";
import { t } from "../../../i18n";
import {
  buildPresetCycles,
  buildStrideCycles,
  DEFAULT_STRIDE_COUNT,
  formatCycleExpression,
  MAX_STRIDE_COUNT,
  parseCycleExpression,
  stepSelectedCycles,
  STRIDE_STEP_OPTIONS,
  type CyclePresetId,
} from "./cycleSelection";

export interface CycleSelectorProps {
  total: number;
  value: string;
  onChange: (expression: string) => void;
  baseCycle?: number | null;
  compact?: boolean;
  placeholder?: string;
  allowEmpty?: boolean;
  /** 当表达式为空时（如 dQ/dV 自动首圈）显示的提示。 */
  autoHint?: string | null;
  ariaLabel?: string;
}

const PRESET_ORDER: CyclePresetId[] = [
  "first",
  "initial3",
  "longCycle",
  "firstBaseLast",
  "every50",
];

export function CycleSelector({
  total,
  value,
  onChange,
  baseCycle,
  compact = false,
  placeholder,
  allowEmpty = false,
  autoHint,
  ariaLabel = "科研选圈器",
}: CycleSelectorProps) {
  const [draft, setDraft] = useState(value);
  const [strideOpen, setStrideOpen] = useState(false);
  const [strideStart, setStrideStart] = useState("1");
  const [strideStep, setStrideStep] = useState("10");
  const [strideCount, setStrideCount] = useState(String(DEFAULT_STRIDE_COUNT));
  const [clampedTip, setClampedTip] = useState("");

  useEffect(() => {
    setDraft(value);
  }, [value]);

  const parsed = useMemo(() => parseCycleExpression(value, total), [value, total]);
  const selectedCycles = parsed.cycles;

  const stridePreview = useMemo(
    () => buildStrideCycles(Number(strideStart), Number(strideStep), Number(strideCount), total),
    [strideStart, strideStep, strideCount, total],
  );

  function applyExpression(nextExpr: string, note = "") {
    setDraft(nextExpr);
    setClampedTip(note);
    if (nextExpr !== value) onChange(nextExpr);
  }

  function applyPreset(preset: CyclePresetId) {
    const res = buildPresetCycles(preset, total, baseCycle);
    applyExpression(
      res.expression,
      res.clampedLast ? t.ecPlot.cycleSelector.clampedTip(total) : "",
    );
  }

  function commitDraft() {
    const trimmed = draft.trim();
    if (!trimmed) {
      if (allowEmpty) applyExpression("");
      else if (total > 0) applyExpression("1");
      return;
    }
    applyExpression(trimmed);
  }

  function removeCycle(cycle: number) {
    const remaining = selectedCycles.filter((c) => c !== cycle);
    if (!remaining.length) {
      applyExpression(allowEmpty ? "" : total > 0 ? "1" : "");
      return;
    }
    applyExpression(formatCycleExpression(remaining));
  }

  function stepBy(delta: -1 | 1) {
    const next = stepSelectedCycles(selectedCycles, delta, total);
    if (next.length) applyExpression(formatCycleExpression(next));
  }

  function applyStrideValues(startVal: number, stepVal: number, countVal: number) {
    const list = buildStrideCycles(startVal, stepVal, countVal, total);
    if (list.length) applyExpression(formatCycleExpression(list));
  }

  const cs = t.ecPlot.cycleSelector;
  const pillClass =
    "h-6 rounded-[var(--radius-control)] border border-[var(--divider)] bg-[var(--bg-panel)] px-2 text-[11px] text-[var(--text-secondary)] hover:bg-[var(--hover)] hover:text-[var(--text-primary)] disabled:opacity-45";

  return (
    <div
      role="group"
      aria-label={ariaLabel}
      className="flex flex-col gap-1.5 text-[11px]"
    >
      <div className="flex flex-wrap items-center gap-1">
        {PRESET_ORDER.map((preset) => (
          <button
            key={preset}
            type="button"
            disabled={total <= 0}
            className={pillClass}
            onClick={() => applyPreset(preset)}
          >
            {cs.presets[preset]}
          </button>
        ))}

        <Popover.Root open={strideOpen} onOpenChange={setStrideOpen}>
          <Popover.Trigger asChild>
            <button
              type="button"
              disabled={total <= 0}
              className="inline-flex h-6 items-center gap-1 rounded-[var(--radius-control)] border border-[color-mix(in_srgb,var(--accent)_40%,var(--divider))] bg-[var(--selected)] px-2 text-[11px] font-medium text-[var(--accent)] hover:opacity-90 disabled:opacity-45"
            >
              <SlidersHorizontal size={11} />
              {cs.strideToggle}
            </button>
          </Popover.Trigger>
          <Popover.Portal>
            <Popover.Content
              align="start"
              sideOffset={6}
              className="z-50 w-72 rounded-[var(--radius-panel)] border border-[var(--divider)] bg-[var(--bg-elevated)] p-3 text-[11px] text-[var(--text-primary)] shadow-[var(--shadow-dialog)] backdrop-blur-xl"
            >
              <div className="grid grid-cols-3 gap-2">
                <label className="grid gap-1 text-[var(--text-secondary)]">
                  {cs.strideStart}
                  <input
                    type="number"
                    min={1}
                    max={Math.max(1, total)}
                    aria-label={cs.strideStart}
                    className="cex-input h-7 text-[11px] tabular-nums"
                    value={strideStart}
                    onChange={(e) => {
                      const val = e.target.value;
                      setStrideStart(val);
                      if (Number(val) >= 1) applyStrideValues(Number(val), Number(strideStep), Number(strideCount));
                    }}
                  />
                </label>
                <label className="grid gap-1 text-[var(--text-secondary)]">
                  {cs.strideStep}
                  <input
                    type="number"
                    min={1}
                    max={Math.max(1, total)}
                    aria-label={cs.strideStep}
                    className="cex-input h-7 text-[11px] tabular-nums"
                    value={strideStep}
                    onChange={(e) => {
                      const val = e.target.value;
                      setStrideStep(val);
                      if (Number(val) >= 1) applyStrideValues(Number(strideStart), Number(val), Number(strideCount));
                    }}
                  />
                </label>
                <label className="grid gap-1 text-[var(--text-secondary)]">
                  {cs.strideCount}
                  <input
                    type="number"
                    min={1}
                    max={MAX_STRIDE_COUNT}
                    aria-label={cs.strideCount}
                    className="cex-input h-7 text-[11px] tabular-nums"
                    value={strideCount}
                    onChange={(e) => {
                      const val = e.target.value;
                      setStrideCount(val);
                      if (Number(val) >= 1) applyStrideValues(Number(strideStart), Number(strideStep), Number(val));
                    }}
                  />
                </label>
              </div>
              <div className="mt-2 flex flex-wrap items-center gap-1">
                <span className="text-[var(--text-secondary)]">{cs.strideStep}：</span>
                {STRIDE_STEP_OPTIONS.map((stepOpt) => (
                  <button
                    key={stepOpt}
                    type="button"
                    className={
                      Number(strideStep) === stepOpt
                        ? "h-6 rounded-[var(--radius-control)] border border-[var(--accent)] bg-[var(--selected)] px-1.5 text-[11px] font-medium text-[var(--accent)]"
                        : pillClass
                    }
                    onClick={() => {
                      setStrideStep(String(stepOpt));
                      applyStrideValues(Number(strideStart), stepOpt, Number(strideCount));
                    }}
                  >
                    +{stepOpt}
                  </button>
                ))}
              </div>
              <div className="mt-2 rounded-[var(--radius-input)] border border-[var(--divider)] bg-[var(--bg-panel)] px-2 py-1.5 text-[11px] tabular-nums text-[var(--text-secondary)]">
                {cs.stridePreview}：{stridePreview.length ? stridePreview.join(", ") : "—"}
              </div>
            </Popover.Content>
          </Popover.Portal>
        </Popover.Root>

        <div className="inline-flex items-center overflow-hidden rounded-[var(--radius-control)] border border-[var(--divider)] bg-[var(--bg-panel)]">
          <button
            type="button"
            disabled={total <= 0}
            title={cs.prevCycle}
            aria-label={cs.prevCycle}
            className="inline-flex h-6 items-center gap-0.5 px-1.5 text-[11px] text-[var(--text-secondary)] hover:bg-[var(--hover)] hover:text-[var(--text-primary)] disabled:opacity-45"
            onClick={() => stepBy(-1)}
          >
            <ChevronLeft size={12} />
            {!compact && <span>{cs.prevCycle}</span>}
          </button>
          <span className="h-3.5 w-px bg-[var(--divider)]" />
          <button
            type="button"
            disabled={total <= 0}
            title={cs.nextCycle}
            aria-label={cs.nextCycle}
            className="inline-flex h-6 items-center gap-0.5 px-1.5 text-[11px] text-[var(--text-secondary)] hover:bg-[var(--hover)] hover:text-[var(--text-primary)] disabled:opacity-45"
            onClick={() => stepBy(1)}
          >
            {!compact && <span>{cs.nextCycle}</span>}
            <ChevronRight size={12} />
          </button>
        </div>

        <input
          aria-label="圈号表达式"
          className={`cex-input h-6 text-[11px] tabular-nums ${compact ? "w-32" : "w-44"}`}
          value={draft}
          placeholder={placeholder ?? cs.exprPlaceholder}
          disabled={total <= 0}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={commitDraft}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              commitDraft();
            }
          }}
        />
      </div>

      {(!compact || selectedCycles.length > 0 || autoHint || clampedTip) && (
        <div className="flex flex-wrap items-center gap-1">
          {selectedCycles.slice(0, 12).map((cycle) => (
            <span
              key={cycle}
              className="inline-flex items-center gap-1 rounded-full border border-[var(--divider)] bg-[var(--bg-panel)] px-2 py-0.5 text-[11px] tabular-nums text-[var(--text-primary)]"
            >
              <span>C{cycle}</span>
              <button
                type="button"
                aria-label={`移除第 ${cycle} 圈`}
                className="rounded-full text-[var(--text-tertiary)] hover:text-[var(--text-primary)]"
                onClick={() => removeCycle(cycle)}
              >
                <X size={11} />
              </button>
            </span>
          ))}
          {selectedCycles.length > 12 && (
            <span className="text-[11px] tabular-nums text-[var(--text-secondary)]">
              +{selectedCycles.length - 12} 圈
            </span>
          )}
          {!selectedCycles.length && autoHint && (
            <span className="rounded-full bg-[var(--selected)] px-2 py-0.5 text-[11px] text-[var(--accent)]">
              {autoHint}
            </span>
          )}
          {clampedTip && (
            <span className="text-[11px] text-[var(--text-secondary)]">{clampedTip}</span>
          )}
        </div>
      )}
    </div>
  );
}
