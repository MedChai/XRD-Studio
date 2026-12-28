/** 电化学工作区里的辰华 CV/EIS 文档视图:CV 选段与叠加对比,EIS 等效电路拟合。
 *  文档来自 useChiSession;标签栏、空状态由统一的电化学工作区(CexWorkspace)负责。 */
import { useEffect, useMemo, useState } from "react";
import { ArrowLeft, FileDown, Plus } from "lucide-react";
import { Button, Segmented } from "../../../components/controls";
import { COMPARE_COLORS } from "../../../services/engine";
import { useSelectionStore, useUiStore } from "../../../stores";
import { openHubOverview } from "../../hub/performance/openHubOverview";
import { t } from "../../../i18n";
import { initialCheckedIds, pruneClosedCheckedIds } from "../cex/comparisonState";
import { chiArchiveItem, useEcArchive } from "../EcArchiveDialog";
import { ChiChart, eisTraces, type AxisRange, type Trace, type View } from "./ChiChart";
import {
  chiCommand, errorText, numberLabel,
  type ChiFile, type ChiFit, type CvFile, type EisFile, type FitModel, type Technique, type Weighting,
} from "./model";
import { afterFitSaved, useChiSession } from "./session";
import "./chi.css";

const modelNames: Record<FitModel, string> = { cpe: "单支路", cpe2: "双支路", warburg: "单支路 + 扩散" };

export function ChiDocumentView({ file }: { file: ChiFile }) {
  const toast = useUiStore((s) => s.showToast);
  const sampleId = useSelectionStore((s) => s.sampleId);
  const setFit = useChiSession((s) => s.setFit);

  async function exportCsv() {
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
  }

  const place = file.sampleName
    ? [file.projectName, file.sampleName].filter(Boolean).join(" / ")
    : "未添加到样品";
  return (
    <div className="chi-workspace">
      <div className="chi-main">
        <header className="chi-document">
          <div>
            <h2 title={file.path}>{file.name}</h2>
            <p>
              {file.kind === "CV" ? "循环伏安" : "交流阻抗"} <span>·</span> {place}
              <span>·</span> {file.pointCount.toLocaleString()} 个实测点
            </p>
          </div>
          <div className="flex shrink-0 gap-2">
            <Button onClick={() => void exportCsv()}><FileDown size={14} /> 导出 CSV</Button>
            {file.chiId == null && (
              <Button kind="primary" onClick={() =>
                useEcArchive.getState().open({ items: [chiArchiveItem(file)], sampleId })}>
                <Plus size={14} /> 添加到样品
              </Button>
            )}
          </div>
        </header>
        {file.kind === "CV"
          ? <CvView key={file.id} file={file} />
          : <EisView key={file.id} file={file} onFit={(fit) => {
              setFit(file.id, fit);
              if (fit.saved) afterFitSaved();
            }} />}
      </div>
    </div>
  );
}

