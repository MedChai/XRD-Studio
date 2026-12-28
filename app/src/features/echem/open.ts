/** 电化学数据的统一入口:按文件类型分给蓝电 / 辰华会话,需要时弹出「添加到样品」。
 *
 *  .cex 直接走蓝电;.txt/.csv 先由引擎读文件头识别,认出 CV/EIS 才算电化学数据,
 *  其余(XRD 文本谱图等)仍交给 XRD 导入。 */
import type { InboxReturn } from "../../types/hub";
import { engineCommand } from "../../services/engine";
import { useAnalysisStore, useSelectionStore, useUiStore } from "../../stores";
import { withLoadingToast } from "../../stores/loadingToast";
import { openCexFiles, useCexSession } from "./cex/session";
import { errorText } from "./chi/model";
import { openChiFiles, useChiSession } from "./chi/session";
import { cexArchiveItem, chiArchiveItem, useEcArchive, type EcArchiveItem } from "./EcArchiveDialog";
import { lastEcDir, rememberEcFiles } from "./recent";

export const EC_EXTENSIONS = ["cex", "txt", "csv"];
const isCex = (path: string) => /\.cex$/i.test(path);
const isText = (path: string) => /\.(txt|csv)$/i.test(path);
const isXrdPkg = (path: string) => /\.xrdpkg$/i.test(path);

/** 记录从总样品库以 GITT 角色打开的文件路径，供单文件工作区显示「打开 GITT 分析」快捷入口。 */
const gittHintPaths = new Set<string>();
function normHintPath(path: string): string {
  return path.replace(/\\/g, "/").toLowerCase();
}
export function markGittHintPath(path: string) {
  gittHintPaths.add(normHintPath(path));
}
export function isGittHintPath(path: string | null | undefined): boolean {
  if (!path) return false;
  return gittHintPaths.has(normHintPath(path));
}

function hubReturnLabel(sampleName?: string | null): string {
  return sampleName ? `返回样品 · ${sampleName}` : "返回总样品库";
}

function ecReturnLabel(scopeName?: string | null): string {
  return scopeName ? `返回性能总览 · ${scopeName}` : "返回性能总览";
}

function recordHubOrigin(sampleId?: number | null, sampleName?: string | null, inbox?: InboxReturn) {
  const sel = useSelectionStore.getState();
  if (sel.activeWorkspace !== "hub") return;
  sel.setWorkspaceReturnContext?.({
    fromWorkspace: "hub",
    label: inbox?.label ?? hubReturnLabel(sampleName ?? null),
    sampleId: sampleId ?? null,
    hubTab: inbox ? "inbox" : "archive", ...(inbox ? { inbox } : {}),
  });
}

function recordEcOrXrdOrigin(target?: { rootId?: number | null; scopeKey?: string; scopeName?: string }) {
  const sel = useSelectionStore.getState();
  if (sel.activeWorkspace === "ec") {
    const scopeName = target?.scopeName ?? (sel.overviewTarget?.scopeName || "");
    const ecSubView = sel.ecDocKind ?? "overview";
    const label = ecSubView === "overview"
      ? ecReturnLabel(scopeName)
      : ecSubView === "chi"
        ? "返回辰华分析"
        : "返回蓝电分析";
    sel.setWorkspaceReturnContext?.({
      fromWorkspace: "ec",
      label,
      rootId: target?.rootId ?? sel.overviewTarget?.rootId ?? null,
      scopeKey: target?.scopeKey ?? sel.overviewTarget?.scopeKey ?? "",
      ecSubView,
    });
  } else if (sel.activeWorkspace === "xrd") {
    sel.setWorkspaceReturnContext?.({
      fromWorkspace: "xrd",
      label: sel.xrdCompareActive ? "返回 XRD 对比" : "返回 XRD",
    });
  }
}

