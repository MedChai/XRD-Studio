/** 电化学数据「添加到样品」:蓝电 CEX 与辰华 CV/EIS 共用一个对话框,统一走 ec.archive。
 *
 *  归档项四种来源:已打开的 CEX 文档、已打开的 CHI 文档、磁盘文件(文件夹视图批量添加,
 *  不开标签页)、旧版未归档的 CHI 记录。引擎按输入顺序返回 index,这里映射回每一项。 */
import { useState } from "react";
import { create } from "zustand";
import { Activity, BatteryCharging } from "lucide-react";
import { Button } from "../../components/controls";
import { engineCommand } from "../../services/engine";
import { useEcLibraryStore, useProjectStore, useUiStore } from "../../stores";
import { CexDialog } from "./cex/CexDialogs";
import type { CexDocument } from "./cex/model";
import { openArchivedCex, useCexSession } from "./cex/session";
import type { ChiFile, ChiLegacyItem } from "./chi/model";
import { openArchivedChi, useChiSession } from "./chi/session";

export type EcKind = "cex" | "CV" | "EIS";
export type EcArchiveSource =
  | { cex_doc: string }
  | { chi_doc: string }
  | { path: string }
  | { legacy_id: number };

export interface EcArchiveItem {
  key: string;
  kind: EcKind;
  filename: string;
  defaultName: string;
  source: EcArchiveSource;
}

interface ArchivedRow {
  index: number;
  name: string;
  sampleId: number;
  sample: string;
  project: string;
  cellId?: number;
  chiId?: number;
}

interface EngineArchiveResult {
  imported: ArchivedRow[];
  duplicates: ArchivedRow[];
  failures: { index: number; reason: string }[];
}

type Keyed<T> = T & { key: string };
export interface EcArchiveOutcome {
  imported: Keyed<ArchivedRow>[];
  duplicates: Keyed<ArchivedRow>[];
  failures: Keyed<{ reason: string }>[];
}

interface ArchiveRequest {
  items: EcArchiveItem[];
  sampleId: number | null;
}

interface EcArchiveState {
  request: ArchiveRequest | null;
  /** 每次有数据归档成功 +1。文件夹视图据此刷新「已归档」标记 */
  revision: number;
  open: (request: ArchiveRequest) => void;
  close: () => void;
}

export const useEcArchive = create<EcArchiveState>((set) => ({
  request: null,
  revision: 0,
  open: (request) => { if (request.items.length) set({ request }); },
  close: () => set({ request: null }),
}));

const stem = (filename: string) => filename.replace(/\.[^.\\/]+$/, "");

export function cexArchiveItem(doc: CexDocument): EcArchiveItem {
  return { key: "cex:" + doc.id, kind: "cex", filename: doc.filename, defaultName: stem(doc.filename), source: { cex_doc: doc.id } };
}

export function chiArchiveItem(doc: ChiFile): EcArchiveItem {
  return { key: "chi:" + doc.id, kind: doc.kind, filename: doc.filename, defaultName: doc.name, source: { chi_doc: doc.id } };
}

export function pathArchiveItem(path: string, name: string, kind: EcKind): EcArchiveItem {
  return { key: "path:" + path, kind, filename: name, defaultName: stem(name), source: { path } };
}

export function legacyArchiveItem(row: ChiLegacyItem): EcArchiveItem {
  const filename = row.path.split(/[\\/]/).pop() || row.name;
  return { key: "legacy:" + row.id, kind: row.kind, filename, defaultName: row.name, source: { legacy_id: row.id } };
}

