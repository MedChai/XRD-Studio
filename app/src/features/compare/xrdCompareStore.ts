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

export interface XrdCompareItem {
  datasetId: number;
  sampleName: string;
  datasetName: string;
  label: string;
  color: string;
  visible: boolean;
  scale: number;
  pipeline: PipelineParams;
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
  patchUnifiedPipeline: (patch: Partial<PipelineParams>) => void;
  patchItemPipeline: (datasetId: number, patch: Partial<PipelineParams>) => void;
  copyItemPipelineToAll: (datasetId: number) => void;
  commitAllPipelines: () => Promise<void>;
  refreshAll: () => Promise<void>;
  setPeakSource: (source: "none" | "top" | number) => void;
  setPeaksHklOnly: (v: boolean) => void;
  setShowGuideLines: (v: boolean) => void;
}

// Per-dataset request sequence counters so rapid slider drags never race or overwrite newer frames.
const itemSeqMap = new Map<number, number>();
let unifiedDebounceTimer: number | null = null;
const itemDebounceTimers = new Map<number, number>();

async function previewSingleItem(datasetId: number, pipeline: PipelineParams): Promise<void> {
  const seq = (itemSeqMap.get(datasetId) ?? 0) + 1;
  itemSeqMap.set(datasetId, seq);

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
  });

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
  });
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
  const { processingMode, unifiedPipeline } = useXrdCompareStore.getState();

  useXrdCompareStore.setState((s) => ({
    items: s.items.map((it) =>
      it.datasetId === datasetId
        ? {
            ...it,
            pipeline: savedPipeline,
            curve: stateRes.data.curve,
            peaks: stateRes.data.peaks,
            loading: processingMode === "unified",
            error: null,
          }
        : it,
    ),
  }));

  if (processingMode === "unified") {
    await previewSingleItem(datasetId, unifiedPipeline);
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
    const initialPipeline = clonePipeline(analysis.pipeline);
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

  addDataset: async (datasetId, overrides) => {
    const cur = get();
    if (cur.items.some((it) => it.datasetId === datasetId)) return;
    if (cur.items.length >= MAX_COMPARE_CURVES) {
      useUiStore.getState().showToast("error", `叠加对比最多同时支持 ${MAX_COMPARE_CURVES} 条曲线`);
      return;
    }
    const meta = lookupDatasetMeta(datasetId);
    const label = overrides?.label?.trim() || defaultLabelFor(meta.sampleName, meta.datasetName);
    const color = overrides?.color || nextPaletteColor(cur.items);
    const nextItem: XrdCompareItem = {
      datasetId,
      sampleName: meta.sampleName,
      datasetName: meta.datasetName,
      label,
      color,
      visible: true,
      scale: 1,
      pipeline: clonePipeline(DEFAULT_PIPELINE),
      curve: null,
      peaks: [],
      loading: true,
      error: null,
    };
    set((s) => ({
      items: [...s.items, nextItem],
      editingDatasetId: s.editingDatasetId ?? datasetId,
    }));
    await loadInitialItem(datasetId);
  },

  removeDataset: (datasetId) =>
    set((s) => {
      const next = s.items.filter((it) => it.datasetId !== datasetId);
      const editingDatasetId =
        s.editingDatasetId === datasetId ? (next[0]?.datasetId ?? null) : s.editingDatasetId;
      const peakSource = s.peakSource === datasetId ? "top" : s.peakSource;
      return { items: next, editingDatasetId, peakSource };
    }),

  clearAll: () => set({ items: [], editingDatasetId: null }),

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
    const { items, unifiedPipeline } = get();
    for (const item of items) {
      const targetPipe = processingMode === "unified" ? unifiedPipeline : item.pipeline;
      void previewSingleItem(item.datasetId, targetPipe);
    }
  },

  setEditingDatasetId: (editingDatasetId) => set({ editingDatasetId }),

  patchUnifiedPipeline: (patch) => {
    const next = { ...clonePipeline(get().unifiedPipeline), ...patch };
    set({ unifiedPipeline: next });
    if (get().processingMode !== "unified") return;
    if (unifiedDebounceTimer != null) window.clearTimeout(unifiedDebounceTimer);
    unifiedDebounceTimer = window.setTimeout(() => {
      unifiedDebounceTimer = null;
      const { items, unifiedPipeline } = get();
      for (const item of items) {
        void previewSingleItem(item.datasetId, unifiedPipeline);
      }
    }, 80);
  },

  patchItemPipeline: (datasetId, patch) => {
    const item = get().items.find((it) => it.datasetId === datasetId);
    if (!item) return;
    const next = { ...clonePipeline(item.pipeline), ...patch };
    set((s) => ({
      items: s.items.map((it) => (it.datasetId === datasetId ? { ...it, pipeline: next } : it)),
    }));
    if (get().processingMode !== "individual") return;
    const prevTimer = itemDebounceTimers.get(datasetId);
    if (prevTimer != null) window.clearTimeout(prevTimer);
    itemDebounceTimers.set(
      datasetId,
      window.setTimeout(() => {
        itemDebounceTimers.delete(datasetId);
        const latest = get().items.find((it) => it.datasetId === datasetId);
        if (latest) void previewSingleItem(datasetId, latest.pipeline);
      }, 80),
    );
  },

  copyItemPipelineToAll: (datasetId) => {
    const src = get().items.find((it) => it.datasetId === datasetId);
    if (!src) return;
    const copied = clonePipeline(src.pipeline);
    set((s) => ({
      unifiedPipeline: clonePipeline(copied),
      items: s.items.map((it) => ({ ...it, pipeline: clonePipeline(copied) })),
    }));
    for (const item of get().items) {
      void previewSingleItem(item.datasetId, copied);
    }
    useUiStore.getState().showToast("success", `已将「${src.label}」的处理参数应用到全部曲线`);
  },

  commitAllPipelines: async () => {
    const { items, processingMode, unifiedPipeline, committing } = get();
    if (!items.length || committing) return;
    set({ committing: true });
    let saved = 0;
    const errors: string[] = [];
    try {
      for (const item of items) {
        const pipe = processingMode === "unified" ? clonePipeline(unifiedPipeline) : clonePipeline(item.pipeline);
        const r = await engineCommand("analysis.commit", { dataset_id: item.datasetId, pipeline: pipe });
        if (r.ok) {
          saved += 1;
          set((s) => ({
            items: s.items.map((it) => (it.datasetId === item.datasetId ? { ...it, pipeline: pipe } : it)),
          }));
        } else {
          errors.push(`${item.label}: ${r.error}`);
        }
      }
      // 若当前单谱正在显示其中某条数据集，也同步刷新以保持一致。
      const activeId = useAnalysisStore.getState().loadedDatasetId;
      if (activeId != null && items.some((it) => it.datasetId === activeId)) {
        await useAnalysisStore.getState().loadDataset(activeId);
      }
      if (errors.length) {
        useUiStore.getState().showToast("error", `已保存 ${saved}/${items.length} 条；${errors[0]}`);
      } else {
        useUiStore.getState().showToast("success", `已将当前处理参数保存到全部 ${saved} 条数据集`);
      }
    } finally {
      set({ committing: false });
    }
  },

  refreshAll: async () => {
    const { items, processingMode, unifiedPipeline } = get();
    await Promise.all(
      items.map((item) =>
        previewSingleItem(item.datasetId, processingMode === "unified" ? unifiedPipeline : item.pipeline),
      ),
    );
  },

  setPeakSource: (peakSource) => set({ peakSource }),
  setPeaksHklOnly: (peaksHklOnly) => set({ peaksHklOnly }),
  setShowGuideLines: (showGuideLines) => set({ showGuideLines }),
}));
