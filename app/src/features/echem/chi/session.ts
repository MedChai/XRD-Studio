/** 辰华 CV/EIS 文档会话。与蓝电 session 并列,共用一个电化学工作区:
 *  选中哪类文档由 selection.ecDocKind 决定。 */
import { create } from "zustand";
import { rememberDocument, samePath } from "../tabs";
import { useEcLibraryStore, useProjectStore, useSelectionStore, useUiStore } from "../../../stores";
import { beginLoadingToast } from "../../../stores/loadingToast";
import { useCexSession } from "../cex/session";
import { chiCommand, errorText, type ChiFile, type ChiFit } from "./model";

export const MAX_CHI_SESSIONS = 64;

interface ChiSession {
  documents: ChiFile[];
  active: string | null;
  comparing: boolean;
  compareIds: string[] | null;
  compareSeq: number;
  pending: number;
  select: (id: string) => void;
  compare: (ids?: string[]) => void;
  close: (id: string) => void;
  /** 已归档记录进回收站/被彻底删除时关掉对应文档,避免重新拟合写回已删除的数据 */
  closeArchived: (chiId: number) => void;
  setFit: (id: string, fit: ChiFit) => void;
  /** ec.archive 成功后把文档关联到库里的行 */
  link: (id: string, row: { chiId: number; name: string; sampleId: number; sample: string; project: string }) => void;
}

export const useChiSession = create<ChiSession>((set, get) => ({
  documents: [],
  active: null,
  comparing: false,
  compareIds: null,
  compareSeq: 0,
  pending: 0,
  select: (id) => {
    latestOpen++;
    const doc = get().documents.find((item) => item.id === id);
    if (!doc) return;
    set({ active: id, comparing: false });
    useSelectionStore.getState().selectChi(doc.sampleId, doc.chiId);
  },
  compare: (ids) => {
    latestOpen++;
    set((state) => {
      if (ids !== undefined) {
        return {
          comparing: true,
          compareIds: [...new Set(ids)],
          compareSeq: state.compareSeq + 1,
        };
      }
      return {
        comparing: true,
        compareIds: state.compareIds,
        compareSeq: state.compareSeq,
      };
    });
    useSelectionStore.getState().selectChi();
  },
  close: (id) => {
    const state = get();
    const documents = state.documents.filter((doc) => doc.id !== id);
    set((curr) => ({
      documents,
      compareIds: curr.compareIds ? curr.compareIds.filter((item) => item !== id) : null,
      comparing: curr.comparing && documents.length > 0,
    }));
    if (state.active === id) {
      const next = documents[documents.length - 1];
      const selection = useSelectionStore.getState();
      if (next) {
        if (selection.cexActive && selection.ecDocKind === "chi") get().select(next.id);
        else set({ active: next.id });
      } else {
        set({ active: null });
        if (selection.cexActive && selection.ecDocKind === "chi") {
          const cex = useCexSession.getState();
          if (cex.active) cex.select(cex.active);
          else selection.selectChi();
        }
      }
    }
    release(id);
  },
  closeArchived: (chiId) => {
    for (const doc of get().documents.filter((item) => item.chiId === chiId)) get().close(doc.id);
  },
  setFit: (id, fit) => set((state) => ({
    documents: state.documents.map((doc) => doc.id === id && doc.kind === "EIS" ? { ...doc, fit } : doc),
  })),
  link: (id, row) => set((state) => ({
    documents: state.documents.map((doc) => doc.id === id ? {
      ...doc, chiId: row.chiId, name: row.name, sampleId: row.sampleId,
      sampleName: row.sample, projectName: row.project, archivedCount: 1,
    } : doc),
  })),
}));

function remember(doc: ChiFile) {
  const state = useChiSession.getState();
  const { documents, active, replacedId } = rememberDocument(state.documents, state.active, doc);
  useChiSession.setState({ documents, active });
  if (replacedId) release(replacedId);
}

function release(id: string) {
  void chiCommand("close", { id }).catch(() => {});
}

