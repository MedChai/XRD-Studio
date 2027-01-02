/** 电化学工作区共享状态（Item 38：统一单文件 ↔ 多文件心智、跨视图共享对比集与三层渐进披露）。
 *
 *  严格遵守 CLAUDE.md §15：Zustand 选择器仅返回原始值或稳定引用，派生过滤一律交给 useMemo。
 */

import { useCallback, useMemo } from "react";
import { create } from "zustand";
import {
  createDefaultPlotStyle,
  createDefaultViewAxisStyle,
  EC_PLOT_VIEW_KEYS,
  extractViewAxisStyle,
  mergeViewPlotStyle,
  stripViewAxisStyle,
  type EcPlotStyle,
  type EcPlotViewKey,
  type EcViewAxisStyle,
} from "../plotStyle";
import { initialCheckedIds } from "./comparisonState";

export type { EcPlotViewKey };

export type EcCexView = "vq" | "dqdv" | "cycle" | "rate" | "gitt" | "time" | "specificCycles" | "cycles" | "steps" | "rawSteps";
export type EcSidebarTab = "workset" | "folder";
export type EcInspectorTab = "style" | "analysis" | "cell";
export type EcAxisKey = "x" | "y1" | "y2";
export type EcVqScope = "single" | "multi";
export type EcDataSheetHeight = "compact" | "tall";

export interface EcWorkspaceState {
  /** 蓝电主视图：默认直接进入 V-Q（首圈比容量–电压）。 */
  activeView: EcCexView;
  /** 左侧栏模式：工作集（已打开文件与共享对比集）或文件夹监控树。 */
  sidebarTab: EcSidebarTab;
  /** 蓝电共享对比集（显式白名单，绝不自动全选或自动勾入新开文件）。 */
  checkedIds: string[];
  /** 仅主动清空时暂停当前电池的自动展示，再次进入循环即恢复。 */
  cycleClearedFor: string | null;
  /** 辰华 CV/EIS 共享对比集（显式白名单）。 */
  chiCheckedIds: string[];
  /** 用户自定义图例简称（按文件 ID 绑定，全视图同步）。 */
  aliases: Record<string, string>;
  /** 用户自定义曲线配色（按文件 ID 稳定绑定，调序不串色）。 */
  colorOverrides: Record<string, string>;
  /** 跨视图共享的外观样式（色板、线宽、点径、图例位置、语言、线型等，不含各视图坐标轴范围与零线/对称开关）。 */
  plotStyle: EcPlotStyle;
  /** 按视图物理量纲独立存储的坐标轴范围、步长、y=0 参考线与 ±Y 纵轴对称开关。 */
  viewAxisStyles: Record<EcPlotViewKey, EcViewAxisStyle>;
  /** 一键 SCI 论文白纸预览模式（白底黑框内刻度，同时保留 ECharts 交互）。 */
  paperViewMode: boolean;
  /** 右侧统一参数与分析抽屉开关（默认收起，保证主画布 >= 80% 面积）。 */
  inspectorOpen: boolean;
  inspectorTab: EcInspectorTab;
  /** 点击图表轴标题后自动聚焦的坐标轴输入框。 */
  inspectorFocusAxis: EcAxisKey | null;
  inspectorFocusSeq: number;
  /** 底部液态玻璃悬浮数据表开关（默认收起，不恢复 49% 硬分屏）。 */
  dataSheetOpen: boolean;
  dataSheetHeight: EcDataSheetHeight;
  /** V-Q 视图对象模式：单电池跳圈 或 多电池对比（切换不破坏 checkedIds）。 */
  vqScope: EcVqScope;
  /** 触发内联改名的目标文件 ID（左侧工作集双击或点击图例项时触发）。 */
  renameTargetId: string | null;

  setActiveView: (view: EcCexView) => void;
  setSidebarTab: (tab: EcSidebarTab) => void;
  setCheckedIds: (ids: readonly string[]) => void;
  toggleCheckedId: (id: string) => void;
  checkOnlyId: (id: string) => void;
  clearCheckedIds: (focus?: string | null) => void;
  setChiCheckedIds: (ids: readonly string[]) => void;
  toggleChiCheckedId: (id: string) => void;
  clearChiCheckedIds: () => void;
  pruneClosedIds: (openCexIds: ReadonlySet<string>, openChiIds: ReadonlySet<string>) => void;
  applyExternalCompare: (ids: readonly string[] | null, targetView?: EcCexView) => void;
  applyExternalChiCompare: (ids: readonly string[] | null) => void;
  setAlias: (docId: string, alias: string) => void;
  setColorOverride: (docId: string, color: string | null) => void;
  setPlotStyle: (next: EcPlotStyle) => void;
  patchPlotStyle: (partial: Partial<EcPlotStyle>) => void;
  setViewPlotStyle: (view: EcPlotViewKey, next: EcPlotStyle) => void;
  patchViewAxisStyle: (view: EcPlotViewKey, partial: Partial<EcViewAxisStyle>) => void;
  resetViewAxisStyle: (view: EcPlotViewKey) => void;
  togglePaperViewMode: () => void;
  setPaperViewMode: (next: boolean) => void;
  setInspectorOpen: (open: boolean) => void;
  toggleInspector: (tab?: EcInspectorTab) => void;
  setInspectorTab: (tab: EcInspectorTab) => void;
  openInspectorForAxis: (axis: EcAxisKey) => void;
  setDataSheetOpen: (open: boolean) => void;
  toggleDataSheet: () => void;
  setDataSheetHeight: (height: EcDataSheetHeight) => void;
  setVqScope: (scope: EcVqScope) => void;
  setRenameTargetId: (id: string | null) => void;
}