/** 按 workspaceReturnContext 一键切回来源工作区并清除返回上下文。 */
export function returnFromWorkspace(): boolean {
  const sel = useSelectionStore.getState();
  const ctx = sel.workspaceReturnContext;
  if (!ctx) return false;
  sel.clearWorkspaceReturnContext?.();
  if (ctx.fromWorkspace === "hub") {
    sel.selectHub();
    void import("../hub/store").then(({ useHubStore }) => {
      const hs = useHubStore.getState();
      // 通过返回入口重新进入 Hub 时，单次「仅看新加入」意图必须复位，避免收件箱卡在旧筛选。
      if (hs.inboxOnlyNew && !ctx.inbox) hs.setInboxOnlyNew(false);
      // 绝不回滚用户在其他页面主动更改过的共享范围，只恢复原页签与定位上下文
      if (ctx.hubTab === "overview") {
        const savedSnap = hs.newDataSnapshot;
        hs.openOverview({
          entry: ctx.newDataPreview ? "archive" : "hub",
          newDataPreview: ctx.newDataPreview,
          newDataReturnTab: savedSnap?.returnTab,
          focusFileId: ctx.focusFileId ?? null,
        });
      } else if (ctx.hubTab === "inbox") {
        if (ctx.inbox) {
          hs.exitMagnet();
          const saved = ctx.inbox;
          if (hs.inboxPool !== saved.pool || hs.inboxState !== saved.state || hs.inboxOnlyNew !== saved.onlyNew || hs.viewTab !== "inbox") {
            hs.openInbox(saved.pool, saved.state, { onlyNew: saved.onlyNew });
          }
          useHubStore.setState({ inboxReturn: saved });
        } else hs.setViewTab("inbox");
      } else if (ctx.sampleId != null) {
        hs.openSample(ctx.sampleId);
      } else {
        hs.setViewTab("archive");
      }
    });
    return true;
  }
  if (ctx.fromWorkspace === "ec") {
    useUiStore.getState().setLibraryView("cex");
    if (ctx.ecSubView === "overview" || !ctx.ecSubView) {
      sel.selectOverview();
    } else {
      showEcWorkspace();
    }
    return true;
  }
  if (ctx.fromWorkspace === "xrd") {
    showXrdWorkspace();
    return true;
  }
  return false;
}

export async function ecCommand<T>(name: string, payload: Record<string, unknown> = {}): Promise<T> {
  const response = await engineCommand<T>(`ec.${name}`, payload);
  if (!response.ok) throw new Error(response.error || "操作失败");
  return response.data;
}

function toast(message: string) {
  useUiStore.getState().showToast("error", message);
}

/** 打开一批电化学文件。传 archiveSampleId(可为 null)表示打开后接着「添加到样品」。 */
export async function openEcFiles(paths: string[], archiveSampleId?: number | null) {
  if (!paths.length) return;
  // 无论从对话框、拖放还是文件夹视图进来,都把所在目录记成下次的默认位置
  rememberEcFiles(paths);
  const cexIds = await openCexFiles(paths.filter(isCex));
  const chiIds = await openChiFiles(paths.filter((path) => !isCex(path)));
  if (archiveSampleId === undefined || !(cexIds.length || chiIds.length)) return;
  const cexDocs = useCexSession.getState().documents;
  const chiDocs = useChiSession.getState().documents;
  const items: EcArchiveItem[] = [
    ...cexDocs.filter((doc) => cexIds.includes(doc.id) && doc.cellId == null).map(cexArchiveItem),
    ...chiDocs.filter((doc) => chiIds.includes(doc.id) && doc.chiId == null).map(chiArchiveItem),
  ];
  if (!items.length) {
    useUiStore.getState().showToast("success", "所选文件已在库中");
    return;
  }
  if (useSelectionStore.getState().cexActive) useEcArchive.getState().open({ items, sampleId: archiveSampleId });
}

export async function openComparedFiles(files: readonly { path: string; kind: string; digest?: string }[], origin?: { sampleId: number; sampleName: string }) {
  const unique = new Map(files.filter(f => f.path).map(f => [f.digest || normHintPath(f.path), f]));
  const rows = [...unique.values()];
  if (!rows.length || new Set(rows.map(r => r.kind)).size !== 1) return toast((await import("../../i18n")).t.hubActions.comparing);
  if (rows.length > 64) return toast((await import("../../i18n")).t.hubActions.compareLimit);
  if (origin) recordHubOrigin(origin.sampleId, origin.sampleName);
  const paths = rows.map(r => r.path);
  rememberEcFiles(paths);
  const cex = rows[0].kind === "cex";
  const openedIds = [...new Set(await (cex ? openCexFiles(paths) : openChiFiles(paths)))];
  if (openedIds.length > 0 && openedIds.length < rows.length) {
    toast((await import("../../i18n")).t.hubActions.partial(rows.length - openedIds.length));
  }
  if (openedIds.length >= 2) {
    if (cex) useCexSession.getState().compare(openedIds);
    else useChiSession.getState().compare(openedIds);
  }
}

