/** 辰华 CV/EIS 文档会话。与蓝电 session 并列,共用一个电化学工作区:
 *  选中哪类文档由 selection.ecDocKind 决定。 */
import { create } from "zustand";
import { rememberDocument } from "../tabs";
import { useEcLibraryStore, useProjectStore, useSelectionStore, useUiStore } from "../../../stores";
import { useCexSession } from "../cex/session";
import { chiCommand, errorText, type ChiFile, type ChiFit } from "./model";

interface ChiSession {
  documents: ChiFile[];
  active: string | null;
  pending: number;
  select: (id: string) => void;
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
  pending: 0,
  select: (id) => {
    latestOpen++;
    const doc = get().documents.find((item) => item.id === id);
    if (!doc) return;
    set({ active: id });
    useSelectionStore.getState().selectChi(doc.sampleId, doc.chiId);
  },
  close: (id) => {
    const state = get();
    const documents = state.documents.filter((doc) => doc.id !== id);
    set({ documents });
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
  const request = ++latestOpen;
  useSelectionStore.getState().selectChi(null, null);
  useChiSession.setState((state) => ({ pending: state.pending + 1 }));
  const opened: string[] = [];
  const failures: string[] = [];
  try {
    for (const path of new Set(paths)) {
      try {
        const doc = await chiCommand<ChiFile>("open", { path });
        remember(doc);
        opened.push(doc.id);
        const selection = useSelectionStore.getState();
        if (opened.length === 1 && request === latestOpen && selection.cexActive && selection.ecDocKind === "chi") {
          useChiSession.getState().select(doc.id);
        }
      } catch (error) {
        failures.push((path.split(/[\\/]/).pop() ?? path) + " · " + errorText(error));
      }
    }
    if (failures.length) useUiStore.getState().showToast("error", failures.join("\n"));
  } finally {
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
    useChiSession.setState((state) => ({ pending: state.pending - 1 }));
  }
}

/** 拟合写回数据库后,样品树上的「已拟合」标记需要刷新。 */
export function afterFitSaved() {
  useEcLibraryStore.getState().invalidate();
}