let latestOpen = 0;

/** 从磁盘打开 CV/EIS(文件夹视图、拖放、打开对话框)。返回已打开的文档 id。 */
export async function openChiFiles(paths: string[]): Promise<string[]> {
  if (!paths.length) return [];
  const uniquePaths = [...new Set(paths)];
  const currentDocs = useChiSession.getState().documents;
  const newCount = uniquePaths.filter(
    (path) => !currentDocs.some((doc) => samePath(doc.path, path)),
  ).length;
  if (currentDocs.length + newCount > MAX_CHI_SESSIONS) {
    useUiStore.getState().showToast(
      "error",
      `同时打开的工作站数据不能超过 ${MAX_CHI_SESSIONS} 个（当前已打开 ${currentDocs.length} 个，需新增 ${newCount} 个），请先关闭部分标签页`,
    );
    return [];
  }
  const total = uniquePaths.length;
  const firstName = uniquePaths[0].split(/[\\/]/).pop() ?? uniquePaths[0];
  const loading = beginLoadingToast(
    total > 1 ? `正在打开并解析对比文件 1/${total}…` : `正在打开并解析 ${firstName}…`,
    total > 1 ? firstName : "正在读取辰华 CV / EIS 数据",
  );
  const request = ++latestOpen;
  useSelectionStore.getState().selectChi(null, null);
  useChiSession.setState((state) => ({ pending: state.pending + 1, comparing: false }));
  const opened: string[] = [];
  const failures: string[] = [];
  try {
    for (let i = 0; i < total; i++) {
      const path = uniquePaths[i];
      const fileName = path.split(/[\\/]/).pop() ?? path;
      if (i > 0) {
        loading.update({
          title: `正在打开并解析对比文件 ${i + 1}/${total}…`,
          subtitle: fileName,
        });
      }
      try {
        const doc = await chiCommand<ChiFile>("open", { path });
        remember(doc);
        opened.push(doc.id);
        const selection = useSelectionStore.getState();
        if (opened.length === 1 && request === latestOpen && selection.cexActive && selection.ecDocKind === "chi") {
          useChiSession.getState().select(doc.id);
        }
      } catch (error) {
        failures.push(fileName + " · " + errorText(error));
      }
    }
    if (failures.length) useUiStore.getState().showToast("error", failures.join("\n"));
  } finally {
    loading.finish();
    useChiSession.setState((state) => ({ pending: state.pending - 1 }));
  }
  return opened;
}

/** 打开样品下已归档的 CV/EIS(读库内副本)。 */
export async function openArchivedChi(sampleId: number, chiId: number) {
  const request = ++latestOpen;
  const sample = useProjectStore.getState().samples.find((row) => row.id === sampleId);
  if (sample) useProjectStore.getState().setCurrentProject(sample.project_id);
  useSelectionStore.getState().selectChi(sampleId, chiId);
  const known = useChiSession.getState().documents.find((doc) => doc.chiId === chiId);
  if (known) {
    useChiSession.getState().select(known.id);
    return;
  }
  const loading = beginLoadingToast(
    "正在打开已归档的辰华文件…",
    sample ? `样品：${sample.name}` : "正在读取库内 CV / EIS 副本",
  );
  useChiSession.setState((state) => ({ pending: state.pending + 1 }));
  try {
    const doc = await chiCommand<ChiFile>("open", { chi_id: chiId });
    remember(doc);
    const selection = useSelectionStore.getState();
    if (request === latestOpen && selection.cexActive && selection.chiId === chiId) {
      useChiSession.getState().select(doc.id);
    }
  } catch (error) {
    useUiStore.getState().showToast("error", errorText(error));
  } finally {
    loading.finish();
    useChiSession.setState((state) => ({ pending: state.pending - 1 }));
  }
}

/** 拟合写回数据库后,样品树上的「已拟合」标记需要刷新。 */
export function afterFitSaved() {
  useEcLibraryStore.getState().invalidate();
}