function FileInformation({ file }: { file: ChiFile }) {
  const { metadata } = file;
  const facts = [
    ["仪器", metadata.instrument],
    ["测量时间", metadata.date],
    ["初始电位", metadata.initialPotential == null ? "" : `${metadata.initialPotential} V`],
    ...(file.kind === "CV"
      ? [["扫描速率", metadata.scanRate == null ? "" : `${numberLabel(metadata.scanRate * 1_000)} mV/s`],
         ["实测段数", String(file.segments.length)]]
      : [["交流振幅", metadata.amplitude == null ? "" : `${numberLabel(metadata.amplitude * 1_000)} mV`]]),
  ];
  return (
    <section className="chi-section">
      <h3>测量信息</h3>
      <dl className="chi-definition">
        {facts.filter(([, value]) => Boolean(value)).map(([label, value]) =>
          <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
      </dl>
      {file.warnings.map((warning) => <p key={warning} className="chi-warning">{warning}</p>)}
    </section>
  );
}

function CvView({ file }: { file: CvFile }) {
  const [segments, setSegments] = useState<number[]>([]);
  const [comparison, setComparison] = useState<string | null>(null);
  const documents = useChiSession((s) => s.documents);
  // 叠加对比只在已打开的 CV 之间选,不再额外读文件
  const candidates = documents.filter((item): item is CvFile => item.kind === "CV" && item.id !== file.id);
  const other = candidates.find((item) => item.id === comparison) ?? null;

  const traces = useMemo<Trace[]>(() => {
    const scale = ([potential, current]: [number, number]): [number, number] => [potential, current * 1_000];
    const colors = ["--chi-raw", "--chi-green", "--chi-violet", "--chi-fit"];
    const primary = segments.length
      ? segments.map((index, color) => ({
          name: `第 ${index + 1} 段`, color: colors[color % colors.length],
          data: file.points.slice(file.segments[index].start, file.segments[index].end).map(scale),
        }))
      : [{ name: file.name, color: "--chi-raw", data: file.points.map(scale) }];
    if (other) primary.push({ name: other.name, color: "--chi-compare", data: other.points.map(scale) });
    return primary;
  }, [segments, file, other]);

  return (
    <div className="chi-analysis">
      <div className="chi-figure">
        <div className="chi-figure-heading"><h3>循环伏安</h3>
          <div className="chi-legend">{traces.map((trace) =>
            <span key={trace.name} style={{ color: `var(${trace.color})` }}><i className="chi-line" />{trace.name}</span>)}</div>
        </div>
        <ChiChart view="cv" traces={traces} filename={file.name.replace(/\.[^.]+$/, "") + "_CV"} />
      </div>
      <aside className="chi-settings" aria-label="CV 选段">
        <section className="chi-section">
          <h3>扫描段</h3>
          <div className="chi-segments chi-tabs">
            <button type="button" aria-pressed={!segments.length} onClick={() => setSegments([])}>整条曲线</button>
            {file.segments.map(({ direction }, i) => <button key={i} type="button" aria-pressed={segments.includes(i)}
              onClick={() => setSegments((current) => current.includes(i)
                ? current.filter((index) => index !== i) : [...current, i])}>
              {i + 1} {direction > 0 ? "正扫" : direction < 0 ? "反扫" : "恒电位"}
            </button>)}
          </div>
          {candidates.length ? <label className="chi-field">叠加对比
            <select value={comparison ?? ""} onChange={(event) => setComparison(event.target.value || null)}>
              <option value="">选择另一条 CV</option>
              {candidates.map((item) => <option value={item.id} key={item.id}>
                {item.sampleName ? item.sampleName + " / " : ""}{item.name}
              </option>)}
            </select>
          </label> : <p className="chi-field">再打开一条 CV 即可叠加对比</p>}
        </section>
        <FileInformation file={file} />
      </aside>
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

function EisView({ file, onFit }: { file: EisFile; onFit: (fit: ChiFit) => void }) {
  const frequencyLimits = file.points.reduce<[number, number]>(([min, max], [f]) => [Math.min(min, f), Math.max(max, f)], [Infinity, 0]);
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
  const rangeInvalid = !(Number(lower) > 0 && Number(upper) > Number(lower) && Number.isFinite(Number(upper)));
  const axisBucket = view === "nyquist" ? "nyquist" : "freq";
  const currentDraft = axisDrafts[axisBucket];
  const { range: xRange, invalid: xRangeError } = useMemo(
    () => parseAxisRange(currentDraft.min, currentDraft.max, view !== "nyquist"),
    [currentDraft.min, currentDraft.max, view],
  );
  const traces = useMemo(() => eisTraces(file, view, rawVisible, fitVisible), [file, view, rawVisible, fitVisible]);
  const { fit } = file;
  const draft = fit && (fit.model !== model || fit.weighting !== weighting
    || fit.requestedRange[0] !== Number(lower) || fit.requestedRange[1] !== Number(upper));
  const tabs = [["nyquist", "Nyquist"], ["bode", "Bode"], ["residual", "残差"]] as const;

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
        id: file.id, model, weighting, min_hz: Number(lower), max_hz: Number(upper),
      }));
      setFitVisible(true);
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="chi-analysis">
      <div className="chi-figure">
        <div className="chi-figure-heading">
          <div className="chi-tabs" aria-label="阻抗图类型">
            {tabs.map(([value, label]) => <button key={value} type="button" aria-pressed={view === value}
              disabled={value === "residual" && !fit} onClick={() => setView(value)}>{label}</button>)}
          </div>
          {view !== "residual" ? <div className="chi-legend">
            <button type="button" aria-pressed={rawVisible} onClick={() => setRawVisible(!rawVisible)}>
              <i className="chi-dot" />原始点
            </button>
            <button type="button" aria-pressed={Boolean(fit && fitVisible)} disabled={!fit}
              onClick={() => setFitVisible(!fitVisible)}><i className="chi-line" />拟合曲线</button>
          </div> : <div className="chi-legend">
            <span><i className="chi-dot" />实部残差</span>
            <span><i className="chi-dot chi-fit-dot" />虚部残差</span>
          </div>}
        </div>
        <ChiChart
          view={view}
          traces={traces}
          filename={file.name.replace(/\.[^.]+$/, "") + "_" + view}
          xRange={xRange}
          equalAspect={equalAspect}
        />
        <div className="chi-axis-bar" role="group" aria-label="下轴范围设置">
          <span>{view === "nyquist" ? "下轴 Z′ (Ω)" : "下轴 频率 (Hz)"}</span>
          <input
            type="number"
            step="any"
            min={view === "nyquist" ? undefined : "0"}
            aria-label="下轴最小值"
            placeholder="自动"
            value={currentDraft.min}
            onChange={(event) => setAxisDraft("min", event.target.value)}
          />
          <span>–</span>
          <input
            type="number"
            step="any"
            min={view === "nyquist" ? undefined : "0"}
            aria-label="下轴最大值"
            placeholder="自动"
            value={currentDraft.max}
            onChange={(event) => setAxisDraft("max", event.target.value)}
          />
          {(currentDraft.min !== "" || currentDraft.max !== "") && (
            <button type="button" className="chi-axis-reset" onClick={resetAxisDraft}>
              全范围
            </button>
          )}
          {view === "nyquist" && (
            <label className="ml-auto">
              <input
                type="checkbox"
                checked={equalAspect}
                onChange={(event) => setEqualAspect(event.target.checked)}
              />
              保持横纵轴等比例
            </label>
          )}
          {xRangeError && <span className="chi-axis-invalid" role="alert">{xRangeError}</span>}
        </div>
        <div className="chi-figure-note">
          {view === "nyquist" ? (equalAspect ? "横纵轴等比例" : "横纵轴自由比例") : view === "residual" ? "残差 = 拟合值 − 实测值" : "频率使用对数坐标"}
          {fit && fitVisible && view !== "residual" && fit.count < file.pointCount && <span>淡蓝色为拟合频段外的原始点</span>}
        </div>
      </div>
      <aside className="chi-settings" aria-label="EIS 拟合">
        <section className="chi-section">
          <h3>等效电路拟合</h3>
          <label className="chi-field">电路预设
            <select value={model} onChange={(event) => setModel(event.target.value as FitModel)} disabled={busy}>
              {(Object.keys(modelNames) as FitModel[]).map((key) => <option value={key} key={key}>{modelNames[key]}</option>)}
            </select>
          </label>
          <div className="chi-circuit">{file.models[model]}</div>
          <div className="chi-range">
            <label className="chi-field">最低频率 (Hz)
              <input type="number" step="any" value={lower} disabled={busy} onChange={(event) => setLower(event.target.value)} />
            </label>
            <label className="chi-field">最高频率 (Hz)
              <input type="number" step="any" value={upper} disabled={busy} onChange={(event) => setUpper(event.target.value)} />
            </label>
          </div>
          {rangeInvalid && <p className="chi-warning">最低频率应大于零，且低于最高频率。</p>}
          <div className="chi-range-line">
            <span>{numberLabel(frequencyLimits[0])}–{numberLabel(frequencyLimits[1])} Hz 实测</span>
            <button type="button" disabled={busy} onClick={() => {
              setLower(String(frequencyLimits[0]));
              setUpper(String(frequencyLimits[1]));
            }}>全频段</button>
          </div>
          <label className="chi-field">权重
            <select value={weighting} onChange={(event) => setWeighting(event.target.value as Weighting)} disabled={busy}>
              <option value="modulus">按阻抗模值 |Z|</option>
              <option value="uniform">等权</option>
            </select>
          </label>
          <Button kind="primary" className="chi-fit-button" disabled={busy || rangeInvalid}
            onClick={() => void runFit()}>{busy ? "正在拟合…" : "运行拟合"}</Button>
          {error && <p className="chi-warning" role="alert">{error}</p>}
        </section>
        {fit && <section className="chi-section chi-results" aria-label="拟合结果">
          <h3>拟合结果</h3>
          {draft && <p className="chi-warning">设置已更改，当前显示上一次拟合结果。</p>}
          <div className="chi-metric">
            <strong>{numberLabel(fit.relativeRmse, 3)}%</strong><span>相对均方根残差</span>
          </div>
          <p>{fit.count} 个频点 · {numberLabel(fit.range[0])}–{numberLabel(fit.range[1])} Hz</p>
          <dl className="chi-definition">
            {fit.parameters.map(({ name, value, unit }) => <div key={name}><dt>{name}</dt><dd>{numberLabel(value)} {unit}</dd></div>)}
          </dl>
          {fit.warnings.map((warning) => <p className="chi-warning" key={warning}>{warning}</p>)}
          {file.chiId == null && <p>未添加到样品：拟合结果只在本次打开期间保留。</p>}
        </section>}
        <FileInformation file={file} />
      </aside>
    </div>
  );
}