export async function archiveEc(
  items: EcArchiveItem[], sampleId: number, names: Record<string, string>,
): Promise<EcArchiveOutcome> {
  const response = await engineCommand<EngineArchiveResult>("ec.archive", {
    sample_id: sampleId,
    items: items.map((item) => ({ ...item.source, name: names[item.key] ?? item.defaultName })),
  });
  if (!response.ok) throw new Error(response.error || "归档失败");
  const keyed = <T extends { index: number }>(rows: T[]) =>
    rows.filter((row) => items[row.index]).map((row) => ({ ...row, key: items[row.index].key }));
  const outcome: EcArchiveOutcome = {
    imported: keyed(response.data.imported),
    duplicates: keyed(response.data.duplicates),
    failures: keyed(response.data.failures),
  };
  if (outcome.imported.length) {
    const byKey = new Map(items.map((item) => [item.key, item]));
    const cexLinks = new Map<string, ArchivedRow>();
    for (const row of outcome.imported) {
      const source = byKey.get(row.key)?.source;
      if (!source) continue;
      if ("cex_doc" in source) cexLinks.set(source.cex_doc, row);
      else if ("chi_doc" in source && row.chiId != null) {
        useChiSession.getState().link(source.chi_doc, { ...row, chiId: row.chiId });
      }
    }
    if (cexLinks.size) {
      useCexSession.setState((state) => ({
        documents: state.documents.map((doc) => {
          const link = cexLinks.get(doc.id);
          return link && link.cellId != null
            ? { ...doc, cellId: link.cellId, sampleId: link.sampleId, name: link.name } : doc;
        }),
      }));
    }
    const sample = useProjectStore.getState().samples.find((row) => row.id === sampleId);
    if (sample) useProjectStore.getState().setCurrentProject(sample.project_id);
    useEcLibraryStore.getState().invalidate();
    useEcArchive.setState((state) => ({ revision: state.revision + 1 }));
    await useProjectStore.getState().load();
    // 当前正显示的文档刚被归档 → 重新选中,让实验树高亮到它所在的样品
    const first = byKey.get(outcome.imported[0].key)?.source;
    if (first && "cex_doc" in first && useCexSession.getState().active === first.cex_doc) {
      useCexSession.getState().select(first.cex_doc);
    } else if (first && "chi_doc" in first && useChiSession.getState().active === first.chi_doc) {
      useChiSession.getState().select(first.chi_doc);
    }
  }
  return outcome;
}

const KIND_ICON = { cex: BatteryCharging, CV: Activity, EIS: Activity } as const;

export function EcArchiveDialog() {
  const request = useEcArchive((s) => s.request);
  const close = useEcArchive((s) => s.close);
  if (!request) return null;
  return <ArchiveForm key={request.items.map((item) => item.key).join("|") + ":" + request.sampleId}
    items={request.items} initialSampleId={request.sampleId} onClose={close} />;
}

