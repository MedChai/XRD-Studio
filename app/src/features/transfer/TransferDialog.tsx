/** 归档包（.xrdpkg）导出与导入弹窗：支持整库备份、项目/实验分享及预检合并。 */

import * as Dialog from "@radix-ui/react-dialog";
import { Archive, FolderOpen, Upload } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button } from "../../components/controls";
import { t } from "../../i18n";
import { engineCommand, revealPath } from "../../services/engine";
import {
  useAnalysisStore,
  useEcLibraryStore,
  useProjectStore,
  useSelectionStore,
  useSyncStore,
  useUiStore,
} from "../../stores";
import type {
  TransferDuplicatePolicy,
  TransferImportMode,
  TransferInspectResult,
  TransferTaskStatus,
} from "../../types/engine";

const isTauri = "__TAURI_INTERNALS__" in window;

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function TransferDialog() {
  const req = useUiStore((s) => s.transferDialog);
  const setReq = useUiStore((s) => s.setTransferDialog);
  const showToast = useUiStore((s) => s.showToast);

  const [includeTrash, setIncludeTrash] = useState(false);
  const [importPath, setImportPath] = useState("");
  const [inspecting, setInspecting] = useState(false);
  const [inspected, setInspected] = useState<TransferInspectResult | null>(null);
  const [starting, setStarting] = useState(false);
  const [importMode, setImportMode] = useState<TransferImportMode>("as_new");
  const [dupPolicy, setDupPolicy] = useState<TransferDuplicatePolicy>("skip");
  const [task, setTask] = useState<TransferTaskStatus | null>(null);
  const pollRef = useRef<number | null>(null);

  useEffect(() => {
    if (!req) {
      if (pollRef.current != null) window.clearTimeout(pollRef.current);
      pollRef.current = null;
      setTask(null);
      setInspected(null);
      setImportPath("");
      return;
    }
    setIncludeTrash(false);
    setTask(null);
    setInspected(null);
    setDupPolicy("skip");
    if (req.mode === "import" && req.path) {
      setImportPath(req.path);
      void runInspect(req.path);
    } else {
      setImportPath("");
    }
  }, [req]);

  async function runInspect(path: string) {
    setInspecting(true);
    setInspected(null);
    const r = await engineCommand<TransferInspectResult>("transfer.inspect", { path })
      .finally(() => setInspecting(false));
    if (!r.ok) {
      showToast("error", r.error);
      return;
    }
    setInspected(r.data);
    setImportMode(
      r.data.conflicts.projects.length > 0 ? "as_new" : "merge",
    );
  }

  async function pickImportFile() {
    if (!isTauri) {
      showToast("error", t.transfer.needsDesktop);
      return;
    }
    const { open } = await import("@tauri-apps/plugin-dialog");
    const selected = await open({
      multiple: false,
      filters: [{ name: "XRD Studio 归档包", extensions: ["xrdpkg"] }],
    });
    if (typeof selected === "string" && selected) {
      setImportPath(selected);
      await runInspect(selected);
    }
  }

  function startPoll(taskId: string, kind: "export" | "import") {
    const tick = async () => {
      const r = await engineCommand<TransferTaskStatus>("transfer.status", { taskId });
      if (!r.ok) {
        setTask(null);
        showToast("error", r.error);
        return;
      }
      setTask(r.data);
      if (r.data.status === "queued" || r.data.status === "running") {
        pollRef.current = window.setTimeout(() => void tick(), 200);
        return;
      }
      pollRef.current = null;
      if (r.data.status === "done") {
        if (kind === "export") {
          const missing = r.data.result.missingFiles?.length ?? 0;
          if (missing) {
            showToast("error", `归档包缺少 ${missing} 个原件，请勿用它恢复整库`);
            return;
          }
          const c = r.data.result.counts ?? {};
          const total = (c.datasets ?? 0) + (c.ec_cells ?? 0) + (c.chi_datasets ?? 0);
          showToast("success", t.transfer.exportDone(total));
        } else {
          const res = r.data.result;
          showToast(
            "success",
            t.transfer.importDone(res.datasets ?? 0, res.ec_cells ?? 0, res.chi_datasets ?? 0),
          );
          if (importMode === "restore") {
            useSelectionStore.getState().selectDataset(null, null);
            useAnalysisStore.getState().clearDataset();
          }
          await useProjectStore.getState().load();
          await useProjectStore.getState().loadTrash();
          useEcLibraryStore.getState().invalidate();
          void useSyncStore.getState().refreshState();
          const curDs = useAnalysisStore.getState().loadedDatasetId;
          if (curDs != null) void useAnalysisStore.getState().loadDataset(curDs);
        }
      } else if (r.data.status === "error") {
        showToast("error", r.data.error || "操作失败");
      }
    };
    if (pollRef.current != null) window.clearTimeout(pollRef.current);
    void tick();
  }

  async function handleExport() {
    if (!req) return;
    const scope = req.scope ?? "library";
    const baseName =
      scope === "library"
        ? `XRDStudio_备份_${new Date().toISOString().slice(0, 10)}.xrdpkg`
        : `${(req.targetName ?? "export").replace(/[<>:"/\\|?*]/g, "_")}.xrdpkg`;

    let destPath = baseName;
    if (isTauri) {
      const { save } = await import("@tauri-apps/plugin-dialog");
      const chosen = await save({
        defaultPath: baseName,
        filters: [{ name: "XRD Studio 归档包", extensions: ["xrdpkg"] }],
      });
      if (!chosen) return;
      destPath = chosen;
    }

    const r = await engineCommand<{ taskId: string }>("transfer.export_start", {
      scope,
      target_ids: req.targetId != null ? [req.targetId] : [],
      include_trash: includeTrash,
      path: destPath,
    });
    if (!r.ok) {
      showToast("error", r.error);
      return;
    }
    setTask({
      taskId: r.data.taskId,
      kind: "export",
      status: "running",
      phase: "准备打包",
      done: 0,
      total: 1,
      bytesProcessed: 0,
      error: "",
      detail: "",
      result: {},
    });
    startPoll(r.data.taskId, "export");
  }

  async function handleImport() {
    if (!importPath || starting) return;
    setStarting(true);
    try {
      if (importMode === "restore" && !(await useAnalysisStore.getState().flushEdits())) {
        showToast("error", "当前分析尚未保存，已停止整库恢复");
        return;
      }
      await startImport();
    } finally {
      setStarting(false);
    }
  }

  async function startImport() {
    const r = await engineCommand<{ taskId: string }>("transfer.import_start", {
      path: importPath,
      mode: importMode,
      duplicate_policy: dupPolicy,
    });
    if (!r.ok) {
      showToast("error", r.error);
      return;
    }
    setTask({
      taskId: r.data.taskId,
      kind: "import",
      status: "running",
      phase: "准备导入",
      done: 0,
      total: 1,
      bytesProcessed: 0,
      error: "",
      detail: "",
      result: {},
    });
    startPoll(r.data.taskId, "import");
  }

  const running = starting || task?.status === "running" || task?.status === "queued";
  const pct =
    task && task.total > 0 ? Math.min(100, Math.round((task.done / task.total) * 100)) : 0;

  return (
    <Dialog.Root open={req != null} onOpenChange={(v) => !v && !running && setReq(null)}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-black/25 backdrop-blur-[2px]" />
        <Dialog.Content className="fixed left-1/2 top-1/2 z-50 flex max-h-[90vh] w-[480px] -translate-x-1/2 overflow-y-auto -translate-y-1/2 flex-col gap-4 rounded-[var(--radius-dialog)] bg-[var(--bg-panel)] p-5 shadow-[var(--shadow-dialog)]">
          <Dialog.Title className="flex items-center gap-2 text-[17px] font-semibold">
            {req?.mode === "export" ? <Archive size={17} /> : <Upload size={17} />}
            {req?.mode === "export" ? t.transfer.exportTitle : t.transfer.importTitle}
          </Dialog.Title>

          {req?.mode === "export" && (
            <div className="flex flex-col gap-3 text-[13px]">
              <div className="rounded-[var(--radius-control)] bg-[var(--bg-elevated)] px-3 py-2 text-[var(--text-secondary)]">
                {req.scope === "project"
                  ? t.transfer.scopeProject(req.targetName ?? "")
                  : req.scope === "sample"
                    ? t.transfer.scopeSample(req.targetName ?? "")
                    : t.transfer.scopeLibrary}
              </div>
              <label className="flex items-center gap-2 text-[12px] text-[var(--text-secondary)]">
                <input
                  type="checkbox"
                  checked={includeTrash}
                  disabled={running}
                  onChange={(e) => setIncludeTrash(e.target.checked)}
                />
                {t.transfer.includeTrash}
              </label>
            </div>
          )}

          {req?.mode === "import" && (
            <div className="flex flex-col gap-3 text-[13px]">
              <div className="flex items-center gap-2">
                <input
                  readOnly
                  value={importPath}
                  placeholder="请选择 .xrdpkg 归档包…"
                  className="min-w-0 flex-1 rounded-[var(--radius-input)] border border-[var(--divider)] bg-[var(--bg-elevated)] px-2.5 py-1.5 font-mono text-[11px] text-[var(--text-primary)]"
                />
                <Button disabled={running || inspecting} onClick={() => void pickImportFile()}>
                  <FolderOpen size={13} /> {t.transfer.chooseFile}
                </Button>
              </div>

              {inspecting && (
                <div className="text-[12px] text-[var(--text-tertiary)]">
                  {t.transfer.inspecting}
                </div>
              )}

              {inspected && (
                <div className="flex flex-col gap-3 rounded-[var(--radius-control)] border border-[var(--divider)] bg-[var(--bg-elevated)] p-3 text-[12px]">
                  <div className="flex flex-wrap gap-x-4 gap-y-1 text-[var(--text-secondary)]">
                    <span>项目：{inspected.manifest.counts.projects ?? 0}</span>
                    <span>实验：{inspected.manifest.counts.samples ?? 0}</span>
                    <span>XRD：{inspected.manifest.counts.datasets ?? 0}</span>
                    <span>蓝电：{inspected.manifest.counts.ec_cells ?? 0}</span>
                    <span>CHI：{inspected.manifest.counts.chi_datasets ?? 0}</span>
                    <span>数据体积：{formatBytes(inspected.manifest.blobBytes)}</span>
                  </div>
                  {(inspected.conflicts.projects.length > 0 ||
                    inspected.conflicts.duplicateXrd > 0 ||
                    inspected.conflicts.duplicateCex > 0 ||
                    inspected.conflicts.duplicateChi > 0) && (
                    <div className="rounded bg-[var(--hover)] px-2.5 py-1.5 text-[11px] text-[var(--text-secondary)]">
                      检测到已有重叠：同名/同 ID 项目 {inspected.conflicts.projects.length} 个，
                      重复 XRD {inspected.conflicts.duplicateXrd} 条，
                      蓝电 {inspected.conflicts.duplicateCex} 条，
                      CHI {inspected.conflicts.duplicateChi} 条
                    </div>
                  )}
                  <label className="flex flex-col gap-1">
                    <span className="text-[11px] text-[var(--text-tertiary)]">
                      {t.transfer.modeLabel}
                    </span>
                    <select
                      value={importMode}
                      disabled={running}
                      onChange={(e) => setImportMode(e.target.value as TransferImportMode)}
                      className="rounded-[var(--radius-input)] border border-[var(--divider)] bg-[var(--bg-panel)] px-2 py-1 text-[12px]"
                    >
                      <option value="as_new">{t.transfer.modeAsNew}</option>
                      <option value="merge">{t.transfer.modeMerge}</option>
                      {inspected.manifest.scope === "library" && (
                        <option value="restore">{t.transfer.modeRestore}</option>
                      )}
                    </select>
                  </label>
                  {importMode === "restore" && (
                    <p className="text-[var(--danger)]">
                      将替换全部本地项目和回收站，清除旧同步队列与冲突。恢复后的项目将按已选范围等待同步。
                    </p>
                  )}
                  {importMode === "merge" && (
                    <label className="flex flex-col gap-1">
                      <span className="text-[11px] text-[var(--text-tertiary)]">
                        {t.transfer.dupLabel}
                      </span>
                      <select
                        value={dupPolicy}
                        disabled={running}
                        onChange={(e) => setDupPolicy(e.target.value as TransferDuplicatePolicy)}
                        className="rounded-[var(--radius-input)] border border-[var(--divider)] bg-[var(--bg-panel)] px-2 py-1 text-[12px]"
                      >
                        <option value="skip">{t.transfer.dupSkip}</option>
                        <option value="overwrite_analysis">{t.transfer.dupOverwrite}</option>
                      </select>
                    </label>
                  )}
                </div>
              )}
            </div>
          )}

          {task && (
            <div className="flex flex-col gap-1.5 rounded-[var(--radius-control)] bg-[var(--bg-elevated)] px-3 py-2 text-[12px]">
              <div className="flex items-center justify-between text-[var(--text-secondary)]">
                <span>{task.phase || task.status}</span>
                <span className="tabular">{pct}%</span>
              </div>
              <div className="h-1.5 overflow-hidden rounded-full bg-[var(--divider)]">
                <div
                  className="h-full bg-[var(--accent)] transition-all"
                  style={{ width: `${pct}%` }}
                />
              </div>
              {task.status === "error" && (
                <div className="text-[11px] text-[var(--danger)]">{task.error}</div>
              )}
              {!!task.result.missingFiles?.length && (
                <div role="alert" className="text-[var(--danger)]">
                  缺失或损坏的原件（{task.result.missingFiles.length} 个）
                  <ul className="max-h-32 select-text overflow-y-auto break-all pl-3 text-[11px]">
                    {task.result.missingFiles.map((file, i) => <li key={i}>{file}</li>)}
                  </ul>
                </div>
              )}
              {task.result.backupPath && (
                <div className="break-all text-[11px] text-[var(--text-secondary)]">
                  恢复前自动备份
                  <div className="select-text font-mono">{task.result.backupPath}</div>
                  {isTauri && (
                    <button
                      className="text-[var(--accent)] hover:underline"
                      onClick={() => void revealPath(task.result.backupPath!)}
                    >
                      {t.transfer.revealFile}
                    </button>
                  )}
                </div>
              )}
              {task.status === "done" && task.result.path && (
                <div className="flex items-center justify-between pt-1">
                  <span className="truncate font-mono text-[11px] text-[var(--text-tertiary)]">
                    {task.result.path}
                  </span>
                  {isTauri && (
                    <button
                      className="shrink-0 text-[11px] text-[var(--accent)] hover:underline"
                      onClick={() => void revealPath(task.result.path!)}
                    >
                      {t.transfer.revealFile}
                    </button>
                  )}
                </div>
              )}
            </div>
          )}

          <div className="flex justify-end gap-2">
            {starting ? (
              <span className="text-[12px] text-[var(--text-secondary)]">正在核对归档包…</span>
            ) : running ? (
              <Button
                kind="ghost"
                onClick={() =>
                  task && void engineCommand("transfer.cancel", { taskId: task.taskId })
                }
              >
                {t.transfer.cancelTask}
              </Button>
            ) : (
              <Button kind="ghost" onClick={() => setReq(null)}>
                {t.transfer.close}
              </Button>
            )}
            {req?.mode === "export" && task?.status !== "done" && (
              <Button kind="primary" disabled={running} onClick={() => void handleExport()}>
                {t.transfer.startExport}
              </Button>
            )}
            {req?.mode === "import" && task?.status !== "done" && (
              <Button
                kind="primary"
                disabled={running || inspecting || !inspected}
                onClick={() => void handleImport()}
              >
                {t.transfer.startImport}
              </Button>
            )}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
