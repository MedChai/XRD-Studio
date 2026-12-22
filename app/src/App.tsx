/** AppShell(§15):TopBar / Sidebar / Workspace(Plot+PeakDrawer) /
 * Inspector / StatusBar 主布局,加:
 *  - 全局键盘(Ctrl+K、Ctrl+Z/Shift+Z、双击图 Fit All 在 chart 内)
 *  - Tauri 拖放事件(§10.6,经 tauri-plugin 的 onDragDropEvent 拿真实路径)
 *  - 空状态(§67)
 */

import { useCallback, useEffect, useState } from "react";
import { ArrowLeft } from "lucide-react";
import { Group, Panel, Separator, useDefaultLayout } from "react-resizable-panels";
import { TopBar } from "./components/TopBar";
import { XrdSubNav } from "./components/XrdSubNav";
import { LibrarySidebar } from "./components/LibrarySidebar";
import { StatusBar } from "./components/StatusBar";
import { LoadingToast, Toast } from "./components/Toast";
import { NewProjectDialog } from "./components/ProjectSwitcher";
import { RenameDialog } from "./features/library/RenameDialog";
import { TrashDialog } from "./features/library/TrashDialog";
import { SampleInfoDialog } from "./features/library/SampleInfoDialog";
import { PlotHeader } from "./features/plot/PlotHeader";
import { XRDChart } from "./features/plot/XRDChart";
import { RangeOverview } from "./features/plot/RangeOverview";
import { PeakDrawer } from "./features/peaks/PeakDrawer";
import { Inspector } from "./features/processing/Inspector";
import { ImportSheet } from "./features/import/ImportSheet";
import { useCexSession } from "./features/echem/cex/session";
import { useChiSession } from "./features/echem/chi/session";
import { CexWorkspace } from "./features/echem/cex/CexWorkspace";
import { SampleHubWorkspace } from "./features/hub/SampleHubWorkspace";
import { useHubStore } from "./features/hub/store";
import { useEcFolderWatchStore } from "./features/echem/folderWatch";
import { XrdCompareWorkspace } from "./features/compare/XrdCompareWorkspace";
import { EcArchiveDialog } from "./features/echem/EcArchiveDialog";
import { chooseEcFiles, returnFromWorkspace, routeDroppedPaths } from "./features/echem/open";
import { CommandPalette } from "./features/settings/CommandPalette";
import { UpdateDialog } from "./features/update/UpdateDialog";
import { useUpdateStore } from "./features/update/updateStore";
import { SettingsDialog } from "./features/settings/SettingsDialog";
import { TrendPanel } from "./features/trend/TrendPanel";
import { TransferDialog } from "./features/transfer/TransferDialog";
import { SyncStatusDialog } from "./features/sync/SyncStatusDialog";
import {
  applyTheme,
  useAnalysisStore,
  useAppStore,
  usePlotStore,
  useProjectStore,
  useSelectionStore,
  useSyncStore,
  useUiStore,
} from "./stores";
import { Button } from "./components/controls";
import { t } from "./i18n";

const isTauri = "__TAURI_INTERNALS__" in window;

/** 判断事件目标是否处于文本编辑态或弹窗内，避免全局快捷键误抢原生撤销。 */
export function isEditableEventTarget(target: EventTarget | null): boolean {
  if (!target || typeof target !== "object") return false;
  const el = target as {
    tagName?: string;
    isContentEditable?: boolean;
    getAttribute?: (name: string) => string | null;
    closest?: (selector: string) => Element | null;
  };
  const tag = (el.tagName ?? "").toLowerCase();
  if (tag === "input" || tag === "textarea" || tag === "select") return true;
  if (el.isContentEditable) return true;
  if (el.getAttribute?.("contenteditable") === "true" || el.getAttribute?.("contenteditable") === "") return true;
  if (el.closest?.("input, textarea, select, [contenteditable='true'], [contenteditable='']")) return true;
  return false;
}

