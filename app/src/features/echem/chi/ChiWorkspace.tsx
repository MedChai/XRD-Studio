/** 辰华 CV/EIS 统一骨架视图（Item 38：接入统一左侧工作集、右侧 Inspector 抽屉、论文视图与统一导出菜单）。 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, RefreshCw, SlidersHorizontal } from "lucide-react";
import { Button, Segmented } from "../../../components/controls";
import { useSelectionStore, useUiStore } from "../../../stores";
import { openHubOverview } from "../../hub/performance/openHubOverview";
import { t } from "../../../i18n";
import { initialCheckedIds } from "../cex/comparisonState";
import { sampleCategoricalStyle } from "../cex/palettes";
import { useEcWorkspaceStore } from "../cex/workspaceStore";
import type { EcChartExportActions } from "../EcLineChart";
import { EcInspectorDrawer } from "../EcInspectorDrawer";
import type { EcExportCapabilities } from "../EcUnifiedExportMenu";
import { ChiChart, eisTraces, type AxisRange, type Trace, type View } from "./ChiChart";
import {
  chiCommand,
  errorText,
  numberLabel,
  type ChiFile,
  type ChiFit,
  type CvFile,
  type EisFile,
  type FitModel,
  type Technique,
  type Weighting,
} from "./model";
import { afterFitSaved, useChiSession } from "./session";
import "./chi.css";

const modelNames: Record<FitModel, string> = {
  cpe: "单支路",
  cpe2: "双支路",
  warburg: "单支路 + 扩散",
};

function FileInformation({ file }: { file: ChiFile }) {
  const { metadata } = file;
  const facts = [
    ["仪器", metadata.instrument],
    ["测量时间", metadata.date],
    ["初始电位", metadata.initialPotential == null ? "" : `${metadata.initialPotential} V`],
    ...(file.kind === "CV"
      ? [
          ["扫描速率", metadata.scanRate == null ? "" : `${numberLabel(metadata.scanRate * 1_000)} mV/s`],
          ["实测段数", String(file.segments.length)],
        ]
      : [["交流振幅", metadata.amplitude == null ? "" : `${numberLabel(metadata.amplitude * 1_000)} mV`]]),
  ];
  return (
    <section className="space-y-1.5 rounded-[var(--radius-panel)] border border-[var(--divider)] bg-[var(--bg-panel)] p-2.5 text-[11px]">
      <div className="font-semibold text-[var(--text-secondary)]">测量信息</div>
      <dl className="space-y-1">
        {facts
          .filter(([, value]) => Boolean(value))
          .map(([label, value]) => (
            <div key={label} className="flex justify-between gap-2">
              <dt className="text-[var(--text-secondary)]">{label}</dt>
              <dd className="tabular-nums text-[var(--text-primary)]">{value}</dd>
            </div>
          ))}
      </dl>
      {file.warnings.map((warning) => (
        <p key={warning} className="text-[var(--warning-text)]">{warning}</p>
      ))}
    </section>
  );
}

export function ChiDocumentView({
  file,
  active = true,
  onExportCapabilities,
}: {
  file: ChiFile;
  active?: boolean;
  onExportCapabilities?: (caps: EcExportCapabilities) => void;
}) {
  const toast = useUiStore((s) => s.showToast);
  const setFit = useChiSession((s) => s.setFit);

  const exportCsv = useCallback(async () => {
    try {
      const { save } = await import("@tauri-apps/plugin-dialog");
      const path = await save({
        defaultPath: file.filename.replace(/\.[^.]+$/, "") + "_data.csv",
        filters: [{ name: "CSV", extensions: ["csv"] }],
      });
      if (!path) return;
      const result = await chiCommand<{ path: string }>("export", { id: file.id, path });
      toast("success", "已导出 CSV · " + result.path.split(/[\\/]/).pop());
    } catch (cause) {
      toast("error", errorText(cause));
    }
  }, [file.id, file.filename, toast]);

  return file.kind === "CV" ? (
    <CvView
      key={file.id}
      file={file}
      active={active}
      onExportCsv={exportCsv}
      onExportCapabilities={onExportCapabilities}
    />
  ) : (
    <EisView
      key={file.id}
      file={file}
      active={active}
      onExportCsv={exportCsv}
      onExportCapabilities={onExportCapabilities}
      onFit={(fit) => {
        setFit(file.id, fit);
        if (fit.saved) afterFitSaved();
      }}
    />
  );
}

function CvView({
  file,
  active,
  onExportCsv,
  onExportCapabilities,
}: {
  file: CvFile;
  active: boolean;
  onExportCsv: () => Promise<void>;
  onExportCapabilities?: (caps: EcExportCapabilities) => void;
}) {
  const [segments, setSegments] = useState<number[]>([]);
  const [comparison, setComparison] = useState<string | null>(null);
  const documents = useChiSession((s) => s.documents);
  const aliases = useEcWorkspaceStore((s) => s.aliases);
  const colorOverrides = useEcWorkspaceStore((s) => s.colorOverrides);
  const catPalette = useEcWorkspaceStore((s) => s.plotStyle.categoricalPalette);
  const paperViewMode = useEcWorkspaceStore((s) => s.paperViewMode);
  const toggleInspector = useEcWorkspaceStore((s) => s.toggleInspector);
  const openInspectorForAxis = useEcWorkspaceStore((s) => s.openInspectorForAxis);
  const exportActionsRef = useRef<EcChartExportActions | null>(null);

  const candidates = documents.filter((item): item is CvFile => item.kind === "CV" && item.id !== file.id);
  const other = candidates.find((item) => item.id === comparison) ?? null;

  const displayNameOf = useCallback((doc: ChiFile) => aliases[doc.id]?.trim() || doc.name, [aliases]);
  const colorOf = useCallback(
    (docId: string, fallbackIdx: number) => {
      if (colorOverrides[docId]) return colorOverrides[docId];
      const idx = documents.findIndex((d) => d.id === docId);
      return sampleCategoricalStyle(catPalette, idx >= 0 ? idx : fallbackIdx).color;
    },
    [colorOverrides, documents, catPalette],
  );

  const traces = useMemo<Trace[]>(() => {
    const scale = ([potential, current]: [number, number]): [number, number] => [potential, current * 1_000];
    const colors = ["--chi-raw", "--chi-green", "--chi-violet", "--chi-fit"];
    const primary = segments.length
      ? segments.map((index, color) => ({
          name: `第 ${index + 1} 段`,
          color: color === 0 ? colorOf(file.id, 0) : colors[color % colors.length],
          data: file.points.slice(file.segments[index].start, file.segments[index].end).map(scale),
        }))
      : [{ name: displayNameOf(file), color: colorOf(file.id, 0), data: file.points.map(scale) }];
    if (other) primary.push({ name: displayNameOf(other), color: colorOf(other.id, 1), data: other.points.map(scale) });
    return primary;
  }, [segments, file, other, displayNameOf, colorOf]);

  useEffect(() => {
    if (!active || !onExportCapabilities) return;
    onExportCapabilities({
      canQuickImage: traces.length > 0,
      onQuickPng: () => void exportActionsRef.current?.quickPng(),
      onQuickSvg: () => void exportActionsRef.current?.quickSvg(),
      canPublication: traces.length > 0,
      onPublication: () => exportActionsRef.current?.openPublication(),
      canTraceCsv: true,
      traceLabel: "导出 CV 原始 CSV",
      onTraceCsv: () => void onExportCsv(),
    });
  }, [active, onExportCapabilities, traces.length, onExportCsv]);

  const analysisContent = (
    <div className="space-y-3">
      <section className="space-y-2 rounded-[var(--radius-panel)] border border-[var(--divider)] bg-[var(--bg-panel)] p-2.5">
        <div className="text-[11px] font-semibold text-[var(--text-secondary)]">扫描段筛选</div>
        <div className="flex flex-wrap gap-1">
          <button
            type="button"
            aria-pressed={!segments.length}
            onClick={() => setSegments([])}
            className={
              !segments.length
                ? "h-6 rounded-[var(--radius-control)] border border-[var(--accent)] bg-[var(--selected)] px-2 text-[11px] font-medium text-[var(--accent)]"
                : "h-6 rounded-[var(--radius-control)] border border-[var(--divider)] bg-[var(--bg-sidebar)]/40 px-2 text-[11px] text-[var(--text-secondary)] hover:bg-[var(--hover)]"
            }
          >
            整条曲线
          </button>
          {file.segments.map(({ direction }, i) => {
            const on = segments.includes(i);
            return (
              <button
                key={i}
                type="button"
                aria-pressed={on}
                onClick={() =>
                  setSegments((current) =>
                    current.includes(i) ? current.filter((index) => index !== i) : [...current, i],
                  )
                }
                className={
                  on
                    ? "h-6 rounded-[var(--radius-control)] border border-[var(--accent)] bg-[var(--selected)] px-2 text-[11px] font-medium text-[var(--accent)]"
                    : "h-6 rounded-[var(--radius-control)] border border-[var(--divider)] bg-[var(--bg-sidebar)]/40 px-2 text-[11px] text-[var(--text-secondary)] hover:bg-[var(--hover)]"
                }
              >
                {i + 1} {direction > 0 ? "正扫" : direction < 0 ? "反扫" : "恒电位"}
              </button>
            );
          })}
        </div>
        {candidates.length > 0 ? (
          <label className="grid gap-1 pt-1 text-[11px] text-[var(--text-secondary)]">
            叠加另一条 CV
            <select
              className="cex-input h-7 text-[11px]"
              value={comparison ?? ""}
              onChange={(event) => setComparison(event.target.value || null)}
            >
              <option value="">不叠加</option>
              {candidates.map((item) => (
                <option value={item.id} key={item.id}>
                  {item.sampleName ? item.sampleName + " / " : ""}
                  {item.name}
                </option>
              ))}
            </select>
          </label>
        ) : (
          <p className="text-[11px] text-[var(--text-tertiary)]">再打开一条 CV 即可叠加对比</p>
        )}
      </section>
      <FileInformation file={file} />
    </div>
  );

  return (
    <div className="flex min-h-0 flex-1 overflow-hidden">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <div
          data-ec-l2-strip="chi-cv"
          className="flex h-[38px] shrink-0 items-center gap-2 overflow-x-auto border-b border-[var(--divider)] bg-[var(--bg-sidebar)]/55 px-3 text-[12px]"
        >
          <span className="shrink-0 font-medium text-[var(--text-primary)]">循环伏安 (CV)</span>
          <span className="shrink-0 text-[11px] tabular-nums text-[var(--text-secondary)]">
            {segments.length ? `已选 ${segments.length}/${file.segments.length} 段` : `整条曲线 (${file.segments.length} 段)`}
          </span>
          {segments.length > 0 && (
            <button
              type="button"
              onClick={() => setSegments([])}
              className="shrink-0 text-[11px] text-[var(--accent)] hover:underline"
            >
              恢复整条
            </button>
          )}
          <span className="flex-1" />
          <div className="hidden shrink-0 items-center gap-3 text-[11px] md:flex">
            {traces.map((trace) => (
              <span
                key={trace.name}
                className="inline-flex items-center gap-1"
                style={{ color: trace.color.startsWith("--") ? `var(${trace.color})` : trace.color }}
              >
                <i className="inline-block h-0.5 w-3 bg-current" />
                <span className="max-w-28 truncate">{trace.name}</span>
              </span>
            ))}
          </div>
          <button
            type="button"
            onClick={() => toggleInspector("analysis")}
            className="inline-flex h-7 shrink-0 items-center gap-1 rounded-[var(--radius-button)] border border-[var(--divider)] bg-[var(--bg-panel)] px-2 text-[11px] text-[var(--text-secondary)] hover:bg-[var(--hover)]"
          >
            <SlidersHorizontal size={11} />
            <span>选段</span>
          </button>
        </div>

        <div className="flex min-h-0 flex-1 flex-col p-2">
          <ChiChart
            view="cv"
            traces={traces}
            filename={displayNameOf(file).replace(/\.[^.]+$/, "") + "_CV"}
            paperPreview={paperViewMode}
            hideFloatingButtons
            onAxisTitleClick={openInspectorForAxis}
            exportActionsRef={exportActionsRef}
          />
        </div>
      </div>

      <EcInspectorDrawer
        viewKey="chi"
        styleConfig={{ paletteMode: "categorical", hasY2: false }}
        analysisContent={analysisContent}
        focusedChi={file}
      />
    </div>
  );
}

function parseAxisRange(minText: string, maxText: string, log: boolean): {
  range: AxisRange | undefined;
  invalid: string;
} {
  const minTrim = minText.trim();
  const maxTrim = maxText.trim();
  if (!minTrim && !maxTrim) return { range: undefined, invalid: "" };
  const minVal = minTrim ? Number(minTrim) : undefined;
  const maxVal = maxTrim ? Number(maxTrim) : undefined;
  if ((minVal !== undefined && !Number.isFinite(minVal)) || (maxVal !== undefined && !Number.isFinite(maxVal))) {
    return { range: undefined, invalid: "下轴范围需为有效数值" };
  }
  if (log && ((minVal !== undefined && minVal <= 0) || (maxVal !== undefined && maxVal <= 0))) {
    return { range: undefined, invalid: "频率对数轴范围须大于 0" };
  }
  if (minVal !== undefined && maxVal !== undefined && maxVal <= minVal) {
    return { range: undefined, invalid: "下轴最小值应小于最大值" };
  }
  return { range: { min: minVal, max: maxVal }, invalid: "" };
}

function EisView({
  file,
  active,
  onExportCsv,
  onExportCapabilities,
  onFit,
}: {
  file: EisFile;
  active: boolean;
  onExportCsv: () => Promise<void>;
  onExportCapabilities?: (caps: EcExportCapabilities) => void;
  onFit: (fit: ChiFit) => void;
}) {
  const frequencyLimits = file.points.reduce<[number, number]>(
    ([min, max], [f]) => [Math.min(min, f), Math.max(max, f)],
    [Infinity, 0],
  );
  const [view, setView] = useState<View>("nyquist");
  const [rawVisible, setRawVisible] = useState(true);
  const [fitVisible, setFitVisible] = useState(true);
  const [equalAspect, setEqualAspect] = useState(true);
  const [axisDrafts, setAxisDrafts] = useState<{ nyquist: { min: string; max: string }; freq: { min: string; max: string } }>({
    nyquist: { min: "", max: "" },
    freq: { min: "", max: "" },
  });
  const [model, setModel] = useState<FitModel>(file.fit?.model ?? "cpe2");
  const [weighting, setWeighting] = useState<Weighting>(file.fit?.weighting ?? "modulus");
  const [lower, setLower] = useState(String(file.fit?.requestedRange[0] ?? frequencyLimits[0]));
  const [upper, setUpper] = useState(String(file.fit?.requestedRange[1] ?? frequencyLimits[1]));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const documents = useChiSession((s) => s.documents);
  const aliases = useEcWorkspaceStore((s) => s.aliases);
  const colorOverrides = useEcWorkspaceStore((s) => s.colorOverrides);
  const catPalette = useEcWorkspaceStore((s) => s.plotStyle.categoricalPalette);
  const paperViewMode = useEcWorkspaceStore((s) => s.paperViewMode);
  const toggleInspector = useEcWorkspaceStore((s) => s.toggleInspector);
  const openInspectorForAxis = useEcWorkspaceStore((s) => s.openInspectorForAxis);
  const exportActionsRef = useRef<EcChartExportActions | null>(null);

  const rangeInvalid = !(Number(lower) > 0 && Number(upper) > Number(lower) && Number.isFinite(Number(upper)));
  const axisBucket = view === "nyquist" ? "nyquist" : "freq";
  const currentDraft = axisDrafts[axisBucket];
  const { range: xRange, invalid: xRangeError } = useMemo(
    () => parseAxisRange(currentDraft.min, currentDraft.max, view !== "nyquist"),
    [currentDraft.min, currentDraft.max, view],
  );
  const fileDisplayName = aliases[file.id]?.trim() || file.name;
  const rawColor = useMemo(() => {
    if (colorOverrides[file.id]) return colorOverrides[file.id];
    const idx = documents.findIndex((d) => d.id === file.id);
    return sampleCategoricalStyle(catPalette, idx >= 0 ? idx : 0).color;
  }, [colorOverrides, file.id, documents, catPalette]);
  const traces = useMemo(
    () =>
      eisTraces(file, view, rawVisible, fitVisible).map((tr) =>
        tr.color === "--chi-raw" ? { ...tr, color: rawColor } : tr,
      ),
    [file, view, rawVisible, fitVisible, rawColor],
  );
  const { fit } = file;
  const draft = fit && (fit.model !== model || fit.weighting !== weighting
    || fit.requestedRange[0] !== Number(lower) || fit.requestedRange[1] !== Number(upper));

  function setAxisDraft(field: "min" | "max", value: string) {
    setAxisDrafts((current) => ({
      ...current,
      [axisBucket]: { ...current[axisBucket], [field]: value },
    }));
  }

  function resetAxisDraft() {
    setAxisDrafts((current) => ({
      ...current,
      [axisBucket]: { min: "", max: "" },
    }));
  }

  async function runFit() {
    setBusy(true);
    setError("");
    try {
      onFit(await chiCommand<ChiFit>("fit", {
        id: file.id,
        model,
        weighting,
        min_hz: Number(lower),
        max_hz: Number(upper),
      }));
      setFitVisible(true);
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    if (!active || !onExportCapabilities) return;
    onExportCapabilities({
      canQuickImage: traces.length > 0,
      onQuickPng: () => void exportActionsRef.current?.quickPng(),
      onQuickSvg: () => void exportActionsRef.current?.quickSvg(),
      canPublication: traces.length > 0,
      onPublication: () => exportActionsRef.current?.openPublication(),
      canTraceCsv: true,
      traceLabel: "导出 EIS 原始 CSV",
      onTraceCsv: () => void onExportCsv(),
    });
  }, [active, onExportCapabilities, traces.length, onExportCsv]);

  const analysisContent = (
    <div className="space-y-3">
      <section className="space-y-2 rounded-[var(--radius-panel)] border border-[var(--divider)] bg-[var(--bg-panel)] p-2.5 text-[11px]">
        <div className="font-semibold text-[var(--text-secondary)]">等效电路拟合</div>
        <label className="grid gap-1 text-[var(--text-secondary)]">
          电路预设
          <select
            className="cex-input h-7 text-[11px]"
            value={model}
            onChange={(event) => setModel(event.target.value as FitModel)}
            disabled={busy}
          >
            {(Object.keys(modelNames) as FitModel[]).map((key) => (
              <option value={key} key={key}>{modelNames[key]}</option>
            ))}
          </select>
        </label>
        <div className="rounded bg-[var(--bg-sidebar)] px-2 py-1 font-mono text-[11px] text-[var(--text-primary)]">
          {file.models[model]}
        </div>
        <div className="grid grid-cols-2 gap-1.5">
          <label className="grid gap-0.5 text-[var(--text-secondary)]">
            最低频 (Hz)
            <input type="number" step="any" className="cex-input h-7 tabular-nums" value={lower} disabled={busy} onChange={(e) => setLower(e.target.value)} />
          </label>
          <label className="grid gap-0.5 text-[var(--text-secondary)]">
            最高频 (Hz)
            <input type="number" step="any" className="cex-input h-7 tabular-nums" value={upper} disabled={busy} onChange={(e) => setUpper(e.target.value)} />
          </label>
        </div>
        {rangeInvalid && <p className="text-[var(--warning-text)]">最低频率应大于零，且低于最高频率。</p>}
        <div className="flex items-center justify-between text-[var(--text-secondary)]">
          <span className="tabular-nums">{numberLabel(frequencyLimits[0])}–{numberLabel(frequencyLimits[1])} Hz</span>
          <button
            type="button"
            disabled={busy}
            className="text-[var(--accent)] hover:underline"
            onClick={() => { setLower(String(frequencyLimits[0])); setUpper(String(frequencyLimits[1])); }}
          >
            全频段
          </button>
        </div>
        <label className="grid gap-1 text-[var(--text-secondary)]">
          权重
          <select className="cex-input h-7 text-[11px]" value={weighting} onChange={(e) => setWeighting(e.target.value as Weighting)} disabled={busy}>
            <option value="modulus">按阻抗模值 |Z|</option>
            <option value="uniform">等权</option>
          </select>
        </label>
        <Button kind="primary" className="w-full justify-center" disabled={busy || rangeInvalid} onClick={() => void runFit()}>
          {busy ? "正在拟合…" : "运行拟合"}
        </Button>
        {error && <p className="text-[var(--danger-text)]" role="alert">{error}</p>}
      </section>

      {fit && (
        <section className="space-y-1.5 rounded-[var(--radius-panel)] border border-[var(--divider)] bg-[var(--bg-panel)] p-2.5 text-[11px]" aria-label="拟合结果">
          <div className="font-semibold text-[var(--text-secondary)]">拟合结果</div>
          {draft && <p className="text-[var(--warning-text)]">设置已更改，当前显示上一次拟合结果。</p>}
          <div className="flex items-baseline gap-2">
            <strong className="text-[15px] tabular-nums text-[var(--text-primary)]">{numberLabel(fit.relativeRmse, 3)}%</strong>
            <span className="text-[var(--text-secondary)]">相对均方根残差</span>
          </div>
          <p className="tabular-nums text-[var(--text-secondary)]">
            {fit.count} 个频点 · {numberLabel(fit.range[0])}–{numberLabel(fit.range[1])} Hz
          </p>
          <dl className="space-y-1 border-t border-[var(--divider)] pt-1.5">
            {fit.parameters.map(({ name, value, unit }) => (
              <div key={name} className="flex justify-between gap-2">
                <dt className="text-[var(--text-secondary)]">{name}</dt>
                <dd className="tabular-nums text-[var(--text-primary)]">{numberLabel(value)} {unit}</dd>
              </div>
            ))}
          </dl>
          {fit.warnings.map((warning) => <p className="text-[var(--warning-text)]" key={warning}>{warning}</p>)}
        </section>
      )}

      <section className="space-y-1.5 rounded-[var(--radius-panel)] border border-[var(--divider)] bg-[var(--bg-panel)] p-2.5 text-[11px]">
        <div className="flex items-center justify-between">
          <span className="font-semibold text-[var(--text-secondary)]">
            {view === "nyquist" ? "下轴 Z′ (Ω) 范围" : "下轴频率 (Hz) 范围"}
          </span>
          {(currentDraft.min !== "" || currentDraft.max !== "") && (
            <button type="button" className="text-[var(--accent)] hover:underline" onClick={resetAxisDraft}>
              全范围
            </button>
          )}
        </div>
        <div className="grid grid-cols-2 gap-1.5">
          <input
            type="number"
            step="any"
            min={view === "nyquist" ? undefined : "0"}
            aria-label="下轴最小值"
            placeholder="自动"
            className="cex-input h-7 tabular-nums"
            value={currentDraft.min}
            onChange={(event) => setAxisDraft("min", event.target.value)}
          />
          <input
            type="number"
            step="any"
            min={view === "nyquist" ? undefined : "0"}
            aria-label="下轴最大值"
            placeholder="自动"
            className="cex-input h-7 tabular-nums"
            value={currentDraft.max}
            onChange={(event) => setAxisDraft("max", event.target.value)}
          />
        </div>
        {xRangeError && <p className="text-[var(--danger-text)]" role="alert">{xRangeError}</p>}
      </section>

      <FileInformation file={file} />
    </div>
  );

  return (
    <div className="flex min-h-0 flex-1 overflow-hidden">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <div
          data-ec-l2-strip="chi-eis"
          className="flex h-[38px] shrink-0 items-center gap-2 overflow-x-auto border-b border-[var(--divider)] bg-[var(--bg-sidebar)]/55 px-3 text-[12px]"
        >
          <Segmented<View>
            value={view}
            onChange={(next) => { if (!(next === "residual" && !fit)) setView(next); }}
            options={[
              { value: "nyquist", label: "Nyquist" },
              { value: "bode", label: "Bode" },
              { value: "residual", label: "残差" },
            ]}
          />
          {view !== "residual" && (
            <>
              <button
                type="button"
                aria-pressed={rawVisible}
                onClick={() => setRawVisible(!rawVisible)}
                className={
                  rawVisible
                    ? "h-7 shrink-0 rounded-[var(--radius-button)] border border-[var(--accent)] bg-[var(--selected)] px-2 text-[11px] font-medium text-[var(--accent)]"
                    : "h-7 shrink-0 rounded-[var(--radius-button)] border border-[var(--divider)] bg-[var(--bg-panel)] px-2 text-[11px] text-[var(--text-secondary)] hover:bg-[var(--hover)]"
                }
              >
                原始点
              </button>
              <button
                type="button"
                aria-pressed={Boolean(fit && fitVisible)}
                disabled={!fit}
                onClick={() => setFitVisible(!fitVisible)}
                className={
                  fit && fitVisible
                    ? "h-7 shrink-0 rounded-[var(--radius-button)] border border-[var(--accent)] bg-[var(--selected)] px-2 text-[11px] font-medium text-[var(--accent)] disabled:opacity-45"
                    : "h-7 shrink-0 rounded-[var(--radius-button)] border border-[var(--divider)] bg-[var(--bg-panel)] px-2 text-[11px] text-[var(--text-secondary)] hover:bg-[var(--hover)] disabled:opacity-45"
                }
              >
                拟合曲线
              </button>
            </>
          )}
          {view === "nyquist" && (
            <button
              type="button"
              aria-pressed={equalAspect}
              onClick={() => setEqualAspect((v) => !v)}
              className={
                equalAspect
                  ? "h-7 shrink-0 rounded-[var(--radius-button)] border border-[var(--accent)] bg-[var(--selected)] px-2 text-[11px] font-medium text-[var(--accent)]"
                  : "h-7 shrink-0 rounded-[var(--radius-button)] border border-[var(--divider)] bg-[var(--bg-panel)] px-2 text-[11px] text-[var(--text-secondary)] hover:bg-[var(--hover)]"
              }
            >
              等比例
            </button>
          )}
          <span className="flex-1" />
          <button
            type="button"
            onClick={() => toggleInspector("analysis")}
            className="hidden h-7 shrink-0 items-center gap-1 rounded-[var(--radius-button)] border border-[var(--divider)] bg-[var(--bg-panel)] px-2 text-[11px] text-[var(--text-secondary)] hover:bg-[var(--hover)] lg:inline-flex"
          >
            <SlidersHorizontal size={11} />
            <span>电路参数</span>
          </button>
          <Button
            kind="primary"
            className="h-7 shrink-0 px-2.5 text-[11px]"
            disabled={busy || rangeInvalid}
            onClick={() => void runFit()}
          >
            <RefreshCw size={12} className={busy ? "animate-spin" : ""} />
            {busy ? "拟合中…" : "拟合"}
          </Button>
        </div>

        <div className="flex min-h-0 flex-1 flex-col p-2">
          <ChiChart
            view={view}
            traces={traces}
            filename={fileDisplayName.replace(/\.[^.]+$/, "") + "_" + view}
            xRange={xRange}
            equalAspect={equalAspect}
            paperPreview={paperViewMode}
            hideFloatingButtons
            onAxisTitleClick={openInspectorForAxis}
            exportActionsRef={exportActionsRef}
          />
        </div>
      </div>

      <EcInspectorDrawer
        viewKey="chi"
        styleConfig={{ paletteMode: "categorical", hasY2: view === "bode" }}
        analysisContent={analysisContent}
        focusedChi={file}
      />
    </div>
  );
}

/** 辰华 CV / EIS 多文件叠图对比视图：复用统一左侧工作集与右侧 Inspector（零第二侧栏）。 */
export function ChiCompareView({
  docs,
  selectedIds,
  compareSeq,
  active = true,
  onExportCapabilities,
}: {
  docs: ChiFile[];
  selectedIds: string[] | null;
  compareSeq: number;
  active?: boolean;
  onExportCapabilities?: (caps: EcExportCapabilities) => void;
}) {
  const overviewTarget = useSelectionStore((s) => s.overviewTarget);
  const chiCheckedIds = useEcWorkspaceStore((s) => s.chiCheckedIds);
  const setChiCheckedIds = useEcWorkspaceStore((s) => s.setChiCheckedIds);
  const setSidebarTab = useEcWorkspaceStore((s) => s.setSidebarTab);
  const aliases = useEcWorkspaceStore((s) => s.aliases);
  const colorOverrides = useEcWorkspaceStore((s) => s.colorOverrides);
  const catPalette = useEcWorkspaceStore((s) => s.plotStyle.categoricalPalette);
  const paperViewMode = useEcWorkspaceStore((s) => s.paperViewMode);
  const openInspectorForAxis = useEcWorkspaceStore((s) => s.openInspectorForAxis);
  const exportActionsRef = useRef<EcChartExportActions | null>(null);

  const [technique, setTechnique] = useState<Technique>(() => {
    const firstPicked = selectedIds?.length ? docs.find((d) => d.id === selectedIds[0]) : docs[0];
    return firstPicked?.kind === "EIS" ? "EIS" : "CV";
  });
  const [eisView, setEisView] = useState<"nyquist" | "bode">("nyquist");
  const [equalAspect, setEqualAspect] = useState(true);
  const lastSeqRef = useRef(compareSeq);

  // 显式外部 compare(ids) 仍走白名单 initialCheckedIds(selectedIds)，绝不自动全选。
  useEffect(() => {
    if (compareSeq === lastSeqRef.current) return;
    lastSeqRef.current = compareSeq;
    const whitelist = initialCheckedIds(selectedIds);
    setChiCheckedIds([...whitelist]);
    const firstPicked = selectedIds?.length ? docs.find((d) => d.id === selectedIds[0]) : undefined;
    if (firstPicked) setTechnique(firstPicked.kind);
  }, [compareSeq, selectedIds, docs, setChiCheckedIds]);

  const checkedSet = useMemo(() => new Set(chiCheckedIds), [chiCheckedIds]);
  const candidates = useMemo(() => docs.filter((doc) => doc.kind === technique), [docs, technique]);
  const activeDocs = useMemo(
    () => candidates.filter((doc) => checkedSet.has(doc.id)),
    [candidates, checkedSet],
  );
  const cvCount = docs.filter((d) => d.kind === "CV").length;
  const eisCount = docs.filter((d) => d.kind === "EIS").length;

  const traces = useMemo<Trace[]>(() => {
    const out: Trace[] = [];
    activeDocs.forEach((doc, idx) => {
      const docIdx = docs.findIndex((d) => d.id === doc.id);
      const color = colorOverrides[doc.id] || sampleCategoricalStyle(catPalette, docIdx >= 0 ? docIdx : idx).color;
      const label = aliases[doc.id]?.trim() || doc.name;
      if (technique === "CV" && doc.kind === "CV") {
        out.push({
          name: label,
          color,
          data: doc.points.map(([potential, current]) => [potential, current * 1_000]),
        });
      } else if (technique === "EIS" && doc.kind === "EIS") {
        const raw = eisTraces(doc, eisView, true, false);
        for (const trace of raw) {
          out.push({
            ...trace,
            name: eisView === "bode"
              ? `${label}${trace.axis === 1 ? " · 相位" : " · |Z|"}`
              : label,
            color,
          });
        }
      }
    });
    return out;
  }, [activeDocs, docs, technique, eisView, aliases, colorOverrides, catPalette]);

  const chartView: View = technique === "CV" ? "cv" : eisView;

  useEffect(() => {
    if (!active || !onExportCapabilities) return;
    onExportCapabilities({
      canQuickImage: traces.length > 0,
      onQuickPng: () => void exportActionsRef.current?.quickPng(),
      onQuickSvg: () => void exportActionsRef.current?.quickSvg(),
      canPublication: traces.length > 0,
      onPublication: () => exportActionsRef.current?.openPublication(),
    });
  }, [active, onExportCapabilities, traces.length]);

  const analysisContent = (
    <div className="space-y-2.5 text-[11px]">
      <div className="space-y-1.5 rounded-[var(--radius-panel)] border border-[var(--divider)] bg-[var(--bg-panel)] p-2.5">
        <div className="flex items-center justify-between">
          <span className="font-semibold text-[var(--text-secondary)]">对比文件管理</span>
          <span className="tabular-nums text-[var(--text-tertiary)]">
            已选 {activeDocs.length}/{candidates.length}
          </span>
        </div>
        <div className="flex gap-1.5">
          <Button
            kind="secondary"
            className="h-6 flex-1 justify-center text-[11px]"
            disabled={candidates.length === 0}
            onClick={() => setChiCheckedIds(candidates.map((d) => d.id))}
          >
            {t.ecPlot.compare.selectAll}
          </Button>
          <Button
            kind="ghost"
            className="h-6 flex-1 justify-center text-[11px]"
            onClick={() => setChiCheckedIds([])}
          >
            {t.ecPlot.compare.clear}
          </Button>
        </div>
        <p className="text-[var(--text-tertiary)]">
          可在左侧「工作集」自由勾选或取消任意 CV / EIS 文件。
        </p>
      </div>
    </div>
  );

  return (
    <div className="flex min-h-0 flex-1 overflow-hidden">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <div
          data-ec-l2-strip="chi-compare"
          className="flex h-[38px] shrink-0 items-center gap-2 overflow-x-auto border-b border-[var(--divider)] bg-[var(--bg-sidebar)]/55 px-3 text-[12px]"
        >
          {overviewTarget && (
            <Button
              kind="ghost"
              className="h-7 shrink-0 px-2 text-[11px]"
              onClick={() => openHubOverview({ entry: "hub", testFilter: technique === "EIS" ? "eis" : "cv" })}
            >
              <ArrowLeft size={12} /> 返回总览
            </Button>
          )}
          <Segmented<Technique>
            value={technique}
            onChange={setTechnique}
            options={[
              { value: "CV", label: `CV 伏安 (${cvCount})` },
              { value: "EIS", label: `EIS 阻抗 (${eisCount})` },
            ]}
          />
          {technique === "EIS" && (
            <>
              <Segmented<"nyquist" | "bode">
                value={eisView}
                onChange={setEisView}
                options={[
                  { value: "nyquist", label: "Nyquist" },
                  { value: "bode", label: "Bode" },
                ]}
              />
              {eisView === "nyquist" && (
                <button
                  type="button"
                  aria-pressed={equalAspect}
                  onClick={() => setEqualAspect((v) => !v)}
                  className={
                    equalAspect
                      ? "h-7 shrink-0 rounded-[var(--radius-button)] border border-[var(--accent)] bg-[var(--selected)] px-2 text-[11px] font-medium text-[var(--accent)]"
                      : "h-7 shrink-0 rounded-[var(--radius-button)] border border-[var(--divider)] bg-[var(--bg-panel)] px-2 text-[11px] text-[var(--text-secondary)] hover:bg-[var(--hover)]"
                  }
                >
                  等比例
                </button>
              )}
            </>
          )}
          <span className="flex-1" />
          <span className="shrink-0 text-[11px] tabular-nums text-[var(--text-secondary)]">
            已勾 {activeDocs.length} / {candidates.length}
          </span>
        </div>

        <div className="flex min-h-0 flex-1 flex-col p-2">
          {traces.length ? (
            <ChiChart
              view={chartView}
              traces={traces}
              equalAspect={equalAspect}
              paperPreview={paperViewMode}
              hideFloatingButtons
              onAxisTitleClick={openInspectorForAxis}
              exportActionsRef={exportActionsRef}
              filename={`辰华${technique}多文件对比_${chartView}`}
            />
          ) : (
            <div className="flex h-full flex-col items-center justify-center gap-2.5 p-6 text-center">
              <div className="text-[13px] font-medium text-[var(--text-primary)]">
                {t.ecPlot.compare.emptyChiTitle}
              </div>
              <div className="text-[12px] text-[var(--text-secondary)]">
                已打开 {candidates.length} 个 {technique} 文件 · 在左侧工作集勾选即刻叠加
              </div>
              <Button kind="secondary" onClick={() => setSidebarTab("workset")}>
                打开左侧工作集勾选
              </Button>
            </div>
          )}
        </div>
      </div>

      <EcInspectorDrawer
        viewKey="chi"
        styleConfig={{ paletteMode: "categorical", hasY2: technique === "EIS" && eisView === "bode" }}
        analysisContent={analysisContent}
        focusedChi={activeDocs[0] ?? candidates[0] ?? null}
      />
    </div>
  );
}
