/** XRD 叠加/堆叠对比工作区的专用状态与引擎预览调度。 */

import { create } from "zustand";
import { DISPLAY_MAX_POINTS, engineCommand } from "../../services/engine";
import type { XView } from "../../services/coords";
import type {
  AnalysisStateResult,
  CurvePayload,
  PeakResult,
  PipelineParams,
  PreviewResult,
} from "../../types/engine";
import {
  DEFAULT_PIPELINE,
  useAnalysisStore,
  usePlotStore,
  useProjectStore,
  useUiStore,
} from "../../stores";

export type CompareNormalizeMode = "zero100" | "max100" | "raw";
export type CompareProcessingMode = "unified" | "individual";

export const XRD_COMPARE_PALETTE = [
  "#111111",
  "#0072B2",
  "#D55E00",
  "#009E73",
  "#CC79A7",
  "#E69F00",
  "#56B4E9",
  "#7C3AED",
  "#0F766E",
  "#B91C1C",
  "#4D7C0F",
  "#9A3412",
];

export const MAX_COMPARE_CURVES = 12;

export type OpenSelectedDatasetsStatus = "ok" | "empty" | "needs_confirm" | "overflow";

export interface OpenSelectedDatasetsResult {
  status: OpenSelectedDatasetsStatus;
  mode?: "replace" | "append";
  requestedIds: number[];
  addedIds: number[];
  skippedIds: number[];
  existingCount: number;
  remainingCapacity: number;
  message: string;
}

/** 按传入顺序去重并过滤非法 ID。 */
export function normalizeSelectedDatasetIds(datasetIds: readonly number[]): number[] {
  const unique: number[] = [];
  const seen = new Set<number>();
  for (const id of datasetIds) {
    if (!Number.isFinite(id) || seen.has(id)) continue;
    seen.add(id);
    unique.push(id);
  }
  return unique;
}

function buildCompareItem(
  datasetId: number,
  existing: XrdCompareItem[],
  overrides?: { label?: string; color?: string },
): XrdCompareItem {
  const meta = lookupDatasetMeta(datasetId);
  const label = overrides?.label?.trim() || defaultLabelFor(meta.sampleName, meta.datasetName);
  const color = overrides?.color || nextPaletteColor(existing);
  return {
    datasetId,
    sampleName: meta.sampleName,
    datasetName: meta.datasetName,
    label,
    color,
    visible: true,
    scale: 1,
    pipeline: clonePipeline(DEFAULT_PIPELINE),
    savedPipeline: null,
    curve: null,
    peaks: [],
    loading: true,
    error: null,
  };
}

export interface XrdCompareItem {
  datasetId: number;
  sampleName: string;
  datasetName: string;
  label: string;
  color: string;
  visible: boolean;
  scale: number;
  pipeline: PipelineParams;
  savedPipeline: PipelineParams | null;
  curve: CurvePayload | null;
  peaks: PeakResult[];
  loading: boolean;
  error: string | null;
}

function clonePipeline(p: PipelineParams): PipelineParams {
  return structuredClone(p);
}

function mergePipeline(raw?: Partial<PipelineParams>): PipelineParams {
  return {
    crop: { ...DEFAULT_PIPELINE.crop, ...(raw?.crop ?? {}) },
    background: { ...DEFAULT_PIPELINE.background, ...(raw?.background ?? {}) },
    smoothing: { ...DEFAULT_PIPELINE.smoothing, ...(raw?.smoothing ?? {}) },
    normalization: { ...DEFAULT_PIPELINE.normalization, ...(raw?.normalization ?? {}) },
    peaks: { ...DEFAULT_PIPELINE.peaks, ...(raw?.peaks ?? {}) },
  };
}

function defaultLabelFor(sampleName: string, datasetName: string): string {
  const s = sampleName.trim();
  const d = datasetName.trim();
  if (!s) return d || "Pattern";
  if (!d || d === s) return s;
  // 若文件名已含样品名则只显示文件名，否则用样品名更简洁（论文常见样品名作图例）
  if (d.toLowerCase().includes(s.toLowerCase())) return d;
  return s;
}

function lookupDatasetMeta(datasetId: number): { sampleName: string; datasetName: string } {
  const samples = useProjectStore.getState().samples;
  for (const s of samples) {
    for (const d of s.datasets) {
      if (d.id === datasetId) return { sampleName: s.name, datasetName: d.name };
    }
    for (const b of s.batches) {
      for (const d of b.datasets) {
        if (d.id === datasetId) return { sampleName: s.name, datasetName: d.name };
      }
    }
  }
  return { sampleName: "", datasetName: `Dataset #${datasetId}` };
}

