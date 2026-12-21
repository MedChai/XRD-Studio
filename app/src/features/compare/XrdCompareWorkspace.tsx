/** XRD 叠加/堆叠对比专业配置工作区：
 *  支持多材料曲线选择排序、独立/统一背景扣除与平滑、堆叠间距与归一化、
 *  自定义曲线图例名与配色、峰位参考虚线及出版图导出。 */

import { useEffect, useMemo, useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  Copy,
  Eye,
  EyeOff,
  Plus,
  RefreshCw,
  Save,
  SlidersHorizontal,
  Trash2,
  X,
} from "lucide-react";
import { Button, Segmented } from "../../components/controls";
import { RangeSlider } from "../../components/Slider";
import { useAnalysisStore, useProjectStore } from "../../stores";
import type { PipelineParams } from "../../types/engine";
import { XrdCompareChart } from "./XrdCompareChart";
import {
  MAX_COMPARE_CURVES,
  comparePipeline,
  preprocessingTargets,
  useXrdCompareStore,
  type CompareNormalizeMode,
  type CompareProcessingMode,
} from "./xrdCompareStore";

interface FlatDataset {
  id: number;
  projectId: number;
  projectName: string;
  sampleName: string;
  batchName?: string;
  datasetName: string;
  searchKey: string;
}

