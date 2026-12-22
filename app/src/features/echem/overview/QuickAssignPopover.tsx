/** 性能总览就地归入 / 新建样品弹窗（支持冲突确认、去重提示与零方案新建首个方案）。 */

import { useEffect, useMemo, useState } from "react";
import * as Popover from "@radix-ui/react-popover";
import { AlertTriangle, Check, FolderPlus, Plus, Search } from "lucide-react";
import { cn } from "../../../components/cn";
import { Button } from "../../../components/controls";
import { useUiStore } from "../../../stores";
import type {
  HubIgnoreByFilesResult,
  HubLinkByFilesResult,
  HubLinkConflict,
} from "../../../types/hub";
import { useHubStore } from "../../hub/store";

export interface AssignOutcomeSummary {
  headline: string;
  details: string[];
  hasConflicts: boolean;
}

/** 纯函数：把后端归入结果转为通俗中文提示（去重 / 缺失 / 冲突 / 新归入 / 改归）。 */
export function summarizeAssignResult(
  result: HubLinkByFilesResult,
  sampleName: string,
  requestedCount?: number,
): AssignOutcomeSummary {
  const details: string[] = [];
  const totalApplied = result.linked + result.reassigned;
  if (requestedCount != null && result.dedupedCount < requestedCount) {
    details.push(`按文件内容去重后为 ${result.dedupedCount} 份`);
  }
  if (result.reassigned > 0) {
    details.push(`改归 ${result.reassigned} 份`);
  }
  if (result.skipped > 0) {
    details.push(`跳过已在当前样品 ${result.skipped} 份`);
  }
  if (result.missingFileIds.length > 0) {
    details.push(`${result.missingFileIds.length} 个文件已不在目录快照中`);
  }
  if (result.conflicts.length > 0) {
    return {
      headline: totalApplied > 0
        ? `已归入 ${totalApplied} 份到「${sampleName}」，另有 ${result.conflicts.length} 份已归属其他样品`
        : `${result.conflicts.length} 份文件已归属其他样品，请确认是否改归`,
      details,
      hasConflicts: true,
    };
  }
  const headline = totalApplied > 0
    ? `已将 ${totalApplied} 份数据归入「${sampleName}」`
    : result.skipped > 0
      ? `所选文件已在「${sampleName}」中`
      : "没有需要归入的文件";
  return { headline, details, hasConflicts: false };
}

/** 纯函数：把后端忽略结果转为通俗中文提示。 */
export function summarizeIgnoreResult(result: HubIgnoreByFilesResult, requestedCount?: number): string {
  const parts: string[] = [];
  if (result.ignored > 0) parts.push(`已忽略 ${result.ignored} 份`);
  else parts.push("未新增忽略文件");
  if (requestedCount != null && result.dedupedCount < requestedCount) {
    parts.push(`去重后 ${result.dedupedCount} 份`);
  }
  if (result.skippedLinked > 0) {
    parts.push(`已跳过 ${result.skippedLinked} 份已归属样品的文件`);
  }
  if (result.missingFileIds.length > 0) {
    parts.push(`${result.missingFileIds.length} 个文件已不在目录快照中`);
  }
  return parts.join(" · ");
}