function nextPaletteColor(existing: XrdCompareItem[]): string {
  const used = new Set(existing.map((item) => item.color.toLowerCase()));
  const fresh = XRD_COMPARE_PALETTE.find((c) => !used.has(c.toLowerCase()));
  return fresh ?? XRD_COMPARE_PALETTE[existing.length % XRD_COMPARE_PALETTE.length];
}

type Fields = { background: boolean; smoothing: boolean };
type Preprocessing = Pick<PipelineParams, keyof Fields>;
type Patch = { [K in keyof Fields]?: Partial<Preprocessing[K]> };
const noFields: Fields = { background: false, smoothing: false };

/** 预览、套用、保存共用面板字段白名单。隐藏的迭代次数及另一种背景方法的参数仍归各谱。 */
function panelPatch({ background: bg, smoothing: sm }: Preprocessing, fields: Fields): Patch {
  const patch: Patch = {};
  if (fields.background) {
    patch.background = !bg.enabled ? { enabled: false } : bg.method === "asls"
      ? { enabled: true, method: bg.method, smoothness: bg.smoothness, asymmetry: bg.asymmetry }
      : { enabled: true, method: bg.method, order: bg.order };
  }
  if (fields.smoothing) {
    patch.smoothing = sm.enabled
      ? { enabled: true, window_length: sm.window_length, polyorder: sm.polyorder }
      : { enabled: false };
  }
  return patch;
}

function applyPatch(base: PipelineParams, patch: Patch): PipelineParams {
  return {
    ...base,
    background: { ...base.background, ...patch.background },
    smoothing: { ...base.smoothing, ...patch.smoothing },
  };
}

type Settings = Pick<XrdCompareState, "processingMode" | "unifiedPipeline" | "unifiedFields">;

function itemPatch(item: XrdCompareItem, settings: Settings): Patch {
  const base = item.savedPipeline;
  if (!base) return {};
  const patch = settings.processingMode === "unified"
    ? panelPatch(settings.unifiedPipeline, settings.unifiedFields)
    : panelPatch(item.pipeline, { background: true, smoothing: true });
  for (const group of ["background", "smoothing"] as const) {
    const fields = patch[group];
    if (fields && Object.entries(fields).every(([k, v]) => Reflect.get(base[group], k) === v)) {
      delete patch[group];
    }
  }
  return patch;
}

export function comparePipeline(item: XrdCompareItem, settings: Settings) {
  return applyPatch(item.savedPipeline ?? item.pipeline, itemPatch(item, settings));
}

export function preprocessingTargets(items: XrdCompareItem[], settings: Settings) {
  return items.filter((it) => it.visible && it.curve && it.savedPipeline && !it.loading && !it.error)
    .map((it) => ({ dataset_id: it.datasetId, patch: itemPatch(it, settings) }))
    .filter(({ patch }) => Object.keys(patch).length > 0);
}

interface XrdCompareState {
  items: XrdCompareItem[];
  mode: "stacked" | "overlay";
  normalizeMode: CompareNormalizeMode;
  stackSpacing: number;
  lineWidth: number;
  hideYTicks: boolean;
  xView: XView;
  axisDrafts: Record<XView, { min: string; max: string }>;
  processingMode: CompareProcessingMode;
  unifiedPipeline: PipelineParams;
  /** 各自独立模式下当前正在调参的数据集 id */
  editingDatasetId: number | null;
  /** 峰标来源：null=不显示，"top"=顶层可见曲线，或指定 datasetId */
  peakSource: "none" | "top" | number;
  peaksHklOnly: boolean;
  showGuideLines: boolean;
  committing: boolean;