export async function chooseEcFiles(sampleId?: number) {
  if (!("__TAURI_INTERNALS__" in window)) {
    toast("请在 Windows 桌面版打开电化学数据");
    return;
  }
  try {
    const { open } = await import("@tauri-apps/plugin-dialog");
    const paths = await open({
      multiple: true,
      directory: false,
      defaultPath: lastEcDir() ?? undefined,
      title: sampleId != null ? "选择要添加到样品的电化学数据" : "打开电化学数据",
      filters: [
        { name: "电化学数据（蓝电 CEX、辰华 TXT/CSV）", extensions: EC_EXTENSIONS },
        { name: "蓝电 CEX", extensions: ["cex"] },
        { name: "辰华 CV/EIS", extensions: ["txt", "csv"] },
      ],
    });
    if (paths) await openEcFiles(typeof paths === "string" ? [paths] : paths, sampleId);
  } catch (error) {
    toast(errorText(error));
  }
}

/** 拖放分流:归档包打开导入预览、蓝电与辰华 CV/EIS 打开为电化学数据,其余交给 XRD 导入。 */
export async function routeDroppedPaths(paths: string[]) {
  const pkgs = paths.filter(isXrdPkg);
  if (pkgs.length > 0) {
    useUiStore.getState().setTransferDialog({ mode: "import", path: pkgs[0] });
  }
  const nonPkg = paths.filter((path) => !isXrdPkg(path));
  const rest = nonPkg.filter((path) => !isCex(path));
  let chi: string[] = [];
  let other = rest;
  if (rest.some(isText)) {
    try {
      const { items } = await withLoadingToast(
        "正在识别拖放文件类型…",
        `${rest.length} 个文件`,
        () => ecCommand<{ items: { path: string; kind: string }[] }>("classify", { paths: rest }),
      );
      const kinds = new Map(items.map((item) => [item.path, item.kind]));
      chi = rest.filter((path) => kinds.get(path) === "CV" || kinds.get(path) === "EIS");
      other = rest.filter((path) => !chi.includes(path));
    } catch {
      // 识别失败时按原行为当作 XRD 文件处理
    }
  }
  const ec = [...nonPkg.filter(isCex), ...chi];
  if (ec.length) await openEcFiles(ec);
  if (other.length) useUiStore.getState().setPendingDropPaths(other);
}

/** 进入电化学工作区:回到上次看的文档;都没开过就显示空工作区。 */
export function showEcWorkspace() {
  useUiStore.getState().setLibraryView("cex");
  const selection = useSelectionStore.getState();
  const cex = useCexSession.getState();
  const chi = useChiSession.getState();
  if (selection.ecDocKind === "overview") selection.selectOverview();
  else if (selection.ecDocKind === "chi" && (chi.comparing || chi.active)) {
    if (chi.comparing && chi.documents.length) chi.compare();
    else if (chi.active) chi.select(chi.active);
    else selection.selectChi();
  } else if (cex.comparing && cex.documents.length) cex.compare();
  else if (cex.active) cex.select(cex.active);
  else if (chi.active) chi.select(chi.active);
  else selection.selectCex();
}

/** 回到 XRD 工作区:保留上次停留的 XRD 子视图(单谱分析或叠加对比)。 */
export function showXrdWorkspace() {
  useUiStore.getState().setLibraryView("samples");
  const selection = useSelectionStore.getState();
  if (selection.xrdCompareActive) {
    selection.selectXrdCompare();
    return;
  }
  selection.selectDataset(null, useAnalysisStore.getState().loadedDatasetId);
}