export function OverviewQuickAssignPopover({
  fileIds,
  digests,
  rootId,
  trigger,
  title,
  align = "end",
  side,
  open: controlledOpen,
  onOpenChange: controlledOnOpenChange,
  onFeedback,
  onDone,
}: {
  fileIds: number[];
  digests?: (string | undefined)[];
  rootId?: number | null;
  trigger?: React.ReactNode;
  title?: string;
  align?: "start" | "end";
  side?: "top" | "bottom" | "left" | "right";
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** 若提供，成功提示交由宿主胶囊岛原地展示，不再弹出重复全站 Toast。 */
  onFeedback?: (message: string, tone: "success" | "warn" | "error") => void;
  onDone?: (processedFileIds: number[]) => void;
}) {
  const [internalOpen, setInternalOpen] = useState(false);
  const open = controlledOpen ?? internalOpen;
  const setOpen = controlledOnOpenChange ?? setInternalOpen;

  const schemes = useHubStore((s) => s.schemes);
  const samples = useHubStore((s) => s.samples);
  const loaded = useHubStore((s) => s.loaded);
  const loadHub = useHubStore((s) => s.loadHub);
  const linkEcByFileIds = useHubStore((s) => s.linkEcByFileIds);
  const createAndLinkItems = useHubStore((s) => s.createAndLinkItems);
  const notify = useUiStore((s) => s.showToast);

  const [mode, setMode] = useState<"pick" | "create" | "conflict">("pick");
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState(false);

  // 新建表单状态
  const [newSampleName, setNewSampleName] = useState("");
  const [selectedSchemeId, setSelectedSchemeId] = useState<string>("");
  const [newSchemeName, setNewSchemeName] = useState("");
  const [dupSampleHint, setDupSampleHint] = useState<{
    id: number;
    name: string;
    schemeId: number;
    ecCount: number;
    xrdCount: number;
  } | null>(null);

  // 冲突确认状态
  const [pendingTarget, setPendingTarget] = useState<{ id: number; name: string } | null>(null);
  const [conflicts, setConflicts] = useState<HubLinkConflict[]>([]);
  const [conflictNote, setConflictNote] = useState<string[]>([]);
  const [appliedNonConflictIds, setAppliedNonConflictIds] = useState<number[]>([]);

  const uniqueDigestCount = useMemo(() => {
    if (!digests || !digests.length) return fileIds.length;
    const seen = new Set<string>();
    let fallback = 0;
    for (const d of digests) {
      if (d) seen.add(d);
      else fallback += 1;
    }
    return seen.size + fallback;
  }, [digests, fileIds.length]);

  useEffect(() => {
    if (!open) return;
    setMode("pick");
    setQuery("");
    setNewSampleName("");
    setNewSchemeName("");
    setDupSampleHint(null);
    setPendingTarget(null);
    setConflicts([]);
    setConflictNote([]);
    setAppliedNonConflictIds([]);
    if (!loaded) void loadHub(rootId ?? undefined);
  }, [open, loaded, loadHub, rootId]);

  useEffect(() => {
    if (!open || selectedSchemeId) return;
    if (schemes.length > 0) setSelectedSchemeId(String(schemes[0].id));
    else setSelectedSchemeId("__new__");
  }, [open, schemes, selectedSchemeId]);

  const grouped = useMemo(() => {
    const q = query.trim().toLowerCase();
    return schemes
      .map((scheme) => ({
        scheme,
        samples: samples.filter(
          (s) =>
            s.schemeId === scheme.id
            && (!q || s.name.toLowerCase().includes(q) || scheme.name.toLowerCase().includes(q)),
        ),
      }))
      .filter((g) => g.samples.length > 0);
  }, [schemes, samples, query]);

  async function assignToSample(sampleId: number, sampleName: string, overwriteExisting = false, ids = fileIds) {
    if (!ids.length) return;
    setBusy(true);
    try {
      const res = await linkEcByFileIds({
        rootId: rootId ?? undefined,
        fileIds: ids,
        sampleId,
        overwriteExisting,
      });
      if (!res) return;
      const summary = summarizeAssignResult(res, sampleName, ids.length);
      if (summary.hasConflicts && !overwriteExisting) {
        const conflictIdSet = new Set(
          res.conflicts.map((c) => c.fileId).filter((id): id is number => id != null),
        );
        const nonConflictIds = ids.filter((id) => !conflictIdSet.has(id));
        setAppliedNonConflictIds(nonConflictIds);
        setPendingTarget({ id: sampleId, name: sampleName });
        setConflicts(res.conflicts);
        setConflictNote(summary.details);
        setMode("conflict");
        return;
      }
      const msg = summary.details.length
        ? `${summary.headline} · ${summary.details.join(" · ")}`
        : summary.headline;
      if (onFeedback) onFeedback(msg, "success");
      else notify("success", msg);
      onDone?.(overwriteExisting ? fileIds : ids);
      setOpen(false);
    } finally {
      setBusy(false);
    }
  }

  async function submitCreate(reuseExisting = false) {
    const name = newSampleName.trim();
    if (!name || !fileIds.length) return;
    const creatingNewScheme = schemes.length === 0 || selectedSchemeId === "__new__";
    const schemeName = newSchemeName.trim();
    if (creatingNewScheme && !schemeName) {
      notify("error", "请填写研究方案名称");
      return;
    }
    setBusy(true);
    try {
      const res = await createAndLinkItems({
        pool: "ec",
        rootId: rootId ?? undefined,
        fileIds,
        sampleName: name,
        schemeId: creatingNewScheme ? null : Number(selectedSchemeId),
        newSchemeName: creatingNewScheme ? schemeName : undefined,
        reuseExisting,
        overwriteExisting: false,
      });
      if (!res) return;
      if (!res.ok && res.conflict === "duplicate_sample_name" && res.existingSample) {
        setDupSampleHint(res.existingSample);
        return;
      }
      if (res.conflicts && res.conflicts.length > 0 && res.sample) {
        const conflictIdSet = new Set(
          res.conflicts.map((c) => c.fileId).filter((id): id is number => id != null),
        );
        setAppliedNonConflictIds(fileIds.filter((id) => !conflictIdSet.has(id)));
        setPendingTarget({ id: res.sample.id, name: res.sample.name });
        setConflicts(res.conflicts);
        const notes: string[] = [];
        if (res.dedupedCount < fileIds.length) notes.push(`按文件内容去重后为 ${res.dedupedCount} 份`);
        if (res.missingFileIds.length > 0) notes.push(`${res.missingFileIds.length} 个文件不在目录快照中`);
        setConflictNote(notes);
        setMode("conflict");
        return;
      }
      if (res.ok && res.sample) {
        const notes: string[] = [];
        if (res.dedupedCount < fileIds.length) notes.push(`去重后 ${res.dedupedCount} 份`);
        if (res.missingFileIds.length > 0) notes.push(`${res.missingFileIds.length} 个文件已缺失`);
        const prefix = res.createdSample ? `已新建「${res.sample.name}」并归入` : `已归入「${res.sample.name}」`;
        const msg = `${prefix} ${res.linkedCount} 份${notes.length ? ` · ${notes.join(" · ")}` : ""}`;
        if (onFeedback) onFeedback(msg, "success");
        else notify("success", msg);
        onDone?.(fileIds);
        setOpen(false);
      }
    } finally {
      setBusy(false);
    }
  }

  function enterCreateWithQuery(prefill: string) {
    setNewSampleName(prefill.trim());
    setDupSampleHint(null);
    if (schemes.length === 0) setSelectedSchemeId("__new__");
    else if (!selectedSchemeId) setSelectedSchemeId(String(schemes[0].id));
    setMode("create");
  }

  const trimmedQuery = query.trim();

  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      {trigger && <Popover.Trigger asChild>{trigger}</Popover.Trigger>}
      <Popover.Portal>
        <Popover.Content
          align={align}
          side={side}
          sideOffset={8}
          avoidCollisions
          collisionPadding={10}
          onClick={(e) => e.stopPropagation()}
          className="z-50 max-h-[var(--radix-popover-content-available-height)] w-80 max-w-[92vw] overflow-y-auto rounded-[var(--radius-panel)] border border-[var(--divider)] bg-[var(--bg-elevated)] p-3 text-[12px] shadow-[var(--shadow-dialog)] backdrop-blur-2xl"
        >
          <div className="mb-2 flex items-center justify-between gap-2">
            <span className="font-semibold text-[var(--text-primary)]">
              {title ?? "归入总样品库"}
            </span>
            <span className="text-[11px] tabular-nums text-[var(--text-secondary)]">
              {uniqueDigestCount < fileIds.length
                ? `已选 ${fileIds.length} 行（去重 ${uniqueDigestCount} 份）`
                : `共 ${fileIds.length} 份`}
            </span>
          </div>

          {mode === "pick" && (
            <>
              <div className="mb-2 flex items-center gap-1.5 rounded-[var(--radius-input)] border border-[var(--divider)] bg-[var(--bg-panel)] px-2 py-1">
                <Search size={12} className="shrink-0 text-[var(--text-tertiary)]" />
                <input
                  autoFocus
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="搜索方案或样品…"
                  className="w-full bg-transparent text-[11px] text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] focus:outline-none"
                />
              </div>

              <div className="max-h-52 overflow-y-auto rounded-[var(--radius-input)] border border-[var(--divider)] bg-[var(--bg-panel)] p-1">
                {grouped.length === 0 ? (
                  <div className="px-2 py-4 text-center text-[11px] text-[var(--text-secondary)]">
                    {trimmedQuery ? `未找到「${trimmedQuery}」相关样品` : "还没有可选样品，可直接新建"}
                  </div>
                ) : (
                  grouped.map(({ scheme, samples: ss }) => (
                    <div key={scheme.id} className="mb-1 last:mb-0">
                      <div className="px-1.5 py-0.5 text-[10px] font-semibold text-[var(--text-tertiary)]">
                        {scheme.name}
                      </div>
                      {ss.map((sample) => (
                        <button
                          key={sample.id}
                          type="button"
                          disabled={busy || !fileIds.length}
                          onClick={() => void assignToSample(sample.id, sample.name, false)}
                          className="tr flex w-full items-center gap-1.5 rounded-[var(--radius-control)] px-2 py-1.5 text-left text-[12px] hover:bg-[var(--hover)] disabled:opacity-50"
                        >
                          <span
                            className="h-2 w-2 shrink-0 rounded-full"
                            style={{ backgroundColor: sample.color ?? scheme.color ?? "var(--accent)" }}
                          />
                          <span className="min-w-0 flex-1 truncate text-[var(--text-primary)]">
                            {sample.name}
                          </span>
                          <Check size={12} className="shrink-0 opacity-0 group-hover:opacity-60" />
                        </button>
                      ))}
                    </div>
                  ))
                )}
              </div>

              <button
                type="button"
                onClick={() => enterCreateWithQuery(trimmedQuery)}
                className="tr mt-2 flex w-full items-center justify-center gap-1.5 rounded-[var(--radius-button)] border border-dashed border-[color-mix(in_srgb,var(--accent)_45%,var(--divider))] bg-[color-mix(in_srgb,var(--accent)_6%,transparent)] px-2 py-1.5 text-[11px] font-medium text-[var(--accent)] hover:bg-[color-mix(in_srgb,var(--accent)_12%,transparent)]"
              >
                <Plus size={12} />
                {trimmedQuery ? `新建样品「${trimmedQuery}」并归入` : "新建样品并归入"}
              </button>
            </>
          )}

          {mode === "create" && (
            <div className="space-y-2.5">
              <label className="flex flex-col gap-1 text-[11px] text-[var(--text-secondary)]">
                所属方案
                <select
                  value={selectedSchemeId}
                  onChange={(e) => {
                    setSelectedSchemeId(e.target.value);
                    setDupSampleHint(null);
                  }}
                  className="cex-input h-7 w-full text-[11px]"
                >
                  {schemes.map((sc) => (
                    <option key={sc.id} value={String(sc.id)}>{sc.name}</option>
                  ))}
                  <option value="__new__">＋ 新建研究方案…</option>
                </select>
              </label>

              {(schemes.length === 0 || selectedSchemeId === "__new__") && (
                <label className="flex flex-col gap-1 text-[11px] text-[var(--text-secondary)]">
                  新方案名称
                  <input
                    value={newSchemeName}
                    onChange={(e) => setNewSchemeName(e.target.value)}
                    placeholder="例如：AlMg 比例筛选"
                    className="cex-input h-7 w-full text-[11px]"
                  />
                </label>
              )}

              <label className="flex flex-col gap-1 text-[11px] text-[var(--text-secondary)]">
                样品名称
                <input
                  autoFocus
                  value={newSampleName}
                  onChange={(e) => {
                    setNewSampleName(e.target.value);
                    setDupSampleHint(null);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.nativeEvent.isComposing && newSampleName.trim()) {
                      void submitCreate(false);
                    }
                  }}
                  placeholder="例如：Nb-1-250-770"
                  className="cex-input h-7 w-full text-[11px]"
                />
              </label>

              {dupSampleHint && (
                <div className="rounded-[var(--radius-input)] border border-[color-mix(in_srgb,var(--warning)_40%,var(--divider))] bg-[color-mix(in_srgb,var(--warning)_10%,transparent)] p-2 text-[11px] text-[var(--text-primary)]">
                  <div>
                    已存在同名样品「{dupSampleHint.name}」（含 {dupSampleHint.ecCount} 份电化学 / {dupSampleHint.xrdCount} 条 XRD）。
                  </div>
                  <div className="mt-1.5 flex justify-end gap-1.5">
                    <Button
                      kind="secondary"
                      className="h-6 px-2 text-[11px]"
                      disabled={busy}
                      onClick={() => void assignToSample(dupSampleHint.id, dupSampleHint.name, false)}
                    >
                      直接归入已有样品
                    </Button>
                  </div>
                </div>
              )}

              <div className="flex items-center justify-end gap-1.5 pt-1">
                <Button kind="ghost" className="h-7 px-2 text-[11px]" disabled={busy} onClick={() => setMode("pick")}>
                  返回选择
                </Button>
                <Button
                  kind="primary"
                  className="h-7 px-2.5 text-[11px]"
                  disabled={busy || !newSampleName.trim() || ((schemes.length === 0 || selectedSchemeId === "__new__") && !newSchemeName.trim())}
                  onClick={() => void submitCreate(false)}
                >
                  <FolderPlus size={12} /> {busy ? "正在处理…" : "新建并归入"}
                </Button>
              </div>
            </div>
          )}

          {mode === "conflict" && pendingTarget && (
            <div className="space-y-2.5">
              <div className="flex items-start gap-2 rounded-[var(--radius-input)] border border-[color-mix(in_srgb,var(--warning)_42%,var(--divider))] bg-[color-mix(in_srgb,var(--warning)_10%,transparent)] p-2 text-[11px]">
                <AlertTriangle size={14} className="mt-0.5 shrink-0 text-[var(--warning)]" />
                <div>
                  <div className="font-medium text-[var(--text-primary)]">
                    以下 {conflicts.length} 份文件已归属其他样品
                  </div>
                  {conflictNote.length > 0 && (
                    <div className="mt-0.5 text-[var(--text-secondary)]">{conflictNote.join(" · ")}</div>
                  )}
                </div>
              </div>

              <div className="max-h-40 overflow-y-auto rounded-[var(--radius-input)] border border-[var(--divider)] bg-[var(--bg-panel)] text-[11px]">
                {conflicts.map((c, idx) => (
                  <div
                    key={`${c.digest}-${idx}`}
                    className={cn(
                      "flex items-center justify-between gap-2 px-2 py-1.5",
                      idx > 0 && "border-t border-[var(--divider)]",
                    )}
                  >
                    <span className="min-w-0 flex-1 truncate font-medium text-[var(--text-primary)]" title={c.fileName}>
                      {c.fileName}
                    </span>
                    <span className="shrink-0 rounded bg-[var(--bg-sidebar)] px-1.5 py-0.5 text-[10px] text-[var(--text-secondary)]">
                      当前：{c.currentSampleName}
                    </span>
                  </div>
                ))}
              </div>

              <div className="flex flex-wrap justify-end gap-1.5">
                <Button
                  kind="ghost"
                  className="h-7 px-2 text-[11px]"
                  disabled={busy}
                  onClick={() => {
                    if (appliedNonConflictIds.length > 0) {
                      const msg = `已归入其余 ${appliedNonConflictIds.length} 份，保留冲突文件原归属`;
                      if (onFeedback) onFeedback(msg, "warn");
                      else notify("success", msg);
                      onDone?.(appliedNonConflictIds);
                    }
                    setOpen(false);
                  }}
                >
                  跳过冲突文件
                </Button>
                <Button
                  kind="primary"
                  className="h-7 px-2.5 text-[11px]"
                  disabled={busy}
                  onClick={() => {
                    const conflictFileIds = conflicts
                      .map((c) => c.fileId)
                      .filter((id): id is number => id != null);
                    void assignToSample(
                      pendingTarget.id,
                      pendingTarget.name,
                      true,
                      conflictFileIds.length ? conflictFileIds : fileIds,
                    );
                  }}
                >
                  改归为「{pendingTarget.name}」
                </Button>
              </div>
            </div>
          )}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