  seedFromWorkspace: () => Promise<void>;
  openWithSelectedDatasets: (
    datasetIds: number[],
    mode?: "replace" | "append",
  ) => Promise<OpenSelectedDatasetsResult>;
  addDataset: (datasetId: number, overrides?: { label?: string; color?: string }) => Promise<void>;
  removeDataset: (datasetId: number) => void;
  clearAll: () => void;
  moveItem: (datasetId: number, delta: -1 | 1) => void;
  reverseOrder: () => void;
  updateItem: (
    datasetId: number,
    patch: Partial<Pick<XrdCompareItem, "label" | "color" | "visible" | "scale">>,
  ) => void;
  setMode: (mode: "stacked" | "overlay") => void;
  setNormalizeMode: (mode: CompareNormalizeMode) => void;
  setStackSpacing: (spacing: number) => void;
  setLineWidth: (width: number) => void;
  setHideYTicks: (hide: boolean) => void;
  setXView: (view: XView) => void;
  setAxisDraft: (view: XView, field: "min" | "max", value: string) => void;
  resetAxisDraft: (view: XView) => void;
  setProcessingMode: (mode: CompareProcessingMode) => void;
  setEditingDatasetId: (id: number | null) => void;
  unifiedFields: Fields;
  patchUnifiedPipeline: (patch: Partial<Preprocessing>, fields?: Partial<Fields>) => void;
  patchItemPipeline: (datasetId: number, patch: Partial<Preprocessing>) => void;
  copyItemPipelineToAll: (datasetId: number) => void;
  commitAllPipelines: () => Promise<void>;
  refreshAll: () => Promise<void>;
  setPeakSource: (source: "none" | "top" | number) => void;
  setPeaksHklOnly: (v: boolean) => void;
  setShowGuideLines: (v: boolean) => void;
}

// Per-dataset request sequence counters so rapid slider drags never race or overwrite newer frames.
const itemSeqMap = new Map<number, number>();
const itemDebounceTimers = new Map<number, number>();

function cancelPreview(datasetId: number) {
  const timer = itemDebounceTimers.get(datasetId);
  if (timer != null) window.clearTimeout(timer);
  itemDebounceTimers.delete(datasetId);
  itemSeqMap.set(datasetId, (itemSeqMap.get(datasetId) ?? 0) + 1);
}

function queuePreview(item: XrdCompareItem) {
  if (!item.savedPipeline) return;
  const id = item.datasetId;
  cancelPreview(id);
  // 等待滑块节流时也不能把旧预览当成新参数的成功结果。
  useXrdCompareStore.setState((s) => ({
    items: s.items.map((it) => it.datasetId === id ? { ...it, loading: true } : it),
  }));
  itemDebounceTimers.set(id, window.setTimeout(() => previewSingleItem(id), 80));
}

async function previewSingleItem(datasetId: number): Promise<void> {
  const state = useXrdCompareStore.getState();
  const item = state.items.find((it) => it.datasetId === datasetId);
  if (!item?.savedPipeline) return;
  const pipeline = comparePipeline(item, state);
  cancelPreview(datasetId);
  const seq = itemSeqMap.get(datasetId);

  useXrdCompareStore.setState((s) => ({
    items: s.items.map((it) => (it.datasetId === datasetId ? { ...it, loading: true, error: null } : it)),
  }));

  const res = await engineCommand<PreviewResult>("analysis.preview", {
    dataset_id: datasetId,
    pipeline,
    max_points: DISPLAY_MAX_POINTS,
    annotate: false,
    restoreAnnotation: true,
    compute_peak_metrics: false,
  }).catch((error) => ({ ok: false as const, error: String(error) }));

  if (itemSeqMap.get(datasetId) !== seq) return;
  if (!res.ok) {
    useXrdCompareStore.setState((s) => ({
      items: s.items.map((it) =>
        it.datasetId === datasetId ? { ...it, loading: false, error: res.error } : it,
      ),
    }));
    return;
  }

  useXrdCompareStore.setState((s) => ({
    items: s.items.map((it) =>
      it.datasetId === datasetId
        ? { ...it, curve: res.data.curve, peaks: res.data.peaks, loading: false, error: null }
        : it,
    ),
  }));
}

async function loadInitialItem(datasetId: number): Promise<void> {
  const seq = (itemSeqMap.get(datasetId) ?? 0) + 1;
  itemSeqMap.set(datasetId, seq);

  const stateRes = await engineCommand<AnalysisStateResult>("analysis.state", {
    dataset_id: datasetId,
    max_points: DISPLAY_MAX_POINTS,
  }).catch((error) => ({ ok: false as const, error: String(error) }));
  if (itemSeqMap.get(datasetId) !== seq) return;

  if (!stateRes.ok) {
    useXrdCompareStore.setState((s) => ({
      items: s.items.map((it) =>
        it.datasetId === datasetId ? { ...it, loading: false, error: stateRes.error } : it,
      ),
    }));
    return;
  }

  const savedPipeline = mergePipeline(stateRes.data.pipeline);
  const { processingMode } = useXrdCompareStore.getState();

  useXrdCompareStore.setState((s) => ({
    items: s.items.map((it) =>
      it.datasetId === datasetId
        ? {
            ...it,
            pipeline: savedPipeline,
            savedPipeline,
            curve: stateRes.data.curve,
            peaks: stateRes.data.peaks,
            loading: processingMode === "unified",
            error: null,
          }
        : it,
    ),
  }));

  if (processingMode === "unified") {
    await previewSingleItem(datasetId);
  }
}