function dedupeIds(ids: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const id of ids) {
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

function arraysEqual(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function pruneRecord<T>(record: Record<string, T>, openIds: ReadonlySet<string>): Record<string, T> {
  const keys = Object.keys(record);
  if (keys.every((k) => openIds.has(k))) return record;
  const next: Record<string, T> = {};
  for (const k of keys) {
    if (openIds.has(k)) next[k] = record[k];
  }
  return next;
}

function createInitialViewAxisStyles(): Record<EcPlotViewKey, EcViewAxisStyle> {
  const out = {} as Record<EcPlotViewKey, EcViewAxisStyle>;
  for (const key of EC_PLOT_VIEW_KEYS) {
    out[key] = createDefaultViewAxisStyle();
  }
  return out;
}

export const useEcWorkspaceStore = create<EcWorkspaceState>((set) => ({
  activeView: "vq",
  sidebarTab: "folder",
  checkedIds: [],
  cycleClearedFor: null,
  chiCheckedIds: [],
  aliases: {},
  colorOverrides: {},
  plotStyle: createDefaultPlotStyle({ mergeCycleLegend: true, chargeDischargeStyle: "solid" }),
  viewAxisStyles: createInitialViewAxisStyles(),
  paperViewMode: false,
  inspectorOpen: false,
  inspectorTab: "style",
  inspectorFocusAxis: null,
  inspectorFocusSeq: 0,
  dataSheetOpen: false,
  dataSheetHeight: "compact",
  vqScope: "single",
  renameTargetId: null,

  setActiveView: (activeView) => set({ activeView, cycleClearedFor: null }),
  setSidebarTab: (sidebarTab) => set({ sidebarTab }),

  setCheckedIds: (ids) =>
    set((state) => {
      const next = dedupeIds(ids);
      return arraysEqual(state.checkedIds, next) ? state : { checkedIds: next, cycleClearedFor: null };
    }),

  toggleCheckedId: (id) =>
    set((state) => {
      const exists = state.checkedIds.includes(id);
      const next = exists ? state.checkedIds.filter((item) => item !== id) : [...state.checkedIds, id];
      const vqScope = next.length >= 2 && state.activeView === "vq" ? "multi" : state.vqScope;
      return { checkedIds: next, vqScope, cycleClearedFor: null };
    }),

  checkOnlyId: (id) =>
    set((state) => (state.checkedIds.length === 1 && state.checkedIds[0] === id ? state : { checkedIds: [id], cycleClearedFor: null })),

  clearCheckedIds: (focus = null) =>
    set((state) => ({ checkedIds: [], cycleClearedFor: state.activeView === "cycle" ? focus : null })),

  setChiCheckedIds: (ids) =>
    set((state) => {
      const next = dedupeIds(ids);
      return arraysEqual(state.chiCheckedIds, next) ? state : { chiCheckedIds: next };
    }),

  toggleChiCheckedId: (id) =>
    set((state) => {
      const exists = state.chiCheckedIds.includes(id);
      const next = exists ? state.chiCheckedIds.filter((item) => item !== id) : [...state.chiCheckedIds, id];
      return { chiCheckedIds: next };
    }),

  clearChiCheckedIds: () =>
    set((state) => (state.chiCheckedIds.length === 0 ? state : { chiCheckedIds: [] })),

  pruneClosedIds: (openCexIds, openChiIds) =>
    set((state) => {
      const allOpen = new Set<string>([...openCexIds, ...openChiIds]);
      const nextChecked = state.checkedIds.filter((id) => openCexIds.has(id));
      const nextChiChecked = state.chiCheckedIds.filter((id) => openChiIds.has(id));
      const nextAliases = pruneRecord(state.aliases, allOpen);
      const nextColors = pruneRecord(state.colorOverrides, allOpen);
      const nextRename = state.renameTargetId && !allOpen.has(state.renameTargetId) ? null : state.renameTargetId;
      if (
        arraysEqual(state.checkedIds, nextChecked)
        && arraysEqual(state.chiCheckedIds, nextChiChecked)
        && nextAliases === state.aliases
        && nextColors === state.colorOverrides
        && nextRename === state.renameTargetId
      ) {
        return state;
      }
      return {
        checkedIds: nextChecked,
        chiCheckedIds: nextChiChecked,
        aliases: nextAliases,
        colorOverrides: nextColors,
        renameTargetId: nextRename,
      };
    }),

  applyExternalCompare: (ids, targetView = "cycle") =>
    set(() => {
      const next = [...initialCheckedIds(ids)];
      return {
        checkedIds: next,
        activeView: targetView,
        cycleClearedFor: null,
        sidebarTab: "workset",
        vqScope: next.length >= 2 ? "multi" : "single",
      };
    }),

  applyExternalChiCompare: (ids) =>
    set(() => ({
      chiCheckedIds: [...initialCheckedIds(ids)],
      sidebarTab: "workset",
    })),

  setAlias: (docId, alias) =>
    set((state) => {
      const trimmed = alias.trim();
      const next = { ...state.aliases };
      if (!trimmed) delete next[docId];
      else next[docId] = trimmed;
      return { aliases: next };
    }),

  setColorOverride: (docId, color) =>
    set((state) => {
      const next = { ...state.colorOverrides };
      if (!color) delete next[docId];
      else next[docId] = color;
      return { colorOverrides: next };
    }),

  setPlotStyle: (plotStyle) => set({ plotStyle: stripViewAxisStyle(plotStyle) }),
  patchPlotStyle: (partial) =>
    set((state) => ({ plotStyle: stripViewAxisStyle({ ...state.plotStyle, ...partial }) })),
  setViewPlotStyle: (view, next) =>
    set((state) => ({
      plotStyle: stripViewAxisStyle(next),
      viewAxisStyles: {
        ...state.viewAxisStyles,
        [view]: extractViewAxisStyle(next),
      },
    })),
  patchViewAxisStyle: (view, partial) =>
    set((state) => ({
      viewAxisStyles: {
        ...state.viewAxisStyles,
        [view]: { ...state.viewAxisStyles[view], ...partial },
      },
    })),
  resetViewAxisStyle: (view) =>
    set((state) => ({
      viewAxisStyles: {
        ...state.viewAxisStyles,
        [view]: createDefaultViewAxisStyle(),
      },
    })),

  togglePaperViewMode: () => set((state) => ({ paperViewMode: !state.paperViewMode })),
  setPaperViewMode: (paperViewMode) => set({ paperViewMode }),

  setInspectorOpen: (inspectorOpen) => set({ inspectorOpen }),
  toggleInspector: (tab) =>
    set((state) => {
      if (tab) {
        if (state.inspectorOpen && state.inspectorTab === tab) {
          return { inspectorOpen: false };
        }
        return { inspectorOpen: true, inspectorTab: tab };
      }
      return { inspectorOpen: !state.inspectorOpen };
    }),
  setInspectorTab: (inspectorTab) => set({ inspectorTab }),

  openInspectorForAxis: (axis) =>
    set((state) => ({
      inspectorOpen: true,
      inspectorTab: "style",
      inspectorFocusAxis: axis,
      inspectorFocusSeq: state.inspectorFocusSeq + 1,
    })),

  setDataSheetOpen: (dataSheetOpen) => set({ dataSheetOpen }),
  toggleDataSheet: () => set((state) => ({ dataSheetOpen: !state.dataSheetOpen })),
  setDataSheetHeight: (dataSheetHeight) => set({ dataSheetHeight }),

  setVqScope: (vqScope) => set({ vqScope }),
  setRenameTargetId: (renameTargetId) => set({ renameTargetId }),
}));

/** 读取某视图的生效作图样式（全局外观 + 该视图独立坐标轴范围/零线/纵轴对称）。 */
export function getViewPlotStyle(
  state: Pick<EcWorkspaceState, "plotStyle" | "viewAxisStyles">,
  view: EcPlotViewKey,
): EcPlotStyle {
  return mergeViewPlotStyle(state.plotStyle, state.viewAxisStyles[view]);
}

/** 严格遵守 CLAUDE.md §15：选择器仅取稳定引用，通过 useMemo 合并当前视图生效样式。 */
export function useViewPlotStyle(
  view: EcPlotViewKey,
): [EcPlotStyle, (next: EcPlotStyle) => void] {
  const globalStyle = useEcWorkspaceStore((s) => s.plotStyle);
  const viewAxis = useEcWorkspaceStore((s) => s.viewAxisStyles[view]);
  const setViewPlotStyle = useEcWorkspaceStore((s) => s.setViewPlotStyle);
  const merged = useMemo(
    () => mergeViewPlotStyle(globalStyle, viewAxis),
    [globalStyle, viewAxis],
  );
  const onChange = useCallback(
    (next: EcPlotStyle) => setViewPlotStyle(view, next),
    [setViewPlotStyle, view],
  );
  return [merged, onChange];
}
