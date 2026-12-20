/** 电化学数据的统一入口:按文件类型分给蓝电 / 辰华会话,需要时弹出「添加到样品」。
 *
 *  .cex 直接走蓝电;.txt/.csv 先由引擎读文件头识别,认出 CV/EIS 才算电化学数据,
 *  其余(XRD 文本谱图等)仍交给 XRD 导入。 */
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