export const useXrdCompareStore = create<XrdCompareState>((set, get) => ({
  items: [],
  mode: "stacked",
  normalizeMode: "zero100",
  stackSpacing: 115,
  lineWidth: 1.4,
  hideYTicks: true,
  xView: "two_theta",
  axisDrafts: {
    two_theta: { min: "", max: "" },
    d: { min: "", max: "" },
    q: { min: "", max: "" },
  },
  processingMode: "unified",
  unifiedPipeline: clonePipeline(DEFAULT_PIPELINE),
  unifiedFields: noFields,
  editingDatasetId: null,
  peakSource: "top",
  peaksHklOnly: false,
  showGuideLines: false,
  committing: false,

  seedFromWorkspace: async () => {
    const state = get();
    if (state.items.length > 0) return;

    const analysis = useAnalysisStore.getState();
    const plot = usePlotStore.getState();
    const initialPipeline = applyPatch(DEFAULT_PIPELINE, analysis.pipeline);
    set({ unifiedPipeline: initialPipeline, xView: plot.xView });

    const seedIds: { id: number; label?: string; color?: string }[] = [];
    if (analysis.loadedDatasetId != null) {
      seedIds.push({ id: analysis.loadedDatasetId });
    }
    for (const c of plot.compareCurves) {
      if (!seedIds.some((item) => item.id === c.datasetId)) {
        seedIds.push({ id: c.datasetId, label: c.name, color: c.color });
      }
    }
    for (const entry of seedIds) {
      await get().addDataset(entry.id, { label: entry.label, color: entry.color });
    }
  },

  openWithSelectedDatasets: async (datasetIds, mode) => {
    const requestedIds = normalizeSelectedDatasetIds(datasetIds);
    const cur = get();
    const existingCount = cur.items.length;
    const remainingCapacity = Math.max(0, MAX_COMPARE_CURVES - existingCount);

    if (requestedIds.length === 0) {
      return {
        status: "empty",
        requestedIds: [],
        addedIds: [],
        skippedIds: [],
        existingCount,
        remainingCapacity,
        message: "请先选择要对比的谱图",
      };
    }

    // 对比组已有曲线且未显式指定模式时，绝不静默清空或混入，交由界面给出轻量二选一确认
    if (existingCount > 0 && !mode) {
      return {
        status: "needs_confirm",
        requestedIds,
        addedIds: [],
        skippedIds: [],
        existingCount,
        remainingCapacity,
        message: `当前对比组已有 ${existingCount} 条曲线，请选择追加或替换为所选 ${requestedIds.length} 条`,
      };
    }

    const effectiveMode: "replace" | "append" = existingCount === 0 ? "replace" : (mode ?? "append");

    if (effectiveMode === "replace") {
      if (requestedIds.length > MAX_COMPARE_CURVES) {
        return {
          status: "overflow",
          mode: "replace",
          requestedIds,
          addedIds: [],
          skippedIds: [],
          existingCount,
          remainingCapacity: MAX_COMPARE_CURVES,
          message: `叠加对比最多同时支持 ${MAX_COMPARE_CURVES} 条谱图，当前已选 ${requestedIds.length} 条，请至少取消 ${requestedIds.length - MAX_COMPARE_CURVES} 条后再试`,
        };
      }
      for (const item of cur.items) cancelPreview(item.datasetId);
      const nextItems: XrdCompareItem[] = [];
      for (const id of requestedIds) {
        nextItems.push(buildCompareItem(id, nextItems));
      }
      const plot = usePlotStore.getState();
      set({
        items: nextItems,
        editingDatasetId: requestedIds[0] ?? null,
        peakSource: "top",
        unifiedFields: noFields,
        ...(existingCount === 0 ? { xView: plot.xView } : {}),
      });
      await Promise.all(requestedIds.map((id) => loadInitialItem(id)));
      return {
        status: "ok",
        mode: "replace",
        requestedIds,
        addedIds: requestedIds,
        skippedIds: [],
        existingCount,
        remainingCapacity: Math.max(0, MAX_COMPARE_CURVES - nextItems.length),
        message: `已将所选 ${requestedIds.length} 条谱图载入叠加对比`,
      };
    }

    // append 模式：仅追加尚未在对比组中的曲线，超限时明确提示剩余容量且不静默截断
    const existingSet = new Set(cur.items.map((it) => it.datasetId));
    const addedIds = requestedIds.filter((id) => !existingSet.has(id));
    const skippedIds = requestedIds.filter((id) => existingSet.has(id));
    if (addedIds.length > remainingCapacity) {
      return {
        status: "overflow",
        mode: "append",
        requestedIds,
        addedIds: [],
        skippedIds,
        existingCount,
        remainingCapacity,
        message:
          remainingCapacity > 0
            ? `当前对比组已有 ${existingCount} 条，最多还能追加 ${remainingCapacity} 条（本次需新增 ${addedIds.length} 条），请缩减选择或改为替换`
            : `当前对比组已满 ${MAX_COMPARE_CURVES} 条，无法再追加，请先移除部分曲线或改为替换`,
      };
    }
    if (addedIds.length === 0) {
      return {
        status: "ok",
        mode: "append",
        requestedIds,
        addedIds: [],
        skippedIds,
        existingCount,
        remainingCapacity,
        message: "所选谱图均已在当前对比组中",
      };
    }
    const nextItems = [...cur.items];
    for (const id of addedIds) {
      nextItems.push(buildCompareItem(id, nextItems));
    }
    set((s) => ({
      items: nextItems,
      editingDatasetId: s.editingDatasetId ?? addedIds[0],
    }));
    await Promise.all(addedIds.map((id) => loadInitialItem(id)));
    return {
      status: "ok",
      mode: "append",
      requestedIds,
      addedIds,
      skippedIds,
      existingCount,
      remainingCapacity: Math.max(0, MAX_COMPARE_CURVES - nextItems.length),
      message:
        skippedIds.length > 0
          ? `已追加 ${addedIds.length} 条谱图（跳过已在对比组的 ${skippedIds.length} 条）`
          : `已追加 ${addedIds.length} 条谱图到对比组`,
    };
  },

  addDataset: async (datasetId, overrides) => {
    const cur = get();
    if (cur.items.some((it) => it.datasetId === datasetId)) return;
    if (cur.items.length >= MAX_COMPARE_CURVES) {
      useUiStore.getState().showToast("error", `叠加对比最多同时支持 ${MAX_COMPARE_CURVES} 条曲线`);
      return;
    }
    const nextItem = buildCompareItem(datasetId, cur.items, overrides);
    set((s) => ({
      items: [...s.items, nextItem],
      editingDatasetId: s.editingDatasetId ?? datasetId,
    }));
    await loadInitialItem(datasetId);
  },

  removeDataset: (datasetId) =>
    set((s) => {
      cancelPreview(datasetId);
      const next = s.items.filter((it) => it.datasetId !== datasetId);
      const editingDatasetId =
        s.editingDatasetId === datasetId ? (next[0]?.datasetId ?? null) : s.editingDatasetId;
      const peakSource = s.peakSource === datasetId ? "top" : s.peakSource;
      return { items: next, editingDatasetId, peakSource };
    }),

  clearAll: () => {
    for (const item of get().items) cancelPreview(item.datasetId);
    set({ items: [], editingDatasetId: null, unifiedFields: noFields });
  },

  moveItem: (datasetId, delta) =>
    set((s) => {
      const idx = s.items.findIndex((it) => it.datasetId === datasetId);
      if (idx < 0) return s;
      const target = idx + delta;
      if (target < 0 || target >= s.items.length) return s;
      const next = [...s.items];
      const [moved] = next.splice(idx, 1);
      next.splice(target, 0, moved);
      return { items: next };
    }),

  reverseOrder: () => set((s) => ({ items: [...s.items].reverse() })),

  updateItem: (datasetId, patch) =>
    set((s) => ({
      items: s.items.map((it) => (it.datasetId === datasetId ? { ...it, ...patch } : it)),
    })),

  setMode: (mode) => set({ mode }),
  setNormalizeMode: (normalizeMode) => set({ normalizeMode }),
  setStackSpacing: (stackSpacing) => set({ stackSpacing }),
  setLineWidth: (lineWidth) => set({ lineWidth }),
  setHideYTicks: (hideYTicks) => set({ hideYTicks }),
  setXView: (xView) => set({ xView }),

  setAxisDraft: (view, field, value) =>
    set((s) => ({
      axisDrafts: {
        ...s.axisDrafts,
        [view]: { ...s.axisDrafts[view], [field]: value },
      },
    })),

  resetAxisDraft: (view) =>
    set((s) => ({
      axisDrafts: {
        ...s.axisDrafts,
        [view]: { min: "", max: "" },
      },
    })),

  setProcessingMode: (processingMode) => {
    set({ processingMode });
    void get().refreshAll();
  },

  setEditingDatasetId: (editingDatasetId) => set({ editingDatasetId }),

  patchUnifiedPipeline: (patch, fields) => {
    const state = get();
    set({
      unifiedPipeline: applyPatch(state.unifiedPipeline, patch),
      unifiedFields: {
        background: !!patch.background || state.unifiedFields.background,
        smoothing: !!patch.smoothing || state.unifiedFields.smoothing,
        ...fields,
      },
    });
    if (state.processingMode === "unified") state.items.forEach(queuePreview);
  },

  patchItemPipeline: (datasetId, patch) => {
    const item = get().items.find((it) => it.datasetId === datasetId);
    if (!item?.savedPipeline) return;
    const pipeline = applyPatch(item.pipeline, patch);
    set((s) => ({ items: s.items.map((it) => it === item ? { ...it, pipeline } : it) }));
    if (get().processingMode === "individual") queuePreview(item);
  },

  copyItemPipelineToAll: (datasetId) => {
    const src = get().items.find((it) => it.datasetId === datasetId);
    if (!src?.savedPipeline || src.error || src.loading) return;
    const patch = panelPatch(src.pipeline, { background: true, smoothing: true });
    set((s) => ({
      items: s.items.map((it) => it.savedPipeline && it.visible && !it.error && !it.loading
        ? { ...it, pipeline: applyPatch(it.pipeline, patch) } : it),
    }));
    void get().refreshAll();
  },

  commitAllPipelines: async () => {
    const state = get();
    const items = preprocessingTargets(state.items, state);
    if (!items.length || state.committing) return;
    set({ committing: true });
    try {
      const analysis = useAnalysisStore.getState();
      const activeId = analysis.loadedDatasetId;
      const refreshActive = activeId != null && items.some((it) => it.dataset_id === activeId);
      // 不在批量事务外单独写入单谱草稿。等待该谱完成自己的编辑后再保存。
      if (refreshActive && analysis.status !== "idle") {
        useUiStore.getState().showToast("error", "当前单谱有未保存或正在处理的改动，请先完成或放弃草稿后再保存");
        return;
      }
      const result = await engineCommand<{ items: { dataset_id: number; pipeline: Partial<PipelineParams> }[] }>(
        "analysis.commit_preprocessing", { items },
      );
      if (!result.ok) {
        useUiStore.getState().showToast("error", result.error);
        return;
      }
      const saved = new Map(result.data.items.map((it) => [it.dataset_id, mergePipeline(it.pipeline)]));
      set((s) => ({
        items: s.items.map((it) => {
          const savedPipeline = saved.get(it.datasetId);
          const original = state.items.find((prev) => prev.datasetId === it.datasetId);
          if (!savedPipeline || original?.savedPipeline !== it.savedPipeline) return it;
          const pipeline = original.pipeline === it.pipeline ? savedPipeline : it.pipeline;
          return { ...it, savedPipeline, pipeline };
        }),
      }));
      const current = useAnalysisStore.getState();
      if (refreshActive && current.loadedDatasetId === activeId && current.status === "idle") {
        await current.loadDataset(activeId);
      }
      useUiStore.getState().showToast("success", `已保存 ${saved.size} 条谱图的前处理参数`);
    } catch (error) {
      useUiStore.getState().showToast("error", String(error));
    } finally {
      set({ committing: false });
    }
  },

  refreshAll: async () => {
    await Promise.all(get().items.map((item) => item.savedPipeline
      ? previewSingleItem(item.datasetId) : loadInitialItem(item.datasetId)));
  },

  setPeakSource: (peakSource) => set({ peakSource }),
  setPeaksHklOnly: (peaksHklOnly) => set({ peaksHklOnly }),
  setShowGuideLines: (showGuideLines) => set({ showGuideLines }),
}));