/** 辰华 CV / EIS 多文件叠图对比视图：复用 ChiChart 与 eisTraces，支持从总览勾选集合直达并保留勾选返回。 */
export function ChiCompareView({
  docs,
  selectedIds,
  compareSeq,
}: {
  docs: ChiFile[];
  selectedIds: string[] | null;
  compareSeq: number;
}) {
  const overviewTarget = useSelectionStore((s) => s.overviewTarget);
  const [technique, setTechnique] = useState<Technique>(() => {
    const firstPicked = selectedIds?.length ? docs.find((d) => d.id === selectedIds[0]) : docs[0];
    return firstPicked?.kind === "EIS" ? "EIS" : "CV";
  });
  const [eisView, setEisView] = useState<"nyquist" | "bode">("nyquist");
  const [equalAspect, setEqualAspect] = useState(true);
  const [checkedIds, setCheckedIds] = useState<Set<string>>(() => initialCheckedIds(selectedIds));

  // 每次从外部重新发起 compare(ids) 时重置选中集合与技术类型；无显式 selectedIds 时保持不自动全选。
  useEffect(() => {
    if (selectedIds) {
      setCheckedIds(new Set(selectedIds));
      const firstPicked = selectedIds.length ? docs.find((d) => d.id === selectedIds[0]) : undefined;
      if (firstPicked) setTechnique(firstPicked.kind);
    } else if (compareSeq > 0) {
      setCheckedIds(new Set());
    }
    // 仅响应 compareSeq 变化，避免切换标签或关闭单文件时覆盖用户手动勾选
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [compareSeq]);

  // 清理已关闭的文件 ID（新开 CHI 标签绝不自动勾选进来）
  useEffect(() => {
    const openSet = new Set(docs.map((d) => d.id));
    setCheckedIds((prev) => pruneClosedCheckedIds(prev, openSet));
  }, [docs]);

  const candidates = useMemo(
    () => docs.filter((doc) => doc.kind === technique),
    [docs, technique],
  );
  const activeDocs = useMemo(
    () => candidates.filter((doc) => checkedIds.has(doc.id)),
    [candidates, checkedIds],
  );
  const cvCount = docs.filter((d) => d.kind === "CV").length;
  const eisCount = docs.filter((d) => d.kind === "EIS").length;

  const traces = useMemo<Trace[]>(() => {
    const out: Trace[] = [];
    activeDocs.forEach((doc, idx) => {
      const color = COMPARE_COLORS[idx % COMPARE_COLORS.length];
      if (technique === "CV" && doc.kind === "CV") {
        out.push({
          name: doc.name,
          color,
          data: doc.points.map(([potential, current]) => [potential, current * 1_000]),
        });
      } else if (technique === "EIS" && doc.kind === "EIS") {
        const raw = eisTraces(doc, eisView, true, false);
        for (const trace of raw) {
          out.push({
            ...trace,
            name: eisView === "bode"
              ? `${doc.name}${trace.axis === 1 ? " · 相位" : " · |Z|"}`
              : doc.name,
            color,
          });
        }
      }
    });
    return out;
  }, [activeDocs, technique, eisView]);

  const chartView: View = technique === "CV" ? "cv" : eisView;

  function toggleDoc(id: string) {
    setCheckedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  return (
    <div className="chi-workspace">
      <div className="chi-analysis h-full min-h-0 flex-1">
        <div className="chi-figure min-w-0">
          <div className="chi-figure-heading flex-wrap gap-2">
            <div className="flex items-center gap-2">
              {overviewTarget && (
                <Button kind="ghost" className="h-7 px-2 text-[11px]" onClick={() => openHubOverview({ entry: "hub", testFilter: technique === "EIS" ? "eis" : "cv" })}>
                  <ArrowLeft size={13} /> 返回总览
                </Button>
              )}
              <h3 className="text-[13px] font-semibold">
                {technique === "CV" ? "CV 多文件叠图对比" : `EIS 多文件叠图对比（${eisView === "nyquist" ? "Nyquist" : "Bode"}）`}
              </h3>
            </div>
            <div className="flex items-center gap-2">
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
                    <label className="flex items-center gap-1 text-[11px] text-[var(--text-secondary)]">
                      <input type="checkbox" checked={equalAspect} onChange={(e) => setEqualAspect(e.target.checked)} />
                      等比例
                    </label>
                  )}
                </>
              )}
            </div>
          </div>
          {activeDocs.length > 0 && (
            <div className="chi-legend flex-wrap gap-x-3 gap-y-1 border-b border-[var(--divider)] px-3 py-1.5 text-[11px]">
              {activeDocs.map((doc, idx) => (
                <span key={doc.id} className="inline-flex items-center gap-1.5">
                  <i
                    className="inline-block h-2 w-3 rounded-[1px]"
                    style={{ backgroundColor: COMPARE_COLORS[idx % COMPARE_COLORS.length] }}
                  />
                  <span>{doc.filename}</span>
                </span>
              ))}
            </div>
          )}
          <div className="min-h-0 flex-1">
            {traces.length ? (
              <ChiChart
                view={chartView}
                traces={traces}
                equalAspect={equalAspect}
                filename={`辰华${technique}多文件对比_${chartView}`}
              />
            ) : (
              <div className="flex h-full flex-col items-center justify-center gap-2 p-6 text-center">
                <div className="text-[13px] font-medium text-[var(--text-primary)]">
                  {t.ecPlot.compare.emptyChiTitle}
                </div>
                <div className="text-[11px] text-[var(--text-secondary)]">
                  已打开 {candidates.length} 个 {technique} 文件 · 勾选即刻叠加，避免无关曲线干扰
                </div>
              </div>
            )}
          </div>
        </div>
        <aside className="chi-settings" aria-label="选择叠图文件">
          <section className="chi-section space-y-2">
            <h3>技术类型</h3>
            <Segmented<Technique>
              value={technique}
              onChange={setTechnique}
              options={[
                { value: "CV", label: `CV (${cvCount})` },
                { value: "EIS", label: `EIS (${eisCount})` },
              ]}
            />
          </section>
          <section className="chi-section space-y-2">
            <div className="flex items-center justify-between gap-2">
              <h3>对比文件</h3>
              <div className="flex items-center gap-2 text-[11px]">
                <span className="text-[var(--text-secondary)]">
                  已选 {activeDocs.length}/{candidates.length}
                </span>
                {candidates.length > 0 && (
                  <>
                    <button
                      type="button"
                      className="text-[var(--accent)] hover:underline"
                      onClick={() => setCheckedIds(new Set(candidates.map((d) => d.id)))}
                    >
                      {t.ecPlot.compare.selectAll}
                    </button>
                    <button
                      type="button"
                      className="text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:underline"
                      onClick={() => setCheckedIds(new Set())}
                    >
                      {t.ecPlot.compare.clear}
                    </button>
                  </>
                )}
              </div>
            </div>
            {candidates.length === 0 ? (
              <p className="text-[12px] text-[var(--text-secondary)]">当前没有已打开的 {technique} 文件</p>
            ) : (
              <div className="space-y-1">
                {candidates.map((doc) => {
                  const checked = checkedIds.has(doc.id);
                  const activeIdx = activeDocs.findIndex((item) => item.id === doc.id);
                  return (
                    <label
                      key={doc.id}
                      title={doc.path}
                      className="flex cursor-pointer items-center gap-2 rounded-[var(--radius-input)] border border-[var(--divider)] px-2 py-1.5 text-[12px] hover:bg-[var(--hover)]"
                    >
                      <input type="checkbox" checked={checked} onChange={() => toggleDoc(doc.id)} />
                      {activeIdx >= 0 && (
                        <i
                          className="inline-block h-2.5 w-2.5 shrink-0 rounded-full"
                          style={{ backgroundColor: COMPARE_COLORS[activeIdx % COMPARE_COLORS.length] }}
                        />
                      )}
                      <span className="min-w-0 flex-1 truncate">{doc.filename}</span>
                      <span className="shrink-0 text-[11px] text-[var(--text-secondary)]">{doc.pointCount} 点</span>
                    </label>
                  );
                })}
              </div>
            )}
          </section>
        </aside>
      </div>
    </div>
  );
}
