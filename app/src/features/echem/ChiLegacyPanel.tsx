/** 0.4.5 导入时未指定样品的辰华数据(chi.legacy)。
 *
 *  新版的电化学数据都挂在样品下:这里把旧数据添加到样品,或永久删除。
 *  它们没有样品,进不了按层级列出的回收站,所以删除用内联二次确认。 */
import { useEffect, useState } from "react";
import { Activity } from "lucide-react";
import { Button } from "../../components/controls";
import { useSelectionStore, useUiStore } from "../../stores";
import { chiCommand, errorText, isDesktop, type ChiLegacyItem } from "./chi/model";
import { legacyArchiveItem, useEcArchive } from "./EcArchiveDialog";

export function ChiLegacyPanel() {
  const revision = useEcArchive((s) => s.revision);
  const sampleId = useSelectionStore((s) => s.sampleId);
  const [items, setItems] = useState<ChiLegacyItem[]>([]);
  const [reload, setReload] = useState(0);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!isDesktop) return;
    let live = true;
    void chiCommand<{ items: ChiLegacyItem[] }>("legacy").then(
      (result) => { if (live) setItems(result.items); },
      (error: unknown) => { if (live) useUiStore.getState().showToast("error", errorText(error)); },
    );
    return () => { live = false; };
  }, [revision, reload]);

  if (!items.length) return null;

  const archive = (rows: ChiLegacyItem[]) =>
    useEcArchive.getState().open({ items: rows.map(legacyArchiveItem), sampleId });

  async function remove() {
    if (!confirming) {
      setConfirming(true);
      return;
    }
    setBusy(true);
    try {
      await chiCommand("legacy_delete", { ids: items.map((item) => item.id) });
      useUiStore.getState().showToast("success", `已删除 ${items.length} 项旧版工作站数据`);
      setConfirming(false);
      setReload((value) => value + 1);
    } catch (error) {
      useUiStore.getState().showToast("error", errorText(error));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section aria-label="旧版工作站数据"
      className="mt-4 w-[min(100%,32rem)] rounded-[var(--radius-panel)] border border-[var(--divider)] bg-[var(--bg-panel)] p-3 text-left text-[12px] text-[var(--text-primary)]">
      <h3 className="text-[13px] font-semibold">旧版工作站数据 · {items.length} 项</h3>
      <p className="mt-1 text-[var(--text-secondary)]">
        旧版本导入时没有指定样品。添加到样品后会出现在实验树里，拟合结果随之保留。
      </p>
      <ul className="my-2 max-h-48 space-y-0.5 overflow-y-auto">
        {items.map((item) => (
          <li key={item.id} className="flex items-center gap-2 rounded px-1 py-0.5 hover:bg-[var(--hover)]">
            <Activity size={12} className="shrink-0 text-[var(--text-secondary)]" />
            <span className="w-8 shrink-0 font-medium">{item.kind}</span>
            <span className="min-w-0 flex-1 truncate" title={item.path}>{item.name}</span>
            {item.fitted && <span className="shrink-0 text-[11px] text-[var(--text-tertiary)]">已拟合</span>}
            <Button kind="ghost" disabled={busy} onClick={() => archive([item])}>添加到样品</Button>
          </li>
        ))}
      </ul>
      <div className="flex justify-end gap-2">
        <Button kind="ghost" disabled={busy} onClick={() => void remove()}>
          {confirming ? `确认永久删除 ${items.length} 项？` : "全部删除"}
        </Button>
        <Button kind="primary" disabled={busy} onClick={() => archive(items)}>全部添加到样品</Button>
      </div>
    </section>
  );
}