export function XrdCompareWorkspace() {
  const projects = useProjectStore((s) => s.projects);
  const samples = useProjectStore((s) => s.samples);
  const currentProjectId = useProjectStore((s) => s.currentProjectId);
  const activeDatasetId = useAnalysisStore((s) => s.loadedDatasetId);

  const items = useXrdCompareStore((s) => s.items);
  const mode = useXrdCompareStore((s) => s.mode);
  const normalizeMode = useXrdCompareStore((s) => s.normalizeMode);
  const setNormalizeMode = useXrdCompareStore((s) => s.setNormalizeMode);
  const stackSpacing = useXrdCompareStore((s) => s.stackSpacing);
  const setStackSpacing = useXrdCompareStore((s) => s.setStackSpacing);
  const lineWidth = useXrdCompareStore((s) => s.lineWidth);
  const setLineWidth = useXrdCompareStore((s) => s.setLineWidth);
  const hideYTicks = useXrdCompareStore((s) => s.hideYTicks);
  const setHideYTicks = useXrdCompareStore((s) => s.setHideYTicks);
  const processingMode = useXrdCompareStore((s) => s.processingMode);
  const setProcessingMode = useXrdCompareStore((s) => s.setProcessingMode);
  const unifiedPipeline = useXrdCompareStore((s) => s.unifiedPipeline);
  const unifiedFields = useXrdCompareStore((s) => s.unifiedFields);
  const settings = { processingMode, unifiedPipeline, unifiedFields };
  const targetCount = preprocessingTargets(items, settings).length;
  const hiddenCount = items.filter((item) => !item.visible).length;
  const editingDatasetId = useXrdCompareStore((s) => s.editingDatasetId);
  const setEditingDatasetId = useXrdCompareStore((s) => s.setEditingDatasetId);
  const patchUnifiedPipeline = useXrdCompareStore((s) => s.patchUnifiedPipeline);
  const patchItemPipeline = useXrdCompareStore((s) => s.patchItemPipeline);
  const copyItemPipelineToAll = useXrdCompareStore((s) => s.copyItemPipelineToAll);
  const commitAllPipelines = useXrdCompareStore((s) => s.commitAllPipelines);
  const committing = useXrdCompareStore((s) => s.committing);
  const refreshAll = useXrdCompareStore((s) => s.refreshAll);
  const peakSource = useXrdCompareStore((s) => s.peakSource);
  const setPeakSource = useXrdCompareStore((s) => s.setPeakSource);
  const peaksHklOnly = useXrdCompareStore((s) => s.peaksHklOnly);
  const setPeaksHklOnly = useXrdCompareStore((s) => s.setPeaksHklOnly);
  const showGuideLines = useXrdCompareStore((s) => s.showGuideLines);
  const setShowGuideLines = useXrdCompareStore((s) => s.setShowGuideLines);

  const seedFromWorkspace = useXrdCompareStore((s) => s.seedFromWorkspace);
  const addDataset = useXrdCompareStore((s) => s.addDataset);
  const removeDataset = useXrdCompareStore((s) => s.removeDataset);
  const clearAll = useXrdCompareStore((s) => s.clearAll);
  const moveItem = useXrdCompareStore((s) => s.moveItem);
  const reverseOrder = useXrdCompareStore((s) => s.reverseOrder);
  const updateItem = useXrdCompareStore((s) => s.updateItem);

  const [projectFilter, setProjectFilter] = useState<number | "all">(currentProjectId ?? "all");
  const [searchText, setSearchText] = useState("");
  const [pickerOpen, setPickerOpen] = useState(true);

  useEffect(() => {
    void seedFromWorkspace();
  }, [seedFromWorkspace]);

  const allDatasets = useMemo<FlatDataset[]>(() => {
    const projectMap = new Map(projects.map((p) => [p.id, p.name]));
    const list: FlatDataset[] = [];
    for (const s of samples) {
      const projectName = projectMap.get(s.project_id) ?? "";
      for (const d of s.datasets) {
        list.push({
          id: d.id,
          projectId: s.project_id,
          projectName,
          sampleName: s.name,
          datasetName: d.name,
          searchKey: `${projectName} ${s.name} ${d.name}`.toLowerCase(),
        });
      }
      for (const b of s.batches) {
        for (const d of b.datasets) {
          list.push({
            id: d.id,
            projectId: s.project_id,
            projectName,
            sampleName: s.name,
            batchName: b.name,
            datasetName: d.name,
            searchKey: `${projectName} ${s.name} ${b.name} ${d.name}`.toLowerCase(),
          });
        }
      }
    }
    return list;
  }, [projects, samples]);

  const filteredDatasets = useMemo(() => {
    const q = searchText.trim().toLowerCase();
    return allDatasets.filter((d) => {
      if (projectFilter !== "all" && d.projectId !== projectFilter) return false;
      if (q && !d.searchKey.includes(q)) return false;
      return true;
    });
  }, [allDatasets, projectFilter, searchText]);

  const selectedIds = useMemo(() => new Set(items.map((it) => it.datasetId)), [items]);

  const editingItem = useMemo(
    () => items.find((it) => it.datasetId === editingDatasetId) ?? items[0] ?? null,
    [items, editingDatasetId],
  );

  const activePipeline: PipelineParams =
    processingMode === "unified"
      ? unifiedPipeline
      : (editingItem?.pipeline ?? unifiedPipeline);

  function updatePipeline(patch: Partial<PipelineParams>) {
    if (processingMode === "unified") {
      patchUnifiedPipeline(patch);
    } else if (editingItem) {
      patchItemPipeline(editingItem.datasetId, patch);
    }
  }

  async function addAllFiltered() {
    const remaining = filteredDatasets.filter((d) => !selectedIds.has(d.id));
    const slots = Math.max(0, MAX_COMPARE_CURVES - items.length);
    for (const ds of remaining.slice(0, slots)) {
      await addDataset(ds.id);
    }
  }

  const anyLoading = items.some((it) => it.loading);
  const bg = activePipeline.background;
  const sm = activePipeline.smoothing;
  const logSmooth = Math.log10(Math.max(100, bg.smoothness));

  return (
    <div className="grid min-h-0 flex-1 grid-rows-[auto_minmax(0,1fr)] min-[1020px]:grid-cols-[336px_minmax(0,1fr)] min-[1020px]:grid-rows-1">
      {/* Left professional configuration panel */}
      <aside
        aria-label="XRD 叠加对比配置"
        className="max-h-72 space-y-3 overflow-y-auto border-b border-[var(--divider)] bg-[var(--bg-panel)] p-3 text-[12px] min-[1020px]:max-h-none min-[1020px]:border-b-0 min-[1020px]:border-r"
      >
        {/* Header */}
        <div className="flex items-center justify-between gap-2">
          <div>
            <h2 className="text-[14px] font-semibold text-[var(--text-primary)]">XRD 叠加对比</h2>
            <p className="text-[11px] text-[var(--text-secondary)]">
              独立 / 统一前处理 · 防峰重叠堆叠
            </p>
          </div>
          <div className="flex items-center gap-1">
            <Button kind="ghost" onClick={() => void refreshAll()} disabled={items.length === 0 || anyLoading} title="重新计算全部曲线">
              <RefreshCw size={12} className={anyLoading ? "animate-spin" : ""} />
            </Button>
          </div>
        </div>

        {/* Section 1: Selected curves & ordering */}
        <section className="space-y-2 border-t border-[var(--divider)] pt-2.5">
          <div className="flex items-center justify-between gap-1">
            <span className="text-[11px] font-semibold text-[var(--text-secondary)]">
              已选曲线（{items.length}/{MAX_COMPARE_CURVES} · {mode === "stacked" ? "上 → 下" : "图层顺序"}）
            </span>
            <div className="flex items-center gap-1">
              {items.length > 1 && (
                <button
                  type="button"
                  onClick={reverseOrder}
                  title="反转堆叠顺序"
                  className="inline-flex items-center gap-0.5 rounded border border-[var(--divider)] px-1.5 py-0.5 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--hover)]"
                >
                  <ArrowUpDown size={10} /> 反转
                </button>
              )}
              {items.length > 0 && (
                <button
                  type="button"
                  onClick={clearAll}
                  title="清空全部曲线"
                  className="inline-flex items-center gap-0.5 rounded border border-[var(--divider)] px-1.5 py-0.5 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--hover)] hover:text-[var(--danger)]"
                >
                  <Trash2 size={10} /> 清空
                </button>
              )}
            </div>
          </div>

          {items.length === 0 ? (
            <div className="rounded-[var(--radius-input)] border border-dashed border-[var(--divider)] px-2.5 py-3 text-center text-[11px] text-[var(--text-tertiary)]">
              尚未添加曲线，请从下方数据集列表勾选
              {activeDatasetId != null && (
                <div className="mt-2">
                  <Button kind="secondary" onClick={() => void addDataset(activeDatasetId)}>
                    <Plus size={12} /> 加入当前单谱
                  </Button>
                </div>
              )}
            </div>
          ) : (
            <div className="space-y-1.5">
              {items.map((item, idx) => {
                const isEditing = processingMode === "individual" && editingItem?.datasetId === item.datasetId;
                return (
                  <div
                    key={item.datasetId}
                    className={`rounded-[var(--radius-input)] border p-1.5 transition-colors ${
                      isEditing
                        ? "border-[var(--accent)] bg-[var(--selected)]/40"
                        : "border-[var(--divider)] bg-[var(--bg-sidebar)]/40"
                    }`}
                  >
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        title={item.visible ? "隐藏该曲线" : "显示该曲线"}
                        onClick={() => updateItem(item.datasetId, { visible: !item.visible })}
                        className="shrink-0 rounded p-0.5 text-[var(--text-secondary)] hover:bg-[var(--hover)]"
                      >
                        {item.visible ? <Eye size={13} /> : <EyeOff size={13} className="opacity-45" />}
                      </button>
                      <input
                        type="color"
                        aria-label={`${item.label} 颜色`}
                        title="自定义曲线颜色"
                        value={item.color}
                        onChange={(e) => updateItem(item.datasetId, { color: e.target.value })}
                        className="h-5 w-5 shrink-0 cursor-pointer rounded border border-[var(--divider)] bg-transparent p-0"
                      />
                      <input
                        type="text"
                        aria-label="自定义图例名称"
                        title={`原始：${item.sampleName ? `${item.sampleName} / ` : ""}${item.datasetName}（可修改为图例名）`}
                        value={item.label}
                        placeholder={item.datasetName}
                        onChange={(e) => updateItem(item.datasetId, { label: e.target.value })}
                        className="cex-input h-6 min-w-0 flex-1 px-1.5 text-[11px]"
                      />
                      <button
                        type="button"
                        disabled={idx === 0}
                        title="上移"
                        onClick={() => moveItem(item.datasetId, -1)}
                        className="shrink-0 rounded p-0.5 text-[var(--text-secondary)] hover:bg-[var(--hover)] disabled:opacity-30"
                      >
                        <ArrowUp size={12} />
                      </button>
                      <button
                        type="button"
                        disabled={idx === items.length - 1}
                        title="下移"
                        onClick={() => moveItem(item.datasetId, 1)}
                        className="shrink-0 rounded p-0.5 text-[var(--text-secondary)] hover:bg-[var(--hover)] disabled:opacity-30"
                      >
                        <ArrowDown size={12} />
                      </button>
                      <button
                        type="button"
                        title="移除"
                        onClick={() => removeDataset(item.datasetId)}
                        className="shrink-0 rounded p-0.5 text-[var(--text-secondary)] hover:bg-[var(--hover)] hover:text-[var(--danger)]"
                      >
                        <X size={12} />
                      </button>
                    </div>
                    <div className="mt-1 flex items-center gap-2 pl-5 text-[10px] text-[var(--text-secondary)]">
                      <label className="inline-flex items-center gap-1" title="相对纵轴高度倍率（默认 1.0）">
                        <span>倍率</span>
                        <input
                          type="number"
                          min={0.1}
                          max={10}
                          step={0.1}
                          value={item.scale}
                          onChange={(e) => {
                            const v = Number(e.target.value);
                            if (Number.isFinite(v) && v > 0) updateItem(item.datasetId, { scale: v });
                          }}
                          className="cex-input h-5 w-12 px-1 text-right text-[10px] tabular-nums"
                        />
                      </label>
                      {item.loading && <span className="text-[var(--accent)]">计算中…</span>}
                      {item.error && <span className="truncate text-[var(--danger)]" title={item.error}>失败</span>}
                      {!item.loading && !item.error && (
                        <span className="truncate text-[var(--text-tertiary)]">
                          {comparePipeline(item, settings).background.enabled ? "已扣背景" : "未扣背景"}
                          {comparePipeline(item, settings).smoothing.enabled ? " · 平滑" : ""}
                        </span>
                      )}
                      {processingMode === "individual" && (
                        <button
                          type="button"
                          onClick={() => setEditingDatasetId(item.datasetId)}
                          className={`ml-auto shrink-0 rounded px-1.5 py-0.5 text-[10px] ${
                            isEditing
                              ? "bg-[var(--accent)] text-white"
                              : "border border-[var(--divider)] hover:bg-[var(--hover)]"
                          }`}
                        >
                          {isEditing ? "调参中" : "调参"}
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>

        {/* Section 2: Dataset Picker */}
        <section className="space-y-1.5 border-t border-[var(--divider)] pt-2.5">
          <div className="flex items-center justify-between">
            <button
              type="button"
              onClick={() => setPickerOpen((v) => !v)}
              className="text-[11px] font-semibold text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            >
              {pickerOpen ? "▾" : "▸"} 选择库内 XRD 数据集 ({filteredDatasets.length})
            </button>
            {pickerOpen && filteredDatasets.length > 0 && items.length < MAX_COMPARE_CURVES && (
              <button
                type="button"
                onClick={() => void addAllFiltered()}
                className="text-[10px] text-[var(--accent)] hover:underline"
              >
                添加当前列表
              </button>
            )}
          </div>
          {pickerOpen && (
            <div className="space-y-1.5">
              <div className="flex gap-1.5">
                <select
                  aria-label="按项目筛选"
                  className="cex-input h-7 max-w-[120px] text-[11px]"
                  value={projectFilter === "all" ? "all" : String(projectFilter)}
                  onChange={(e) => setProjectFilter(e.target.value === "all" ? "all" : Number(e.target.value))}
                >
                  <option value="all">全部项目</option>
                  {projects.map((p) => (
                    <option key={p.id} value={p.id}>{p.name}</option>
                  ))}
                </select>
                <input
                  type="text"
                  placeholder="搜索样品 / 数据集…"
                  className="cex-input h-7 min-w-0 flex-1 text-[11px]"
                  value={searchText}
                  onChange={(e) => setSearchText(e.target.value)}
                />
              </div>
              <div className="max-h-36 space-y-0.5 overflow-y-auto rounded-[var(--radius-input)] border border-[var(--divider)] p-1">
                {filteredDatasets.length === 0 ? (
                  <div className="py-3 text-center text-[11px] text-[var(--text-tertiary)]">
                    没有匹配的 XRD 数据集
                  </div>
                ) : (
                  filteredDatasets.map((ds) => {
                    const checked = selectedIds.has(ds.id);
                    return (
                      <label
                        key={ds.id}
                        className="flex cursor-pointer items-center gap-1.5 rounded px-1.5 py-1 text-[11px] hover:bg-[var(--hover)]"
                        title={`${ds.projectName} / ${ds.sampleName}${ds.batchName ? ` / ${ds.batchName}` : ""} / ${ds.datasetName}`}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          disabled={!checked && items.length >= MAX_COMPARE_CURVES}
                          onChange={(e) => {
                            if (e.target.checked) void addDataset(ds.id);
                            else removeDataset(ds.id);
                          }}
                        />
                        <span className="min-w-0 flex-1 truncate text-[var(--text-primary)]">
                          {ds.sampleName}
                          {ds.datasetName !== ds.sampleName && (
                            <span className="text-[var(--text-secondary)]"> · {ds.datasetName}</span>
                          )}
                        </span>
                      </label>
                    );
                  })
                )}
              </div>
            </div>
          )}
        </section>

        {/* Section 3: Layout & Stacking */}
        <section className="space-y-2 border-t border-[var(--divider)] pt-2.5">
          <div className="text-[11px] font-semibold text-[var(--text-secondary)]">堆叠与显示排版</div>
          <label className="flex items-center justify-between gap-2 text-[11px] text-[var(--text-secondary)]">
            <span>强度归一化</span>
            <select
              aria-label="强度归一化方式"
              className="cex-input h-7 w-40 text-[11px]"
              value={normalizeMode}
              onChange={(e) => setNormalizeMode(e.target.value as CompareNormalizeMode)}
            >
              <option value="zero100">基线归零归一 (0–100)</option>
              <option value="max100">按最大值归一 (y/max)</option>
              <option value="raw">共享全局比例（保留相对强度）</option>
            </select>
          </label>

          {mode === "stacked" && (
            <div className="space-y-1">
              <div className="flex items-center justify-between text-[11px]">
                <span className="text-[var(--text-secondary)]">堆叠间距</span>
                <span className="tabular-nums font-medium text-[var(--text-primary)]">{stackSpacing}%</span>
              </div>
              <RangeSlider
                value={[stackSpacing]}
                min={60}
                max={220}
                step={5}
                onValueChange={([v]) => setStackSpacing(v)}
              />
              <div className="flex gap-1 text-[10px]">
                {[
                  { label: "紧凑 105%", value: 105 },
                  { label: "标准 115%", value: 115 },
                  { label: "宽松 135%", value: 135 },
                ].map((preset) => (
                  <button
                    key={preset.value}
                    type="button"
                    onClick={() => setStackSpacing(preset.value)}
                    className={`flex-1 rounded border px-1 py-0.5 ${
                      stackSpacing === preset.value
                        ? "border-[var(--accent)] bg-[var(--selected)] text-[var(--accent)]"
                        : "border-[var(--divider)] text-[var(--text-secondary)] hover:bg-[var(--hover)]"
                    }`}
                  >
                    {preset.label}
                  </button>
                ))}
              </div>
            </div>
          )}

          <div className="flex items-center justify-between gap-2 text-[11px] text-[var(--text-secondary)]">
            <span>曲线线宽</span>
            <Segmented
              value={String(lineWidth)}
              onChange={(v) => setLineWidth(Number(v))}
              options={[
                { value: "1", label: "细" },
                { value: "1.4", label: "中" },
                { value: "1.8", label: "粗" },
              ]}
            />
          </div>

          <label className="flex items-center gap-2 text-[11px] text-[var(--text-secondary)]">
            <input
              type="checkbox"
              checked={hideYTicks}
              onChange={(e) => setHideYTicks(e.target.checked)}
            />
            隐藏纵轴数值刻度（仅显示 Intensity a.u.）
          </label>
        </section>

        {/* Section 4: Background Subtraction & Smoothing */}
        <section className="space-y-2 border-t border-[var(--divider)] pt-2.5">
          <div className="flex items-center justify-between">
            <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-[var(--text-secondary)]">
              <SlidersHorizontal size={12} /> 前处理（背景扣除 / 平滑）
            </span>
          </div>

          <Segmented<CompareProcessingMode>
            value={processingMode}
            onChange={setProcessingMode}
            options={[
              { value: "unified", label: "统一应用到全部" },
              { value: "individual", label: "各自独立设置" },
            ]}
          />

          {processingMode === "unified" && (
            <div className="flex flex-wrap gap-2 text-[11px] text-[var(--text-secondary)]">
              <span>统一预览和保存</span>
              {(["background", "smoothing"] as const).map((field) => (
                <label key={field} className="inline-flex items-center gap-1">
                  <input
                    type="checkbox"
                    checked={unifiedFields[field]}
                    onChange={(e) => patchUnifiedPipeline({}, { [field]: e.target.checked })}
                  />
                  {field === "background" ? "背景" : "平滑"}
                </label>
              ))}
              <span>调整参数会自动勾选该项，未勾选项沿用各谱设置。</span>
            </div>
          )}

          {processingMode === "individual" && items.length > 0 && (
            <div className="flex items-center gap-1.5">
              <select
                aria-label="选择要调参的曲线"
                className="cex-input h-7 min-w-0 flex-1 text-[11px]"
                value={editingItem?.datasetId ?? ""}
                onChange={(e) => setEditingDatasetId(Number(e.target.value))}
              >
                {items.map((it) => (
                  <option key={it.datasetId} value={it.datasetId}>
                    {it.label || it.datasetName}
                  </option>
                ))}
              </select>
              {editingItem && items.length > 1 && (
                <button
                  type="button"
                  title="将当前背景和平滑设置复制到可见且预览成功的曲线"
                  disabled={editingItem.loading || !!editingItem.error}
                  onClick={() => copyItemPipelineToAll(editingItem.datasetId)}
                  className="inline-flex h-7 shrink-0 items-center gap-1 rounded border border-[var(--divider)] px-2 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--hover)]"
                >
                  <Copy size={11} /> 套用可见谱
                </button>
              )}
            </div>
          )}

          {/* Background controls */}
          <div className="space-y-1.5 rounded-[var(--radius-input)] border border-[var(--divider)] p-2">
            <label className="flex items-center justify-between text-[11px] font-medium text-[var(--text-primary)]">
              <span>扣除背景</span>
              <input
                type="checkbox"
                checked={bg.enabled}
                onChange={(e) => updatePipeline({ background: { ...bg, enabled: e.target.checked } })}
              />
            </label>
            {bg.enabled && (
              <div className="space-y-1.5 pt-1">
                <div className="flex items-center justify-between text-[11px] text-[var(--text-secondary)]">
                  <span>方法</span>
                  <Segmented
                    value={bg.method}
                    onChange={(method) => updatePipeline({ background: { ...bg, method } })}
                    options={[
                      { value: "asls", label: "AsLS" },
                      { value: "polynomial", label: "多项式" },
                    ]}
                  />
                </div>
                {bg.method === "asls" ? (
                  <>
                    <div className="space-y-0.5">
                      <div className="flex justify-between text-[10px] text-[var(--text-secondary)]">
                        <span>平滑度 log₁₀(λ)</span>
                        <span className="tabular-nums">{logSmooth.toFixed(1)}</span>
                      </div>
                      <RangeSlider
                        value={[logSmooth]}
                        min={2}
                        max={9}
                        step={0.5}
                        onValueChange={([v]) => updatePipeline({ background: { ...bg, smoothness: 10 ** v } })}
                      />
                    </div>
                    <div className="space-y-0.5">
                      <div className="flex justify-between text-[10px] text-[var(--text-secondary)]">
                        <span>非对称度 p</span>
                        <span className="tabular-nums">{bg.asymmetry.toFixed(3)}</span>
                      </div>
                      <RangeSlider
                        value={[bg.asymmetry]}
                        min={0.001}
                        max={0.1}
                        step={0.001}
                        onValueChange={([v]) => updatePipeline({ background: { ...bg, asymmetry: v } })}
                      />
                    </div>
                  </>
                ) : (
                  <div className="space-y-0.5">
                    <div className="flex justify-between text-[10px] text-[var(--text-secondary)]">
                      <span>多项式阶数</span>
                      <span className="tabular-nums">{bg.order}</span>
                    </div>
                    <RangeSlider
                      value={[bg.order]}
                      min={1}
                      max={8}
                      step={1}
                      onValueChange={([v]) => updatePipeline({ background: { ...bg, order: v } })}
                    />
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Smoothing controls */}
          <div className="space-y-1.5 rounded-[var(--radius-input)] border border-[var(--divider)] p-2">
            <label className="flex items-center justify-between text-[11px] font-medium text-[var(--text-primary)]">
              <span>平滑滤波 (Savitzky–Golay)</span>
              <input
                type="checkbox"
                checked={sm.enabled}
                onChange={(e) => updatePipeline({ smoothing: { ...sm, enabled: e.target.checked } })}
              />
            </label>
            {sm.enabled && (
              <div className="space-y-1.5 pt-1">
                <div className="space-y-0.5">
                  <div className="flex justify-between text-[10px] text-[var(--text-secondary)]">
                    <span>窗口点数</span>
                    <span className="tabular-nums">{sm.window_length}</span>
                  </div>
                  <RangeSlider
                    value={[sm.window_length]}
                    min={5}
                    max={51}
                    step={2}
                    onValueChange={([v]) => {
                      const win = v % 2 === 1 ? v : v + 1;
                      updatePipeline({
                        smoothing: { ...sm, window_length: win, polyorder: Math.min(sm.polyorder, win - 2) },
                      });
                    }}
                  />
                </div>
                <div className="space-y-0.5">
                  <div className="flex justify-between text-[10px] text-[var(--text-secondary)]">
                    <span>多项式阶数</span>
                    <span className="tabular-nums">{sm.polyorder}</span>
                  </div>
                  <RangeSlider
                    value={[sm.polyorder]}
                    min={2}
                    max={Math.min(5, sm.window_length - 2)}
                    step={1}
                    onValueChange={([v]) => updatePipeline({ smoothing: { ...sm, polyorder: v } })}
                  />
                </div>
              </div>
            )}
          </div>

          <p className="text-[11px] text-[var(--text-secondary)]">
            仅保存预览成功且有更改的可见谱图，跳过隐藏的 {hiddenCount} 条和报错项。各谱保留自己的裁剪范围和寻峰参数。
          </p>
          {targetCount > 0 && (
            <p className="text-[11px] text-[var(--warning)]">
              保存将清除这 {targetCount} 条谱图已有的峰、手动积分边界和结构结果，需重新分析。
            </p>
          )}
          <Button
            kind="secondary"
            className="w-full justify-center"
            disabled={!targetCount || committing || items.some((it) => it.visible && it.loading)}
            onClick={() => void commitAllPipelines()}
          >
            <Save size={12} />
            {committing ? "正在保存…" : `保存 ${targetCount} 条谱图的前处理`}
          </Button>
        </section>

        {/* Section 5: Peak labels & shift guide lines */}
        <section className="space-y-2 border-t border-[var(--divider)] pt-2.5">
          <div className="text-[11px] font-semibold text-[var(--text-secondary)]">峰标与峰位参考线</div>
          <label className="flex items-center justify-between gap-2 text-[11px] text-[var(--text-secondary)]">
            <span>峰标来源</span>
            <select
              aria-label="峰标来源曲线"
              className="cex-input h-7 w-40 text-[11px]"
              value={String(peakSource)}
              onChange={(e) => {
                const v = e.target.value;
                setPeakSource(v === "none" || v === "top" ? v : Number(v));
              }}
            >
              <option value="none">不显示峰标</option>
              <option value="top">顶层可见曲线</option>
              {items.map((it) => (
                <option key={it.datasetId} value={it.datasetId}>
                  {it.label || it.datasetName}
                </option>
              ))}
            </select>
          </label>
          {peakSource !== "none" && (
            <>
              <label className="flex items-center gap-2 text-[11px] text-[var(--text-secondary)]">
                <input
                  type="checkbox"
                  checked={peaksHklOnly}
                  onChange={(e) => setPeaksHklOnly(e.target.checked)}
                />
                仅显示已归属晶面 (hkl)
              </label>
              <label className="flex items-center gap-2 text-[11px] text-[var(--text-secondary)]">
                <input
                  type="checkbox"
                  checked={showGuideLines}
                  onChange={(e) => setShowGuideLines(e.target.checked)}
                />
                显示垂直峰位参考虚线（对比峰移）
              </label>
            </>
          )}
        </section>
      </aside>

      {/* Right chart area */}
      <XrdCompareChart />
    </div>
  );
}
