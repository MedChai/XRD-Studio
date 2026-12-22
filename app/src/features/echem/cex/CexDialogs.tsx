import * as Dialog from "@radix-ui/react-dialog";
import { useEffect, useState, type ReactNode } from "react";
import { AlertTriangle, ChevronDown, ChevronRight, X } from "lucide-react";
import { Button } from "../../../components/controls";
import { useUiStore } from "../../../stores";
import { beginLoadingToast } from "../../../stores/loadingToast";
import {
  CEX_COLUMNS, CEX_LEVELS, cexCommand, errorText,
  type CexDocument, type CexFormat, type CexLevel, type CexPlannedProcedure, type CexProcedurePayload,
} from "./model";
import {
  formatActivationLabel,
  formatConditionText,
  formatDurationCompact,
  formatEntryParameter,
  formatExecutionCycleRange,
} from "./procedureFormat";
import { useCexSession } from "./session";

export function CexDialog({
  title, description, onClose, children, busy, wide,
}: {
  title: string; description: string; onClose: () => void; children: ReactNode; busy?: boolean; wide?: boolean;
}) {
  return (
    <Dialog.Root open onOpenChange={(open) => { if (!open && !busy) onClose(); }}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-black/25 backdrop-blur-[2px]" />
        <Dialog.Content
          className={`fixed left-1/2 top-1/2 z-50 max-h-[85vh] ${wide ? "w-[min(94vw,56rem)]" : "w-[min(94vw,34rem)]"} -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-[var(--radius-dialog)] border border-[var(--divider)] bg-[var(--bg-elevated)] p-5 shadow-[var(--shadow-dialog)]`}
        >
          <div className="flex items-start justify-between gap-4">
            <div>
              <Dialog.Title className="text-[16px] font-semibold text-[var(--text-primary)]">{title}</Dialog.Title>
              <Dialog.Description className="mt-1 break-all text-[12px] text-[var(--text-secondary)]">{description}</Dialog.Description>
            </div>
            <Dialog.Close
              disabled={busy} aria-label="关闭"
              className="rounded-[var(--radius-control)] p-1 text-[var(--text-secondary)] hover:bg-[var(--hover)]"
            >
              <X size={16} />
            </Dialog.Close>
          </div>
          {children}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

export function CexExportDialog({ doc, cycles: initialCycles, onClose }: {
  doc: CexDocument; cycles: string; onClose: () => void;
}) {
  const [level, setLevel] = useState<CexLevel>(doc.counts.cycles ? "cycles" : "records");
  const [format, setFormat] = useState<CexFormat>("xlsx");
  const [cycles, setCycles] = useState(initialCycles);
  const [excluded, setExcluded] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const fields = CEX_COLUMNS[level];
  const columns = fields.map((field) => field.key).filter((key) => !excluded.has(key));

  async function submit() {
    setBusy(true);
    setError("");
    try {
      const { save } = await import("@tauri-apps/plugin-dialog");
      const path = await save({
        title: "导出蓝电" + CEX_LEVELS[level] + "数据",
        defaultPath: doc.filename.replace(/\.cex$/i, "") + "-" + CEX_LEVELS[level] + "." + format,
        filters: [{ name: format.toUpperCase(), extensions: [format] }],
      });
      if (!path) return;
      const result = await cexCommand<{ rows: number; path: string }>("export", {
        id: doc.id, level, cycles, columns, format, path,
      });
      useUiStore.getState().showToast("success", "已导出 " + result.rows.toLocaleString() + " 行：" + result.path);
      onClose();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <CexDialog title="导出蓝电数据" description={doc.filename} {...{ onClose, busy }}>
      <div className="my-4 grid grid-cols-2 gap-3">
        <label className="flex flex-col gap-1 text-[12px]">
          数据层级
          <select
            className="cex-input" value={level} disabled={busy}
            onChange={(event) => {
              setLevel(event.target.value as CexLevel);
              setExcluded(new Set());
            }}
          >
            {Object.entries(CEX_LEVELS).map(([key, name]) => <option key={key} value={key}>{name}</option>)}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-[12px]">
          文件格式
          <select
            className="cex-input" value={format} disabled={busy}
            onChange={(event) => setFormat(event.target.value as CexFormat)}
          >
            <option value="xlsx">Excel (.xlsx)</option>
            <option value="csv">CSV</option>
            <option value="txt">TXT（制表符分隔）</option>
          </select>
        </label>
        {doc.counts.cycles > 0 && (
          <label className="col-span-2 flex flex-col gap-1 text-[12px]">
            循环范围
            <input
              className="cex-input" placeholder="留空为全部，可输入 1-20s5 或 r2"
              value={cycles} disabled={busy} onChange={(event) => setCycles(event.target.value)}
            />
          </label>
        )}
      </div>
      <fieldset className="grid grid-cols-2 gap-2 rounded-[var(--radius-panel)] border border-[var(--divider)] p-3 text-[12px]" disabled={busy}>
        <legend className="px-1">导出列</legend>
        {fields.map((field) => (
          <label key={field.key} className="flex items-center gap-2">
            <input type="checkbox" checked={!excluded.has(field.key)} onChange={(event) => {
              const next = new Set(excluded);
              if (event.target.checked) next.delete(field.key);
              else next.add(field.key);
              setExcluded(next);
            }} />
            {field.label}
          </label>
        ))}
      </fieldset>
      {error && <p role="alert" className="mt-3 text-[12px] text-[var(--danger)]">{error}</p>}
      <div className="mt-4 flex justify-end gap-2">
        <Button kind="ghost" disabled={busy} onClick={onClose}>取消</Button>
        <Button kind="primary" disabled={busy || !columns.length || !doc.counts[level]}
          onClick={() => void submit()}>{busy ? "正在导出…" : "保存文件"}</Button>
      </div>
    </CexDialog>
  );
}

function ProcedureVersionCard({ proc, defaultOpen }: { proc: CexPlannedProcedure; defaultOpen: boolean }) {
  const [open, setOpen] = useState(defaultOpen);
  const execEntries = proc.entries.filter((e) => e.withinExecutable && (e.kind === 2 || e.kind === 11));
  return (
    <div className="rounded-[var(--radius-input)] border border-[var(--divider)] bg-[var(--bg-panel)]">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="flex w-full items-center gap-2 px-3 py-2 text-left text-[12px] hover:bg-[var(--hover)]"
      >
        {open ? <ChevronDown size={14} className="shrink-0" /> : <ChevronRight size={14} className="shrink-0" />}
        <span className="font-semibold text-[var(--text-primary)]">
          版本 {proc.index + 1}：{proc.name || "未命名工艺"}
        </span>
        {proc.summaryText && (
          <span className="truncate rounded bg-[var(--selected)] px-1.5 py-0.5 text-[11px] text-[var(--text-secondary)]">
            {proc.summaryText}
          </span>
        )}
        <span className="ml-auto shrink-0 text-[11px] text-[var(--text-secondary)]">
          {proc.startTime || "时间未提供"}
        </span>
      </button>
      {open && (
        <div className="border-t border-[var(--divider)] px-3 py-2 text-[11px]">
          <div className="mb-2 flex flex-wrap gap-x-4 gap-y-1 text-[var(--text-secondary)]">
            <span>来源：{proc.available ? `原生 Format ${proc.nativeFormat}` : "仅标题（未读到原生程序）"}</span>
            {proc.nominalCapacityAh != null && <span>标称 1C：{Number((proc.nominalCapacityAh * 1000).toPrecision(4))} mAh</span>}
            {proc.note && <span>备注：{proc.note}</span>}
            {proc.hasUnverifiedCodes && (
              <span className="text-amber-700 dark:text-amber-300">含未验证模式/条件码，已保留原码</span>
            )}
            {proc.decodeError && (
              <span className="text-[var(--danger)]">解析提示：{proc.decodeError}</span>
            )}
          </div>
          {execEntries.length > 0 ? (
            <div className="max-h-60 overflow-auto rounded border border-[var(--divider)] bg-[var(--bg-elevated)]">
              <table className="w-full border-collapse text-left text-[11px] tabular-nums">
                <thead className="sticky top-0 bg-[var(--bg-sidebar)] text-[var(--text-secondary)]">
                  <tr>
                    <th className="w-16 px-2 py-1">目录步号</th>
                    <th className="w-28 px-2 py-1">模式</th>
                    <th className="w-24 px-2 py-1">参数 / 跳转</th>
                    <th className="px-2 py-1">截止条件（原始比较码）</th>
                  </tr>
                </thead>
                <tbody>
                  {execEntries.map((entry) => (
                    <tr key={entry.directoryIndex} className="border-t border-[var(--divider)]">
                      <td className="px-2 py-1 text-[var(--text-secondary)]">{entry.directoryIndex}</td>
                      <td className="px-2 py-1 font-medium">{entry.modeLabel ?? entry.kindLabel}</td>
                      <td className="px-2 py-1">{formatEntryParameter(entry)}</td>
                      <td className="px-2 py-1 text-[var(--text-secondary)]">
                        {entry.kind === 11
                          ? formatConditionText(entry.condition)
                          : entry.conditions?.length
                            ? entry.conditions.map((c, idx) => <div key={idx}>{formatConditionText(c)}</div>)
                            : entry.parseStatus === "raw_unparsed"
                              ? "多条件/扩展格式（未强译）"
                              : "—"}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <div className="text-[var(--text-secondary)]">无已解析可执行工步。</div>
          )}
        </div>
      )}
    </div>
  );
}

export function CexInfoDialog({
  doc, onClose, onEditMass,
}: {
  doc: CexDocument; onClose: () => void; onEditMass?: () => void;
}) {
  const [procData, setProcData] = useState<CexProcedurePayload | null>(null);
  const [procLoading, setProcLoading] = useState(true);
  const [procError, setProcError] = useState("");
  const [section, setSection] = useState<"planned" | "executed" | "events">("planned");

  useEffect(() => {
    let cancelled = false;
    setProcLoading(true);
    setProcError("");
    const loading = beginLoadingToast("正在读取程序设定与执行摘要…", doc.filename);
    cexCommand<CexProcedurePayload>("procedure", { id: doc.id })
      .then((res) => {
        if (!cancelled) {
          setProcData(res);
          if (!res.plannedProcedures.some((p) => p.available) && res.executionSummary.length) {
            setSection("executed");
          }
        }
      })
      .catch((err) => {
        if (!cancelled) setProcError(errorText(err));
      })
      .finally(() => {
        loading.finish();
        if (!cancelled) setProcLoading(false);
      });
    return () => {
      cancelled = true;
      loading.finish();
    };
  }, [doc.id, doc.filename]);

  const info: [string, string, boolean?][] = [
    ["通道", doc.channel], ["电池条码", doc.barcode], ["电池批号", doc.batch],
    ["活性物质", doc.massMg == null ? "—" : Number(doc.massMg.toFixed(4)) + " mg", true],
    ["启动时间", doc.startTime], ["结束时间", doc.endTime], ["通道备注", doc.note],
  ];
  const analysis = procData?.analysisSummary;
  const evSummary = procData?.eventSummary;

  return (
    <CexDialog title="工作信息" description={doc.filename} onClose={onClose} wide>
      <dl className="my-4 grid grid-cols-[auto_1fr] gap-x-5 gap-y-1.5 text-[12px] sm:grid-cols-[auto_1fr_auto_1fr]">
        {info.map(([label, value, editableMass]) => (
          <div key={label} className="contents">
            <dt className="text-[var(--text-secondary)]">{label}</dt>
            <dd className="flex flex-wrap items-center gap-2 whitespace-pre-wrap break-all">
              <span>{value || "—"}</span>
              {editableMass && onEditMass && (
                <button
                  type="button"
                  className="text-[var(--accent)] hover:underline"
                  onClick={onEditMass}
                >
                  修改
                </button>
              )}
            </dd>
          </div>
        ))}
      </dl>

      <div className="mt-4 border-t border-[var(--divider)] pt-4">
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-[13px] font-semibold">程序设定与执行核对</h3>
          {procData && (
            <span className="text-[11px] text-[var(--text-secondary)]">
              {procData.source === "native_v55" ? "原始程序 (Format 55)" : "执行工步回退"}
              {procData.hasPlanStepMapping ? " · 含计划步号映射" : " · 无计划步号映射"}
            </span>
          )}
        </div>

        {procLoading && (
          <p className="py-4 text-[12px] text-[var(--text-secondary)]">正在读取原始程序设定与执行摘要…</p>
        )}
        {procError && (
          <p role="alert" className="rounded bg-red-500/10 px-3 py-2 text-[12px] text-[var(--danger)]">{procError}</p>
        )}

        {procData && analysis && (
          <div className="space-y-3">
            {/* Top summary verification strip */}
            <div className="rounded-[var(--radius-input)] border border-[var(--divider)] bg-[var(--bg-panel)] p-3 text-[12px]">
              <div className="flex flex-wrap items-center gap-2">
                <span className="rounded bg-[var(--accent)]/15 px-2 py-0.5 text-[11px] font-semibold text-[var(--accent)]">
                  {analysis.programTypeLabel}
                </span>
                <span className="text-[var(--text-primary)]">
                  活化圈：<b>{formatActivationLabel(analysis)}</b>
                </span>
                {analysis.gittFirstPulseCycle != null && (
                  <span className="text-[var(--text-primary)]">
                    GITT 起点：<b>C{analysis.gittFirstPulseCycle}{analysis.gittFirstPulseStep != null ? ` 第 ${analysis.gittFirstPulseStep} 步` : ""}</b>
                    {analysis.gittQuality === "abnormal" && (
                      <span className="ml-1 rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-medium text-amber-700 dark:text-amber-300">
                        脉冲异常
                      </span>
                    )}
                  </span>
                )}
                <span className="text-[var(--text-primary)]">
                  正式起始：<b>{analysis.baseCycle != null ? `C${analysis.baseCycle}` : "留空"}</b>
                </span>
                {evSummary && evSummary.total > 0 && (
                  <span className="ml-auto rounded bg-[var(--selected)] px-2 py-0.5 text-[11px] text-[var(--text-secondary)]">
                    {evSummary.terminalStatus}
                  </span>
                )}
              </div>
              {analysis.reason && (
                <p className="mt-1.5 text-[11px] text-[var(--text-secondary)]">
                  判定依据：{analysis.reason}
                  {analysis.evidence ? `（${analysis.evidence}）` : ""}
                </p>
              )}
              {analysis.warnings.length > 0 && (
                <div className="mt-2 flex items-start gap-1.5 rounded bg-amber-500/10 px-2.5 py-1.5 text-[11px] text-amber-700 dark:text-amber-300">
                  <AlertTriangle size={13} className="mt-0.5 shrink-0" />
                  <div className="space-y-0.5">
                    {analysis.warnings.map((w, idx) => <div key={idx}>{w}</div>)}
                  </div>
                </div>
              )}
            </div>

            {/* Sub-navigation tabs */}
            <div className="flex flex-wrap items-center gap-1 border-b border-[var(--divider)] text-[12px]">
              {([
                ["planned", `原始程序设定 (${procData.plannedProcedures.length})`],
                ["executed", `实际执行摘要 (${procData.executionSummary.length})`],
                ["events", `测试事件 (${procData.testEvents.length})`],
              ] as const).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => setSection(key)}
                  className={`border-b-2 px-3 py-1.5 font-medium transition-colors ${
                    section === key
                      ? "border-[var(--accent)] text-[var(--accent)]"
                      : "border-transparent text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>

            {section === "planned" && (
              <div className="space-y-2">
                {procData.plannedProcedures.length > 0 ? (
                  procData.plannedProcedures.map((proc) => (
                    <ProcedureVersionCard
                      key={proc.index}
                      proc={proc}
                      defaultOpen={procData.plannedProcedures.length === 1 || proc.index === procData.plannedProcedures.length - 1}
                    />
                  ))
                ) : (
                  <p className="text-[12px] text-[var(--text-secondary)]">未读到工艺版本信息。</p>
                )}
              </div>
            )}

            {section === "executed" && (
              procData.executionSummary.length > 0 ? (
                <div className="max-h-64 overflow-auto rounded-[var(--radius-input)] border border-[var(--divider)]">
                  <table className="w-full border-collapse text-left text-[11px] tabular-nums">
                    <thead className="sticky top-0 bg-[var(--bg-sidebar)] text-[var(--text-secondary)]">
                      <tr>
                        <th className="px-2 py-1.5">圈范围</th>
                        <th className="px-2 py-1.5">工步</th>
                        <th className="px-2 py-1.5">模式序列 / 脉冲统计</th>
                        <th className="px-2 py-1.5 text-right">C 值</th>
                        <th className="px-2 py-1.5 text-right">实测电流</th>
                        <th className="px-2 py-1.5 text-right">总时长</th>
                        <th className="px-2 py-1.5 text-right">终压 (V)</th>
                      </tr>
                    </thead>
                    <tbody>
                      {procData.executionSummary.map((block, idx) => (
                        <tr key={idx} className="border-t border-[var(--divider)]">
                          <td className="px-2 py-1.5 font-medium whitespace-nowrap">{formatExecutionCycleRange(block)}</td>
                          <td className="px-2 py-1.5 text-[var(--text-secondary)] whitespace-nowrap">{block.stepStart}–{block.stepEnd}</td>
                          <td className="px-2 py-1.5">
                            {block.kind === "gitt_pulse" ? (
                              <span>
                                GITT 脉冲 {block.pulseCount ?? 0} 步 / 静置 {block.restCount ?? 0} 步
                                {block.typicalPulseSeconds != null && `（典型 ${Math.round(block.typicalPulseSeconds)} s`}
                                {block.typicalRestSeconds != null && ` / ${Math.round(block.typicalRestSeconds)} s`}
                                {block.typicalPulseSeconds != null && "）"}
                              </span>
                            ) : (
                              block.modes.join(" → ")
                            )}
                          </td>
                          <td className="px-2 py-1.5 text-right whitespace-nowrap">
                            {block.plannedCRates.length ? block.plannedCRates.map((r) => `${r}C`).join("/") : "—"}
                          </td>
                          <td className="px-2 py-1.5 text-right whitespace-nowrap">
                            {block.currentMa != null ? `${Number(block.currentMa.toPrecision(4))} mA` : "—"}
                            {block.specificCurrentMaG != null && (
                              <span className="ml-1 text-[var(--text-secondary)]">
                                ({Number(block.specificCurrentMaG.toFixed(1))} mA/g)
                              </span>
                            )}
                          </td>
                          <td className="px-2 py-1.5 text-right whitespace-nowrap">{formatDurationCompact(block.totalSeconds)}</td>
                          <td className="px-2 py-1.5 text-right whitespace-nowrap">
                            {block.endVMin != null && block.endVMax != null
                              ? block.endVMin === block.endVMax
                                ? block.endVMin.toFixed(3)
                                : `${block.endVMin.toFixed(2)}–${block.endVMax.toFixed(2)}`
                              : "—"}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <p className="text-[12px] text-[var(--text-secondary)]">暂无已执行工步摘要。</p>
              )
            )}

            {section === "events" && (
              <div className="space-y-2">
                {evSummary && evSummary.badges.length > 0 && (
                  <div className="flex flex-wrap gap-1.5">
                    {evSummary.badges.map((b) => (
                      <span
                        key={b.category}
                        className="rounded bg-[var(--selected)] px-2 py-0.5 text-[11px] text-[var(--text-primary)]"
                      >
                        {b.label}{b.count > 1 ? ` ×${b.count}` : ""}
                      </span>
                    ))}
                  </div>
                )}
                {procData.testEvents.length > 0 ? (
                  <div className="max-h-56 overflow-auto rounded-[var(--radius-input)] border border-[var(--divider)]">
                    <table className="w-full border-collapse text-left text-[11px] tabular-nums">
                      <thead className="sticky top-0 bg-[var(--bg-sidebar)] text-[var(--text-secondary)]">
                        <tr>
                          <th className="w-16 px-2 py-1">事件码</th>
                          <th className="w-24 px-2 py-1">记录位置</th>
                          <th className="px-2 py-1">事件描述</th>
                        </tr>
                      </thead>
                      <tbody>
                        {procData.testEvents.map((ev, idx) => (
                          <tr key={idx} className="border-t border-[var(--divider)]">
                            <td className="px-2 py-1 text-[var(--text-secondary)]">{ev.code}</td>
                            <td className="px-2 py-1 text-[var(--text-secondary)]">{ev.recordIndex.toLocaleString()}</td>
                            <td className="px-2 py-1">{ev.message}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <p className="text-[12px] text-[var(--text-secondary)]">无测试事件记录或当前 DLL 未提供事件接口。</p>
                )}
              </div>
            )}
          </div>
        )}
      </div>
    </CexDialog>
  );
}

export function CexMassDialog({ doc, onClose }: { doc: CexDocument; onClose: () => void }) {
  const [value, setValue] = useState(doc.massMg != null ? String(Number(doc.massMg.toFixed(6))) : "");
  const [busy, setBusy] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const [error, setError] = useState("");
  const parsed = Number(value.trim());
  const valid = value.trim() !== "" && Number.isFinite(parsed) && parsed > 0;

  async function save(massMg: number | null) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const updated = await cexCommand<CexDocument>("set_mass", { id: doc.id, massMg });
      useCexSession.getState().update(updated);
      useUiStore.getState().showToast(
        "success",
        updated.massMg != null
          ? `已保存活性物质质量 ${Number(updated.massMg.toFixed(4))} mg 到 ${updated.filename}`
          : `已清除 ${updated.filename} 中的活性物质质量`,
      );
      onClose();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <CexDialog title="修改活性物质质量" description={doc.path} onClose={onClose} busy={busy}>
      {confirmClear && doc.massMg != null ? (
        <div className="mt-4 space-y-3 text-[12px]">
          <div className="flex items-start gap-2 rounded-[var(--radius-input)] border border-[color-mix(in_srgb,var(--danger)_38%,var(--divider))] bg-[color-mix(in_srgb,var(--danger)_8%,transparent)] p-3">
            <AlertTriangle size={16} className="mt-0.5 shrink-0 text-[var(--danger)]" />
            <div className="min-w-0 space-y-1">
              <div className="font-semibold text-[var(--text-primary)]">
                确认清空当前文件的活性物质质量？
              </div>
              <div className="text-[11px] text-[var(--text-secondary)]">
                原质量：<span className="font-semibold tabular-nums text-[var(--text-primary)]">{Number(doc.massMg.toFixed(6))} mg</span>
              </div>
              <div className="break-all text-[11px] text-[var(--text-secondary)]">
                目标文件：<span className="text-[var(--text-primary)]">{doc.path}</span>
              </div>
              <div className="text-[11px] text-[var(--text-tertiary)]">
                清空后将直接写回原文件头，比容量曲线和总览摘要将不再有比容量数据。
              </div>
            </div>
          </div>
          {error && <p role="alert" className="break-all text-[var(--danger)]">{error}</p>}
          <div className="flex justify-end gap-2">
            <Button kind="ghost" disabled={busy} onClick={() => setConfirmClear(false)}>返回</Button>
            <Button kind="danger" disabled={busy} onClick={() => void save(null)}>
              {busy ? "正在清空…" : "确认清空"}
            </Button>
          </div>
        </div>
      ) : (
        <>
          <div className="mt-4 flex flex-col gap-1.5 text-[12px]">
            <label htmlFor="cex-mass-input" className="text-[var(--text-secondary)]">
              活性物质质量 (mg)
            </label>
            <div className="flex items-center gap-2">
              <input
                id="cex-mass-input"
                autoFocus
                type="number"
                min="0"
                step="any"
                placeholder="例如 1.8"
                className="cex-input min-w-0 flex-1 tabular-nums"
                value={value}
                disabled={busy}
                onChange={(event) => setValue(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && !event.nativeEvent.isComposing && valid) {
                    void save(parsed);
                  }
                }}
              />
              <span aria-hidden="true" className="shrink-0 text-[var(--text-secondary)]">mg</span>
            </div>
            <p className="text-[11px] text-[var(--text-secondary)]">
              保存后将直接写入当前 .cex 文件头并刷新比容量曲线与数据表。
            </p>
            {error && <p role="alert" className="mt-1 break-all text-[var(--danger)]">{error}</p>}
          </div>
          <div className="mt-5 flex flex-wrap justify-end gap-2">
            <Button kind="ghost" disabled={busy} onClick={onClose}>取消</Button>
            {doc.massMg != null && (
              <Button kind="secondary" disabled={busy} onClick={() => setConfirmClear(true)}>
                清空质量
              </Button>
            )}
            <Button kind="primary" disabled={busy || !valid} onClick={() => void save(parsed)}>
              {busy ? "正在保存…" : "保存到当前文件"}
            </Button>
          </div>
        </>
      )}
    </CexDialog>
  );
}
