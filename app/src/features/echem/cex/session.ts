/** 蓝电 CEX 文档会话。与辰华 session 并列,共用一个电化学工作区:
 *  选中哪类文档由 selection.ecDocKind 决定。归档统一走 EcArchiveDialog。 */
import { create } from "zustand";
import { rememberDocument } from "../tabs";
import { invalidateCexCache } from "./cache";
import { useProjectStore, useSelectionStore, useUiStore } from "../../../stores";
import { beginLoadingToast } from "../../../stores/loadingToast";
import { useChiSession } from "../chi/session";
import { cexCommand, errorText, type CexDocument } from "./model";

interface CexSession {
  documents: CexDocument[];
  active: string | null;
  comparing: boolean;
  compareIds: string[] | null;
  compareSeq: number;
  pending: number;
  select: (id: string) => void;
  update: (doc: CexDocument) => void;
  compare: (ids?: string[]) => void;
  close: (id: string) => void;
}

export const useCexSession = create<CexSession>((set, get) => ({
  documents: [],
  active: null,
  comparing: false,
  compareIds: null,
  compareSeq: 0,
  pending: 0,
  select: (id) => {
    latestOpen++;
    const doc = get().documents.find((item) => item.id === id);
    if (doc) {
      set({ active: id, comparing: false });
      useSelectionStore.getState().selectCex(doc.sampleId, doc.cellId);
    }
  },
  update: (doc) => {
    const prev = get().documents.find((item) => item.id === doc.id);
    set((state) => ({
      documents: state.documents.map((item) => item.id === doc.id ? doc : item),
    }));
    if (prev && prev.massMg !== doc.massMg) {
      notifyCexMassUpdated();
    }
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
    useSelectionStore.getState().selectCex();
  },
  close: (id) => {
    const state = get();
    const documents = state.documents.filter((doc) => doc.id !== id);
    set((curr) => ({
      documents,
      compareIds: curr.compareIds ? curr.compareIds.filter((item) => item !== id) : null,
    }));
    if (state.active === id) {
      const next = documents[documents.length - 1];
      const selection = useSelectionStore.getState();
      if (!selection.cexActive || selection.ecDocKind !== "cex") {
        // 正在看辰华文档或不在工作区:只换掉蓝电这一侧的「当前」,不抢视图
        set({ active: next?.id ?? null, comparing: state.comparing && documents.length > 0 });
      } else if (next && !state.comparing) {
        get().select(next.id);
      } else {
        set({ active: next?.id ?? null, comparing: state.comparing && documents.length > 0 });
        const chi = useChiSession.getState();
        if (!documents.length && chi.active) chi.select(chi.active);
        else selection.selectCex();
      }
    }
    release(id);
  },
}));

function toast(message: string) {
  useUiStore.getState().showToast("error", message);
}

function remember(doc: CexDocument) {
  const state = useCexSession.getState();
  const { documents, active, replacedId } = rememberDocument(state.documents, state.active, doc);
  useCexSession.setState({ documents, active });
  if (replacedId) release(replacedId);
}

function release(id: string) {
  invalidateCexCache(id);
  void cexCommand("close", { id }).catch(() => {});
}

let latestOpen = 0;

/** 活性物质质量写回成功后通知总样品库与性能总览刷新摘要标记。 */
export function notifyCexMassUpdated() {
  try {
    useSelectionStore.getState().bumpHubRevision?.();
  } catch {
    /* headless fallback */
  }
  try {
    void import("../overview/store").then(({ useOverviewStore }) => {
      const st = useOverviewStore.getState();
      if (st.target) {
        useOverviewStore.setState({ stale: true });
        void st.loadHubContext(st.target);
        void st.loadUnlinkedCount(st.target);
      }
    });
  } catch {
    /* headless fallback */
  }
  try {
    void import("../../hub/store").then(({ useHubStore }) => {
      if (useHubStore.getState().loaded) {
        void useHubStore.getState().loadHub();
      }
    });
  } catch {
    /* headless fallback */
  }
}

/** 从磁盘打开 CEX(文件夹视图、拖放、打开对话框)。返回已打开的文档 id。 */
export async function openCexFiles(paths: string[]): Promise<string[]> {
  if (!paths.length) return [];
  const uniquePaths = [...new Set(paths)];
  const total = uniquePaths.length;
  const firstName = uniquePaths[0].split(/[\\/]/).pop() ?? uniquePaths[0];
  const loading = beginLoadingToast(
    total > 1 ? `正在打开并解析对比文件 1/${total}…` : `正在打开并解析 ${firstName}…`,
    total > 1 ? firstName : "正在读取蓝电 CEX 曲线与工步数据",
  );
  const request = ++latestOpen;
  useSelectionStore.getState().selectCex();
  useCexSession.setState((state) => ({ pending: state.pending + 1, comparing: false }));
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
        const doc = await cexCommand<CexDocument>("open", { path });
        remember(doc);
        opened.push(doc.id);
        const selection = useSelectionStore.getState();
        if (opened.length === 1 && request === latestOpen && selection.cexActive && selection.ecDocKind === "cex") {
          useCexSession.getState().select(doc.id);
        }
      } catch (error) {
        failures.push(fileName + " · " + errorText(error));
      }
    }
    if (failures.length) toast(failures.join("\n"));
  } finally {
    loading.finish();
    useCexSession.setState((state) => ({ pending: state.pending - 1 }));
  }
  return opened;
}

export async function openArchivedCex(sampleId: number, cellId: number) {
  const request = ++latestOpen;
  const sample = useProjectStore.getState().samples.find((row) => row.id === sampleId);
  if (sample) useProjectStore.getState().setCurrentProject(sample.project_id);
  useSelectionStore.getState().selectCex(sampleId, cellId);
  const known = useCexSession.getState().documents.find((doc) => doc.cellId === cellId);
  if (known) {
    useCexSession.getState().select(known.id);
    return;
  }
  const loading = beginLoadingToast(
    "正在打开已归档的蓝电文件…",
    sample ? `样品：${sample.name}` : "正在读取库内 CEX 副本",
  );
  useCexSession.setState((state) => ({ pending: state.pending + 1, comparing: false }));
  try {
    const doc = await cexCommand<CexDocument>("open", { cell_id: cellId });
    remember(doc);
    const selection = useSelectionStore.getState();
    if (request === latestOpen && selection.cexActive && selection.cellId === cellId) {
      useCexSession.getState().select(doc.id);
    }
  } catch (error) {
    toast(errorText(error));
  } finally {
    loading.finish();
    useCexSession.setState((state) => ({ pending: state.pending - 1 }));
  }
}
