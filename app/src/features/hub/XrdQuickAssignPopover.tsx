/** 轻量 Popover：供 XRD 侧栏单条/批量归入总样品库、原地新建样品（含零方案建首个方案）与多归属跳转列表。 */

import { useEffect, useMemo, useState } from "react";
import * as Popover from "@radix-ui/react-popover";
import { Check, ExternalLink, FolderPlus, Plus, Search, Star } from "lucide-react";
import { cn } from "../../components/cn";
import { Button } from "../../components/controls";
import { useUiStore } from "../../stores";
import type { HubXrdRole, HubXrdTag } from "../../types/hub";
import { jumpToHubSample } from "../echem/open";
import { HUB_COPY } from "./copy";
import { useHubStore } from "./store";

const XRD_ROLES: HubXrdRole[] = ["as_prepared", "retest", "post_cycling", "heated", "other"];

/** 纯函数：归一化单条/批量 datasetId 列表并去重。 */
export function resolveXrdDatasetIds(datasetId?: number, datasetIds?: number[]): number[] {
  const raw = datasetIds && datasetIds.length > 0
    ? datasetIds
    : datasetId != null
      ? [datasetId]
      : [];
  return [...new Set(raw.filter((id) => Number.isFinite(id)))];
}

export function XrdQuickAssignPopover({
  datasetId,
  datasetIds,
  className,
  title,
  trigger,
  align = "start",
  open: controlledOpen,
  onOpenChange: controlledOnOpenChange,
  onAssigned,
}: {
  datasetId?: number;
  datasetIds?: number[];
  className?: string;
  title?: string;
  trigger?: React.ReactNode;
  align?: "start" | "end";
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  onAssigned?: (sampleId: number, ids: number[]) => void;
}) {
  const [internalOpen, setInternalOpen] = useState(false);
  const open = controlledOpen ?? internalOpen;
  const setOpen = controlledOnOpenChange ?? setInternalOpen;

  const ids = useMemo(() => resolveXrdDatasetIds(datasetId, datasetIds), [datasetId, datasetIds]);
  const isBatch = ids.length > 1;

  const [mode, setMode] = useState<"pick" | "create">("pick");
  const [query, setQuery] = useState("");
  const [role, setRole] = useState<HubXrdRole>("as_prepared");
  const [setPrimary, setSetPrimary] = useState(!isBatch);
  const [busy, setBusy] = useState(false);

  const [newSampleName, setNewSampleName] = useState("");
  const [selectedSchemeId, setSelectedSchemeId] = useState<string>("");
  const [newSchemeName, setNewSchemeName] = useState("");

  const schemes = useHubStore((s) => s.schemes);
  const samples = useHubStore((s) => s.samples);
  const loaded = useHubStore((s) => s.loaded);
  const loadHub = useHubStore((s) => s.loadHub);
  const linkXrd = useHubStore((s) => s.linkXrd);
  const linkXrdBatch = useHubStore((s) => s.linkXrdBatch);
  const createAndLinkItems = useHubStore((s) => s.createAndLinkItems);
  const singleTags = useHubStore((s) => (ids.length === 1 ? s.xrdTagsByDatasetId[ids[0]] : undefined));
  const notify = useUiStore((s) => s.showToast);

  const linkedIds = useMemo(() => new Set((singleTags ?? []).map((t) => t.sampleId)), [singleTags]);

  useEffect(() => {
    if (!open) return;
    setMode("pick");
    setQuery("");
    setNewSampleName("");
    setNewSchemeName("");
    setSetPrimary(!isBatch);
    if (!loaded) void loadHub();
  }, [open, isBatch, loaded, loadHub]);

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

  async function assign(sampleId: number) {
    if (!ids.length) return;
    setBusy(true);
    try {
      const ok = isBatch
        ? await linkXrdBatch(ids, sampleId, role)
        : await linkXrd({
            sampleId,
            datasetIds: ids,
            role,
            setPrimary,
            withUndo: true,
          });
      if (ok) {
        onAssigned?.(sampleId, ids);
        setOpen(false);
      }
    } finally {
      setBusy(false);
    }
  }

  async function submitCreate() {
    const name = newSampleName.trim();
    if (!name || !ids.length) return;
    const creatingScheme = schemes.length === 0 || selectedSchemeId === "__new__";
    const schemeName = newSchemeName.trim();
    if (creatingScheme && !schemeName) {
      notify("error", "请先填写研究方案名称");
      return;
    }
    setBusy(true);
    try {
      const res = await createAndLinkItems({
        pool: "xrd",
        datasetIds: ids,
        sampleName: name,
        schemeId: creatingScheme ? null : Number(selectedSchemeId),
        newSchemeName: creatingScheme ? schemeName : undefined,
        role,
        reuseExisting: false,
      });
      if (!res) return;
      if (!res.ok && res.conflict === "duplicate_sample_name" && res.existingSample) {
        notify("error", `已存在同名样品「${res.existingSample.name}」，可直接返回选择归入`);
        return;
      }
      if (res.ok && res.sample) {
        notify("success", `已新建「${res.sample.name}」并归入 ${res.linkedCount} 条 XRD 谱图`);
        onAssigned?.(res.sample.id, ids);
        setOpen(false);
      }
    } finally {
      setBusy(false);
    }
  }

  function startCreate(prefill: string) {
    setNewSampleName(prefill.trim());
    if (schemes.length === 0) setSelectedSchemeId("__new__");
    else if (!selectedSchemeId) setSelectedSchemeId(String(schemes[0].id));
    setMode("create");
  }

  const trimmedQuery = query.trim();

  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      {trigger ? (
        <Popover.Trigger asChild>{trigger}</Popover.Trigger>
      ) : controlledOpen === undefined ? (
        <Popover.Trigger asChild>
          <button
            type="button"
            title={isBatch ? `批量归入 ${ids.length} 条谱图到总样品库` : HUB_COPY.xrd.assignButton}
            onClick={(e) => e.stopPropagation()}
            className={cn(
              "tr flex h-5 w-5 shrink-0 items-center justify-center rounded-[4px] text-[var(--text-tertiary)] hover:bg-[var(--hover)] hover:text-[var(--accent)]",
              !open && "opacity-0 group-hover:opacity-100 focus:opacity-100",
              className,
            )}
          >
            <FolderPlus size={12} />
          </button>
        </Popover.Trigger>
      ) : null}
      <Popover.Portal>
        <Popover.Content
          align={align}
          sideOffset={6}
          onClick={(e) => e.stopPropagation()}
          className="z-50 w-72 rounded-[var(--radius-panel)] border border-[var(--divider)] bg-[var(--bg-elevated)] p-2.5 shadow-[var(--shadow-dialog)] backdrop-blur-2xl"
        >
          <div className="mb-2 flex items-center justify-between gap-2 text-[12px]">
            <span className="font-semibold text-[var(--text-primary)]">
              {title ?? (isBatch ? `批量归入 ${ids.length} 条谱图` : HUB_COPY.xrd.assignTitle)}
            </span>
            {isBatch && (
              <span className="shrink-0 rounded bg-[var(--selected)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--accent)]">
                {ids.length} 条
              </span>
            )}
          </div>

          <div className="mb-2 flex flex-wrap gap-1">
            {XRD_ROLES.map((r) => (
              <button
                key={r}
                type="button"
                onClick={() => setRole(r)}
                className={cn(
                  "tr rounded-full border px-2 py-0.5 text-[11px]",
                  role === r
                    ? "border-[var(--accent)] bg-[var(--selected)] font-medium text-[var(--accent)]"
                    : "border-[var(--divider)] text-[var(--text-secondary)] hover:bg-[var(--hover)]",
                )}
              >
                {HUB_COPY.xrd.roles[r]}
              </button>
            ))}
          </div>

          {isBatch ? (
            <div className="mb-2 text-[10px] text-[var(--text-tertiary)]">
              批量归入不自动设主代表谱图，归入后可按单条指定。
            </div>
          ) : (
            <label className="mb-2 flex cursor-pointer items-center gap-1.5 text-[11px] text-[var(--text-secondary)]">
              <input
                type="checkbox"
                checked={setPrimary}
                onChange={(e) => setSetPrimary(e.target.checked)}
                className="accent-[var(--accent)]"
              />
              <Star size={11} className="text-[var(--warning)]" />
              <span>{HUB_COPY.xrd.assignPrimary}</span>
            </label>
          )}

          {mode === "pick" ? (
            <>
              <div className="mb-2 flex items-center gap-1.5 rounded-[var(--radius-input)] border border-[var(--divider)] bg-[var(--bg-panel)] px-2 py-1">
                <Search size={12} className="text-[var(--text-tertiary)]" />
                <input
                  autoFocus
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder={HUB_COPY.scheme.searchPlaceholder}
                  className="w-full bg-transparent text-[11px] text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] focus:outline-none"
                />
              </div>

              <div className="max-h-48 overflow-y-auto rounded-[var(--radius-input)] border border-[var(--divider)] bg-[var(--bg-panel)] p-1">
                {grouped.length === 0 ? (
                  <div className="px-2 py-3 text-center text-[11px] text-[var(--text-secondary)]">
                    {trimmedQuery ? `没有找到「${trimmedQuery}」相关样品` : "还没有样品，可直接下方新建"}
                  </div>
                ) : (
                  grouped.map(({ scheme, samples: ss }) => (
                    <div key={scheme.id} className="mb-1 last:mb-0">
                      <div className="px-1.5 py-0.5 text-[10px] font-semibold text-[var(--text-tertiary)]">
                        {scheme.name}
                      </div>
                      {ss.map((sample) => {
                        const already = !isBatch && linkedIds.has(sample.id);
                        return (
                          <button
                            key={sample.id}
                            type="button"
                            disabled={busy}
                            onClick={() => void assign(sample.id)}
                            className="tr flex w-full items-center gap-1.5 rounded-[var(--radius-control)] px-2 py-1 text-left text-[12px] hover:bg-[var(--hover)]"
                          >
                            <span
                              className="h-2 w-2 shrink-0 rounded-full"
                              style={{ backgroundColor: sample.color ?? scheme.color ?? "var(--accent)" }}
                            />
                            <span className="min-w-0 flex-1 truncate text-[var(--text-primary)]">
                              {sample.name}
                            </span>
                            {already && <Check size={12} className="shrink-0 text-[var(--success)]" />}
                          </button>
                        );
                      })}
                    </div>
                  ))
                )}
              </div>

              <button
                type="button"
                onClick={() => startCreate(trimmedQuery)}
                className="tr mt-2 flex w-full items-center justify-center gap-1 rounded-[var(--radius-button)] border border-dashed border-[color-mix(in_srgb,var(--accent)_45%,var(--divider))] bg-[color-mix(in_srgb,var(--accent)_6%,transparent)] px-2 py-1.5 text-[11px] font-medium text-[var(--accent)] hover:bg-[color-mix(in_srgb,var(--accent)_12%,transparent)]"
              >
                <Plus size={12} />
                {trimmedQuery ? `新建样品「${trimmedQuery}」并归入` : "新建样品并归入"}
              </button>

              {!isBatch && singleTags && singleTags.length > 0 && (
                <div className="mt-2 flex flex-wrap justify-end gap-1">
                  {singleTags.map((tag) => (
                    <Button
                      key={tag.sampleId}
                      kind="ghost"
                      className="h-6 px-2 text-[11px] text-[var(--accent)]"
                      onClick={() => {
                        setOpen(false);
                        jumpToHubSample(tag.sampleId);
                      }}
                    >
                      查看「{tag.sampleName}」 →
                    </Button>
                  ))}
                </div>
              )}
            </>
          ) : (
            <div className="space-y-2 text-[11px]">
              <label className="flex flex-col gap-1 text-[var(--text-secondary)]">
                所属方案
                <select
                  value={selectedSchemeId}
                  onChange={(e) => setSelectedSchemeId(e.target.value)}
                  className="cex-input h-7 w-full text-[11px]"
                >
                  {schemes.map((sc) => (
                    <option key={sc.id} value={String(sc.id)}>{sc.name}</option>
                  ))}
                  <option value="__new__">＋ 新建研究方案…</option>
                </select>
              </label>
              {(schemes.length === 0 || selectedSchemeId === "__new__") && (
                <label className="flex flex-col gap-1 text-[var(--text-secondary)]">
                  新方案名称
                  <input
                    value={newSchemeName}
                    onChange={(e) => setNewSchemeName(e.target.value)}
                    placeholder="例如：正极掺杂系列"
                    className="cex-input h-7 w-full text-[11px]"
                  />
                </label>
              )}
              <label className="flex flex-col gap-1 text-[var(--text-secondary)]">
                样品名称
                <input
                  autoFocus
                  value={newSampleName}
                  onChange={(e) => setNewSampleName(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.nativeEvent.isComposing && newSampleName.trim()) {
                      void submitCreate();
                    }
                  }}
                  placeholder="例如：Nb-1-250-770"
                  className="cex-input h-7 w-full text-[11px]"
                />
              </label>
              <div className="flex justify-end gap-1.5 pt-1">
                <Button kind="ghost" className="h-6 px-2 text-[11px]" disabled={busy} onClick={() => setMode("pick")}>
                  返回
                </Button>
                <Button
                  kind="primary"
                  className="h-6 px-2.5 text-[11px]"
                  disabled={busy || !newSampleName.trim() || ((schemes.length === 0 || selectedSchemeId === "__new__") && !newSchemeName.trim())}
                  onClick={() => void submitCreate()}
                >
                  <FolderPlus size={11} /> {busy ? "正在处理…" : "新建并归入"}
                </Button>
              </div>
            </div>
          )}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