function ArchiveForm({ items, initialSampleId, onClose }: {
  items: EcArchiveItem[]; initialSampleId: number | null; onClose: () => void;
}) {
  const projects = useProjectStore((s) => s.projects);
  const samples = useProjectStore((s) => s.samples);
  const currentProject = useProjectStore((s) => s.currentProjectId);
  const notify = useUiStore((s) => s.showToast);
  const [project, setProject] = useState<number | null>(
    samples.find((sample) => sample.id === initialSampleId)?.project_id ?? currentProject,
  );
  const [sample, setSample] = useState<number | null>(initialSampleId);
  const available = samples.filter((row) => row.project_id === project);
  const [names, setNames] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [outcome, setOutcome] = useState<EcArchiveOutcome | null>(null);
  const pending = outcome ? items.filter((item) => outcome.failures.some((failure) => failure.key === item.key)) : items;
  const nameFor = (item: EcArchiveItem) => names[item.key] ?? item.defaultName;
  const canSubmit = available.some((row) => row.id === sample) && pending.length > 0
    && pending.every((item) => !!nameFor(item).trim());

  async function submit() {
    if (busy || sample == null || !canSubmit) return;
    setBusy(true);
    setError("");
    try {
      const result = await archiveEc(pending, sample, Object.fromEntries(pending.map((item) => [item.key, nameFor(item)])));
      const [first] = result.imported;
      if (first) {
        const detail = result.imported.length === 1 ? first.name : `${result.imported.length} 项电化学数据`;
        notify("success", `已将 ${detail} 添加到 ${first.sample}`);
      }
      const duplicates = [...(outcome?.duplicates ?? []), ...result.duplicates];
      if (duplicates.length || result.failures.length) setOutcome({ ...result, duplicates });
      else onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  const description = items.length === 1 ? items[0].filename : `${items.length} 项电化学数据`;
  return (
    <CexDialog title="添加到样品" description={description} onClose={onClose} busy={busy}>
      <div className="my-4 grid grid-cols-2 gap-3">
        <label className="flex min-w-0 flex-col gap-1 text-[12px]">
          项目
          <select className="cex-input" value={project ?? ""} disabled={busy || !pending.length}
            onChange={(event) => {
              setProject(event.target.value ? Number(event.target.value) : null);
              setSample(null);
            }}>
            <option value="">选择项目</option>
            {projects.map((row) => <option key={row.id} value={row.id}>{row.name}</option>)}
          </select>
        </label>
        <label className="flex min-w-0 flex-col gap-1 text-[12px]">
          样品
          <select className="cex-input" value={sample ?? ""} disabled={busy || !pending.length || !available.length}
            onChange={(event) => setSample(event.target.value ? Number(event.target.value) : null)}>
            <option value="">{available.length ? "选择样品" : "该项目暂无样品"}</option>
            {available.map((row) => <option key={row.id} value={row.id}>{row.name}</option>)}
          </select>
        </label>
      </div>
      {pending.length > 0 && (
        <div className="mb-4 max-h-72 space-y-3 overflow-y-auto pr-1">
          {pending.map((item) => {
            const failure = outcome?.failures.find((row) => row.key === item.key);
            const Icon = KIND_ICON[item.kind];
            return (
              <label key={item.key} className="flex min-w-0 flex-col gap-1 text-[12px]">
                <span className="flex min-w-0 items-center gap-1.5" title={item.filename}>
                  <Icon size={12} className="shrink-0 text-[var(--text-secondary)]" />
                  <span className="shrink-0 font-medium">{item.kind === "cex" ? "蓝电" : item.kind}</span>
                  <span className="truncate text-[var(--text-secondary)]">
                    {items.length === 1 ? "数据名称" : item.filename}
                  </span>
                </span>
                <span className="flex items-center gap-2">
                  <input className="cex-input min-w-0 flex-1" value={nameFor(item)} disabled={busy}
                    aria-invalid={!!failure}
                    onKeyDown={(event) => { if (event.key === "Enter" && !event.nativeEvent.isComposing) void submit(); }}
                    onChange={(event) => setNames({ ...names, [item.key]: event.target.value })} />
                  {item.kind === "cex" && <span aria-hidden="true" className="text-[var(--text-secondary)]">.cex</span>}
                </span>
                {failure && <span role="alert" className="break-all text-[var(--danger)]">{failure.reason}</span>}
              </label>
            );
          })}
        </div>
      )}
      {error && <p role="alert" className="text-[12px] text-[var(--danger)]">{error}</p>}
      {!!outcome?.duplicates.length && (
        <ul className="max-h-48 space-y-2 overflow-y-auto rounded-[var(--radius-input)] border border-[var(--divider)] p-3 text-[12px]">
          {outcome.duplicates.map((row) => (
            <li key={row.key} className="flex flex-wrap items-center justify-between gap-2">
              <span className="min-w-0 break-all">
                {items.find((item) => item.key === row.key)?.filename} 已归档到 {row.project} / {row.sample}
              </span>
              <Button kind="ghost" onClick={() => {
                onClose();
                if (row.cellId != null) void openArchivedCex(row.sampleId, row.cellId);
                else if (row.chiId != null) void openArchivedChi(row.sampleId, row.chiId);
              }}>打开已有条目</Button>
            </li>
          ))}
        </ul>
      )}
      <div className="mt-4 flex justify-end gap-2">
        <Button kind="ghost" onClick={onClose} disabled={busy}>{pending.length ? "取消" : "关闭"}</Button>
        {pending.length > 0 && (
          <Button kind="primary" disabled={busy || !canSubmit} onClick={() => void submit()}>
            {busy ? "正在添加…" : "添加到样品"}
          </Button>
        )}
      </div>
    </CexDialog>
  );
}