/** 进入 XRD 单谱分析视图:恢复上次打开的数据集(没开过则回到空状态)。 */
export function showXrdSingleWorkspace() {
  useUiStore.getState().setLibraryView("samples");
  useSelectionStore
    .getState()
    .selectDataset(null, useAnalysisStore.getState().loadedDatasetId);
}

/** 进入 XRD 叠加/堆叠对比专业配置工作区。 */
export function showXrdCompareWorkspace() {
  useUiStore.getState().setLibraryView("samples");
  useSelectionStore.getState().selectXrdCompare();
}

/** 精准携带所选 XRD 谱图进入叠加/堆叠对比工作区（空对比组绝不混入未选单谱）。 */
export async function openXrdCompareWithSelection(
  datasetIds: number[],
  mode?: "replace" | "append",
) {
  const { useXrdCompareStore } = await import("../compare/xrdCompareStore");
  const result = await useXrdCompareStore.getState().openWithSelectedDatasets(datasetIds, mode);
  if (result.status === "ok") {
    showXrdCompareWorkspace();
  }
  return result;
}

/** 进入总样品库工作区。 */
export function showHubWorkspace() {
  useSelectionStore.getState().selectHub();
}

/** 从总样品库直跳 XRD 页面并加载指定谱图。 */
export function jumpToXrdDataset(datasetId: number, opts?: { inbox?: InboxReturn; sampleId?: number | null; sampleName?: string | null }) {
  recordHubOrigin(opts?.sampleId, opts?.sampleName, opts?.inbox);
  useUiStore.getState().setLibraryView("samples");
  useSelectionStore.getState().selectDataset(null, datasetId);
  void useAnalysisStore.getState().loadDataset(datasetId);
}

/** 从总样品库打开 XRD 谱图（带明确返回上下文）。 */
export function openXrdFromHub(datasetId: number, opts?: { sampleId?: number | null; sampleName?: string | null }) {
  jumpToXrdDataset(datasetId, opts);
}

/** 从总样品库直跳电化学页面并打开指定文件。 */
export async function jumpToEcFile(opts: {
  inbox?: InboxReturn;
  path: string | null | undefined;
  kind: "cex" | "CV" | "EIS";
  role?: string;
  sampleId?: number | null;
  sampleName?: string | null;
}) {
  if (!opts.path) {
    toast("原文件当前离线，仅可查看保存的摘要快照");
    return;
  }
  recordHubOrigin(opts.sampleId, opts.sampleName, opts.inbox);
  if (opts.role === "gitt" || /gitt/i.test(opts.path)) {
    markGittHintPath(opts.path);
  }
  useUiStore.getState().setLibraryView("cex");
  if (opts.kind === "cex") {
    useSelectionStore.getState().selectCex();
    await openCexFiles([opts.path]);
  } else {
    useSelectionStore.getState().selectChi();
    await openChiFiles([opts.path]);
  }
}

/** 从总样品库打开电化学文件（带明确返回上下文）。 */
export function openEcFromHub(opts: {
  path: string | null | undefined;
  kind: "cex" | "CV" | "EIS";
  role?: string;
  sampleId?: number | null;
  sampleName?: string | null;
}) {
  return jumpToEcFile(opts);
}

/** 直跳总样品库的收件箱分拣页（透传来源监控目录与多选子目录范围，并记录返回上下文）。 */
export function jumpToHubInbox(
  pool: "ec" | "xrd" = "ec",
  opts?: {
    rootId?: number | null;
    scopeKey?: string;
    scopeName?: string;
    scopeKeys?: string[];
    directKeys?: string[];
  },
) {
  recordEcOrXrdOrigin(opts);
  useSelectionStore.getState().selectHub();
  void import("../hub/store").then(({ useHubStore }) => {
    useHubStore.getState().openInbox(pool, "pending", {
      rootId: opts?.rootId,
      scopeKey: opts?.scopeKey,
      scopeKeys: opts?.scopeKeys,
      directKeys: opts?.directKeys,
    });
  });
}

/** 直跳总样品库的指定样品详情页。 */
export function jumpToHubSample(sampleId: number) {
  recordEcOrXrdOrigin();
  useSelectionStore.getState().selectHub();
  void import("../hub/store").then(({ useHubStore }) => {
    useHubStore.getState().openSample(sampleId);
  });
}