/** 全局 Ctrl+Z/Cmd+Z 是否应由应用层（单谱 XRD 参数撤销）接管。 */
export function shouldInterceptGlobalUndo(
  e: {
    key: string;
    ctrlKey?: boolean;
    metaKey?: boolean;
    isComposing?: boolean;
    target?: EventTarget | null;
  },
  opts: {
    singleXrdActive: boolean;
    activeElement?: EventTarget | null;
    hasOpenModal?: boolean;
  },
): boolean {
  if (!(e.ctrlKey || e.metaKey) || e.key.toLowerCase() !== "z") return false;
  if (e.isComposing) return false;
  if (opts.hasOpenModal) return false;
  if (isEditableEventTarget(e.target ?? null)) return false;
  if (isEditableEventTarget(opts.activeElement ?? null)) return false;
  return opts.singleXrdActive;
}

export default function App() {
  const theme = useAppStore((s) => s.theme);
  const loadLibrary = useProjectStore((s) => s.load);
  const curve = useAnalysisStore((s) => s.curve);
  const loadedDatasetId = useAnalysisStore((s) => s.loadedDatasetId);
  const activeWorkspace = useSelectionStore((s) => s.activeWorkspace);
  const workspaceReturnContext = useSelectionStore((s) => s.workspaceReturnContext);
  const hubActive = activeWorkspace === "hub";
  const cexActive = useSelectionStore((s) => s.cexActive);
  const hasCex = useCexSession((s) => s.documents.length > 0);
  const hasChi = useChiSession((s) => s.documents.length > 0);
  const [hubMounted, setHubMounted] = useState(false);
  if (!hubMounted && hubActive) setHubMounted(true);
  const [ecMounted, setEcMounted] = useState(false);
  if (!ecMounted && (cexActive || hasCex || hasChi)) setEcMounted(true);
  const xrdCompareActive = useSelectionStore((s) => s.xrdCompareActive);
  const trendOpen = useUiStore((s) => s.trendOpen);
  const setTrendOpen = useUiStore((s) => s.setTrendOpen);
  const [dragging, setDragging] = useState(false);
  const libraryLayout = useDefaultLayout({ id: "xrd-library", onlySaveAfterUserInteractions: true });

  useEffect(() => useUpdateStore.getState().startScheduler(), []);

  // 主题初始化
  useEffect(() => {
    applyTheme(theme);
    if (theme === "system") {
      const mq = window.matchMedia("(prefers-color-scheme: dark)");
      const h = () => applyTheme("system");
      mq.addEventListener("change", h);
      return () => mq.removeEventListener("change", h);
    }
  }, [theme]);

  // Library 加载后默认选中第一个谱图。已打开的 CEX 保有焦点。
  useEffect(() => {
    void loadLibrary().then(() => {
      const { samples } = useProjectStore.getState();
      const { datasetId, cexActive: cex } = useSelectionStore.getState();
      const first = samples[0]?.datasets[0];
      if (first && datasetId == null && !cex) {
        useSelectionStore.getState().selectDataset(samples[0].id, first.id);
        void useAnalysisStore.getState().loadDataset(first.id);
      }
    });
    // 回收站徽标、监控目录与总样品库归属标签要在启动时就有数
    void useProjectStore.getState().loadTrash();
    useEcFolderWatchStore.getState().init();
    void useHubStore.getState().loadHub();
    // 启动时刷新同步状态；如用户开启了「启动时自动同步」则静默拉取推送一次
    void useSyncStore
      .getState()
      .refreshState()
      .then(() => {
        const st = useSyncStore.getState().syncState;
        if (st?.configured && st.autoSync === "startup") {
          void useSyncStore.getState().startSync(true);
        }
      });
  }, [loadLibrary]);

  // 全局键盘(§44/§73)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const mod = e.ctrlKey || e.metaKey;
      // 谱图专属快捷键在电化学或叠加对比模式下禁用:撤销栈是标注的、fitAll 是
      // 单谱图的 —— 切到其它页里触发只会改到看不见的状态。
      const selection = useSelectionStore.getState();
      const ecActive = selection.cexActive;
      const singleXrdActive = selection.activeWorkspace === "xrd" && !ecActive && !selection.xrdCompareActive;
      if (e.altKey && !mod && e.key === "ArrowLeft") {
        if (e.isComposing || isEditableEventTarget(e.target) || isEditableEventTarget(document.activeElement)) return;
        if (selection.workspaceReturnContext) {
          e.preventDefault();
          returnFromWorkspace();
        }
        return;
      }
      if (mod && e.key.toLowerCase() === "k") {
        e.preventDefault();
        useUiStore.getState().setPaletteOpen(!useUiStore.getState().paletteOpen);
      } else if (mod && e.key.toLowerCase() === "z") {
        const hasOpenModal = Boolean(
          document.querySelector("[role='dialog'], [aria-modal='true']"),
        );
        if (!shouldInterceptGlobalUndo(e, {
          singleXrdActive,
          activeElement: document.activeElement,
          hasOpenModal,
        })) {
          return;
        }
        e.preventDefault();
        if (e.shiftKey) useAnalysisStore.getState().redo();
        else useAnalysisStore.getState().undo();
      } else if (mod && e.key.toLowerCase() === "o" && isTauri) {
        e.preventDefault();
        void chooseEcFiles();
      } else if (mod && e.key === "i") {
        e.preventDefault();
        if (selection.cexActive) void chooseEcFiles(selection.sampleId ?? undefined);
        else useUiStore.getState().setImportOpen(true);
      } else if (mod && e.key === "0") {
        // Ctrl+0 = Fit All(与 macOS 惯例一致)
        e.preventDefault();
        if (!singleXrdActive) return;
        usePlotStore.getState().fitAll();
      } else if (e.key === "Escape") {
        useUiStore.getState().setPaletteOpen(false);
        useUiStore.getState().setTrashOpen(false);
        useUiStore.getState().setRenaming(null);
        // 趋势面板是覆盖层,Esc 应与其它弹层一致可关(B7)
        useUiStore.getState().setTrendOpen(false);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // 拖放:Tauri 下用 webview 拖放事件拿真实路径(§10.6)
  const registerDragDrop = useCallback(async () => {
    if (!isTauri) return;
    const { getCurrentWebview } = await import("@tauri-apps/api/webview");
    return getCurrentWebview().onDragDropEvent((event) => {
      if (event.payload.type === "enter" || event.payload.type === "over") {
        setDragging(true);
      } else if (event.payload.type === "drop") {
        setDragging(false);
        void routeDroppedPaths(event.payload.paths);
      } else {
        setDragging(false);
      }
    });
  }, []);

  useEffect(() => {
    let unlisten: (() => void) | undefined;
    void registerDragDrop().then((u) => {
      unlisten = u;
    });
    return () => unlisten?.();
  }, [registerDragDrop]);

  const empty = !curve && loadedDatasetId == null;

  return (
    <div className="grid h-full min-h-0 grid-cols-[minmax(0,1fr)] grid-rows-[var(--topbar-h)_minmax(0,1fr)_var(--statusbar-h)] overflow-hidden">
      <TopBar />
      {hubMounted && (
        <div
          data-workspace-panel="hub"
          aria-hidden={!hubActive}
          className={
            hubActive
              ? "relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
              : "hidden"
          }
        >
          <SampleHubWorkspace />
          {dragging && <DropOverlay />}
        </div>
      )}
      <div
        data-workspace-panel="main"
        aria-hidden={hubActive}
        className={hubActive ? "hidden" : "flex min-h-0 flex-1 flex-col"}
      >
        <Group className="min-h-0 min-w-0 flex-1 overflow-hidden" defaultLayout={libraryLayout.defaultLayout}
          onLayoutChanged={libraryLayout.onLayoutChanged}>
          <Panel id="library" defaultSize={248} minSize={168} maxSize="42%" groupResizeBehavior="preserve-pixel-size">
            <LibrarySidebar />
          </Panel>
          <Separator className="pane-divider" aria-label="调整左侧列表宽度" title="拖动调整左侧列表宽度" />
          <Panel id="work-area" className="relative flex min-h-0 min-w-0 flex-col overflow-hidden">
            {ecMounted && (
              <div
                data-workspace-panel="ec"
                aria-hidden={!cexActive}
                className={cexActive ? "flex min-h-0 flex-1 flex-col" : "hidden"}
              >
                <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
                  <CexWorkspace />
                </div>
              </div>
            )}
            {!cexActive && (
              <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
                {workspaceReturnContext && workspaceReturnContext.fromWorkspace === "hub" && (
                  <div className="flex shrink-0 items-center gap-2 border-b border-[var(--divider)] bg-[color-mix(in_srgb,var(--accent)_8%,var(--bg-sidebar))] px-3 py-1 text-[12px]">
                    <Button
                      kind="ghost"
                      className="h-6 px-2 text-[12px] font-medium text-[var(--accent)]"
                      onClick={() => returnFromWorkspace()}
                    >
                      <ArrowLeft size={13} />
                      {workspaceReturnContext.label}
                    </Button>
                    <span className="text-[11px] text-[var(--text-tertiary)]">Alt+← 快捷返回</span>
                  </div>
                )}
                <XrdSubNav />
                <div className="flex min-h-0 flex-1">
                  <main className="relative flex min-w-0 flex-1 flex-col">
                    {xrdCompareActive ? (
                      <XrdCompareWorkspace />
                    ) : (
                      <>
                        <PlotHeader />
                        <div className="relative min-h-0 flex-1">
                          {empty ? <EmptyState /> : <XRDChart />}
                        </div>
                        <RangeOverview />
                        <PeakDrawer />
                      </>
                    )}
                  </main>
                  {!xrdCompareActive && <Inspector />}
                </div>
              </div>
            )}
            {dragging && <DropOverlay />}
          </Panel>
        </Group>
      </div>
      <StatusBar />

      <ImportSheet />
      <NewProjectDialog />
      <RenameDialog />
      <TrashDialog />
      <SampleInfoDialog />
      <EcArchiveDialog />
      <CommandPalette />
      <SettingsDialog />
      <UpdateDialog />
      <TransferDialog />
      <SyncStatusDialog />
      {trendOpen && <TrendPanel onClose={() => setTrendOpen(false)} />}
      <LoadingToast />
      <Toast />
    </div>
  );
}

/** 空状态(§67):无大插画,一句话一个按钮。 */
function EmptyState() {
  const setImportOpen = useUiStore((s) => s.setImportOpen);
  return (
    <div className="flex h-full flex-col items-center justify-center gap-5">
      <div className="text-[22px] font-semibold text-[var(--text-primary)]">{t.app.name}</div>
      <div className="text-[13px] text-[var(--text-secondary)]">
        {t.empty.hint}
      </div>
      <Button kind="primary" onClick={() => setImportOpen(true)}>
        {t.empty.importButton}
      </Button>
      <div className="text-[11px] text-[var(--text-tertiary)]">{t.import.formats}</div>
    </div>
  );
}

/** 拖放态(§43):仅淡蓝 overlay。 */
function DropOverlay() {
  return (
    <div className="absolute inset-2 z-30 flex flex-col items-center justify-center rounded-[var(--radius-panel)] border-2 border-dashed border-[var(--accent)] bg-[color-mix(in_srgb,var(--accent)_8%,transparent)]">
      <div className="text-[15px] font-medium text-[var(--accent)]">{t.empty.dropHere}</div>
      <div className="mt-1 text-[12px] text-[var(--text-secondary)]">{t.import.formats} · 电化学 .cex / CV · EIS</div>
    </div>
  );
}