/** 已归属谱图的多样品跳转列表 Popover（点击 +N 展示全部关联样品，逐个可点击跳转）。 */
export function XrdHubTagsPopover({
  tags,
  onJump,
}: {
  tags: HubXrdTag[];
  onJump?: (sampleId: number) => void;
}) {
  const [open, setOpen] = useState(false);
  if (!tags || tags.length === 0) return null;
  const first = tags[0];
  const jump = onJump ?? jumpToHubSample;
  const tooltip = tags
    .map((tag) => `${tag.schemeName} / ${tag.sampleName} · ${HUB_COPY.xrd.roles[tag.role]}`)
    .join("\n");

  if (tags.length === 1) {
    return (
      <button
        type="button"
        title={tooltip}
        onClick={(e) => {
          e.stopPropagation();
          jump(first.sampleId);
        }}
        className="tr flex max-w-[82px] shrink-0 items-center gap-0.5 rounded-full bg-[var(--selected)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--accent)] hover:opacity-80"
      >
        <span className="truncate">{first.sampleName}</span>
      </button>
    );
  }

  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <button
          type="button"
          title={`${tooltip}\n点击查看全部 ${tags.length} 个归属样品`}
          onClick={(e) => e.stopPropagation()}
          className="tr flex max-w-[92px] shrink-0 items-center gap-0.5 rounded-full bg-[var(--selected)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--accent)] hover:opacity-80"
        >
          <span className="truncate">{first.sampleName}</span>
          <span className="shrink-0 font-semibold">+{tags.length - 1}</span>
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          align="start"
          sideOffset={4}
          onClick={(e) => e.stopPropagation()}
          className="z-50 w-60 rounded-[var(--radius-panel)] border border-[var(--divider)] bg-[var(--bg-elevated)] p-1.5 text-[12px] shadow-[var(--shadow-dialog)] backdrop-blur-2xl"
        >
          <div className="mb-1 border-b border-[var(--divider)] px-2 pb-1 text-[10px] font-semibold text-[var(--text-tertiary)]">
            已归入 {tags.length} 个样品（点击跳转）
          </div>
          {tags.map((tag) => (
            <button
              key={tag.sampleId}
              type="button"
              onClick={() => {
                setOpen(false);
                jump(tag.sampleId);
              }}
              className="tr flex w-full items-center gap-2 rounded-[var(--radius-control)] px-2 py-1.5 text-left hover:bg-[var(--hover)]"
            >
              <div className="min-w-0 flex-1">
                <div className="truncate text-[12px] font-medium text-[var(--text-primary)]">
                  {tag.sampleName}
                </div>
                <div className="truncate text-[10px] text-[var(--text-tertiary)]">
                  {tag.schemeName} · {HUB_COPY.xrd.roles[tag.role]}{tag.isPrimary ? " · 主代表" : ""}
                </div>
              </div>
              <ExternalLink size={12} className="shrink-0 text-[var(--accent)]" />
            </button>
          ))}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
