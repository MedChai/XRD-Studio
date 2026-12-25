import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import * as Popover from "@radix-ui/react-popover";
import {
  ChevronDown,
  ChevronRight,
  CloudOff,
  MoreHorizontal,
  Pencil,
  Pin,
  RotateCcw,
  Star,
  Trash2,
  Unlink,
} from "lucide-react";
import { Button } from "../../components/controls";
import { t as i18n } from "../../i18n";
import { ecOverviewList } from "../../services/engine";
import { useUiStore } from "../../stores";
import type { HubEcLink, HubEcRole, HubSample, HubXrdLink, HubXrdRole } from "../../types/hub";
import { useEcFolderWatchStore } from "../echem/folderWatch";
import { jumpToEcFile, jumpToXrdDataset } from "../echem/open";
import { ExclusionBinDialog } from "../echem/overview/ExclusionBinDialog";
import type { OverviewRow } from "../echem/overview/model";
import {
  buildCustomOverviewTarget,
  encodeScopeKey,
  resolveTargetRequestScope,
} from "../echem/overview/scopeTree";
import { useOverviewStore } from "../echem/overview/store";
import { effectiveEcRole, HUB_COPY, hubText as t } from "./copy";
import { CopyPath } from "./inbox/ClusterDetailDrawer";
import { useArchiveUndo } from "./inbox/archiveUndo";
import { ArchivePerformanceStrip } from "./performance/ArchivePerformanceStrip";
import { buildSamplePerformance, linkChangeKind, type LinkChangeKind, type PerformanceCard } from "./performance/buildSamplePerformance";
import { openHubOverview } from "./performance/openHubOverview";
import { FirstSampleActions, SampleEditorDialog } from "./SchemeSidebar";
import { useHubStore } from "./store";

const p = i18n.archivePerformance;
type Link = HubXrdLink | HubEcLink;
type GroupKey = "xrd" | Exclude<HubEcRole, "auto">;
const groups: GroupKey[] = ["xrd", "cycling", "rate_test", "gitt", "activation", "cv", "eis", "other"];

function buildCompactSnapshot(link: HubEcLink): string {
  return [
    link.summary?.channel && t.channel(link.summary.channel),
    link.summary?.plannedRateLabel,
    link.summary?.voltageWindow,
    link.summary?.totalCycles != null && HUB_COPY.inbox.cluster.cycles(link.summary.totalCycles),
    link.summary?.freqRangeHz,
  ].filter(Boolean).join(" · ");
}

function RecordRow({
  link,
  sample,
  changeKind,
  progress = "",
  inlineMetrics,
  isOffline = false,
  isExcluded = false,
  metricsLoading = false,
  isRep = false,
  isManualRep = false,
  currentManualRepName = "",
  canSetRep = false,
  onSetRep,
  onClearRep,
  onExclude,
}: {
  link: Link;
  sample: HubSample;
  changeKind?: LinkChangeKind;
  progress?: string;
  inlineMetrics?: string[];
  isOffline?: boolean;
  isExcluded?: boolean;
  metricsLoading?: boolean;
  isRep?: boolean;
  isManualRep?: boolean;
  currentManualRepName?: string;
  canSetRep?: boolean;
  onSetRep?: (link: HubEcLink) => void;
  onClearRep?: (link: HubEcLink) => void;
  onExclude?: (link: HubEcLink) => void;
}) {
  const { updateXrdLink, updateEcLink } = useHubStore.getState();
  const { unlink } = useArchiveUndo();
  const [menuOpen, setMenuOpen] = useState(false);
  const origin = { sampleId: sample.id, sampleName: sample.name };
  const xrd = "datasetId" in link;
  const title = xrd ? link.datasetName : link.lastFileName;
  const path = xrd
    ? [link.legacyProjectName, link.legacySampleName, link.legacyBatchName, link.originalFilename].filter(Boolean).join(" / ")
    : link.currentPath || link.currentRelPath || link.lastRelPath || link.lastFileName;
  const xrdDetails = xrd
    ? [link.legacyBatchName, link.pointCount && HUB_COPY.xrd.points(link.pointCount), link.importedAt?.slice(0, 10)]
      .filter(Boolean)
      .join(" · ")
    : "";
  const ecSnapshot = xrd ? "" : buildCompactSnapshot(link);
  const kind = xrd ? HUB_COPY.xrd : HUB_COPY.ec;
  const hasLiveMetrics = !xrd && Boolean(inlineMetrics && inlineMetrics.length > 0);
  const openRecord = () => {
    if (xrd) {
      jumpToXrdDataset(link.datasetId, origin);
    } else {
      void jumpToEcFile({
        ...origin,
        path: link.currentPath,
        kind: link.kind,
        role: effectiveEcRole(link.role, link.summary?.programType, link.kind),
      });
    }
  };
  const showArchivedTag = !xrd && (isOffline || (!hasLiveMetrics && !metricsLoading && Boolean(ecSnapshot)));
  const rowChangeKind: LinkChangeKind | undefined = xrd
    ? undefined
    : changeKind ?? linkChangeKind(link);
  const metricSegments = (inlineMetrics ?? []).filter(
    (seg) => seg !== p.newlyAdded && seg !== p.updated && seg !== progress,
  );

  return (
    <div
      className="hub-line hub-archive-row"
      data-archive-record-row={!xrd ? (link.currentFileId ?? link.digest) : `xrd:${link.id}`}
      data-archive-change-kind={rowChangeKind && rowChangeKind !== "seen" ? rowChangeKind : undefined}
    >
      <button
        type="button"
        className="hub-action"
        aria-pressed={link.isPrimary}
        title={p.pin}
        aria-label={p.pin}
        onClick={() =>
          void (xrd
            ? updateXrdLink({ id: link.id, isPrimary: !link.isPrimary })
            : updateEcLink({ digest: link.digest, isPrimary: !link.isPrimary }))
        }
      >
        <Pin size={13} fill={link.isPrimary ? "currentColor" : "none"} className={link.isPrimary ? "text-[var(--accent)]" : undefined} />
      </button>

      <button
        type="button"
        className="hub-line min-w-0 flex-1 text-left hover:text-[var(--accent)]"
        title={`${title}\n${path}\n${hasLiveMetrics ? inlineMetrics!.join(" · ") : (xrd ? xrdDetails : ecSnapshot)}`}
        onClick={openRecord}
      >
        <span className="min-w-[80px] flex-1 truncate">{title}</span>
        {!xrd && isRep && (
          <span className="hub-inline-chip hub-inline-chip-accent shrink-0" title={isManualRep ? p.manual : p.representative}>
            <Star size={9} className="mr-0.5" fill="currentColor" />
            {p.representative}
          </span>
        )}
        {!xrd && rowChangeKind === "new" && (
          <span className="hub-inline-chip hub-inline-chip-new shrink-0" data-archive-new-chip="true">
            {p.newlyAdded}
          </span>
        )}
        {!xrd && rowChangeKind === "updated" && (
          <span className="hub-inline-chip hub-inline-chip-updated shrink-0" data-archive-updated-chip="true">
            {p.updated}{progress ? ` · ${progress}` : ""}
          </span>
        )}
        {!xrd && !link.online && (
          <span title={HUB_COPY.ec.offline} className="shrink-0">
            <CloudOff className="hub-warn" size={14} />
          </span>
        )}
        {!xrd && link.summary?.healthFlag && link.summary.healthFlag !== "ok" && (
          <small className="hub-warn shrink-0 whitespace-nowrap">{HUB_COPY.ec.health[link.summary.healthFlag]}</small>
        )}
        {xrd && xrdDetails && (
          <span className="hub-muted max-w-[44%] truncate text-[11px]">{xrdDetails}</span>
        )}
        {!xrd && metricSegments.length > 0 && (
          <span className="hub-inline-metrics" data-archive-inline-metrics="true">
            {metricSegments.map((seg, idx) => (
              <span
                key={`${seg}-${idx}`}
                className={
                  seg === p.verify || seg === p.missing || seg === p.noDischarge
                    ? "hub-inline-chip hub-inline-chip-warn"
                    : "hub-inline-metric"
                }
              >
                {idx > 0 && "· "}
                {seg}
              </span>
            ))}
          </span>
        )}
        {!xrd && !hasLiveMetrics && ecSnapshot && (
          <span className="hub-inline-metrics">
            {showArchivedTag && (
              <span className="hub-inline-chip" data-archive-snapshot-tag="true">{p.archived}</span>
            )}
            <span className="hub-inline-metric hub-muted">{ecSnapshot}</span>
          </span>
        )}
        {!xrd && !hasLiveMetrics && metricsLoading && !ecSnapshot && (
          <span className="hub-inline-chip">{p.pending}</span>
        )}
      </button>

      {!xrd && link.online && (
        <button
          type="button"
          className="hub-action text-[11px] text-[var(--accent)]"
          title={p.curve}
          onClick={openRecord}
        >
          {p.curve}
        </button>
      )}

      <CopyPath path={path} />

      <select
        className="hub-select"
        aria-label={title}
        value={link.role}
        onChange={(e) =>
          void (xrd
            ? updateXrdLink({ id: link.id, role: e.target.value as HubXrdRole })
            : updateEcLink({ digest: link.digest, role: e.target.value as HubEcRole }))
        }
      >
        {Object.entries(kind.roles).map(([value, label]) => (
          <option key={value} value={value}>{label}</option>
        ))}
      </select>

      {!xrd ? (
        <Popover.Root open={menuOpen} onOpenChange={setMenuOpen}>
          <Popover.Trigger asChild>
            <button type="button" className="hub-action" aria-label={p.moreActions} title={p.moreActions}>
              <MoreHorizontal size={13} />
            </button>
          </Popover.Trigger>
          <Popover.Portal>
            <Popover.Content align="end" sideOffset={4} className="hub-popup flex min-w-[180px] flex-col items-stretch gap-0.5 p-1.5">
              {canSetRep && !isManualRep && onSetRep && (
                <button
                  type="button"
                  className="hub-action justify-start"
                  onClick={() => {
                    setMenuOpen(false);
                    if (currentManualRepName && !window.confirm(p.replace(currentManualRepName))) return;
                    onSetRep(link);
                  }}
                >
                  <Star size={12} />
                  {p.manual}
                </button>
              )}
              {isManualRep && onClearRep && (
                <button
                  type="button"
                  className="hub-action justify-start"
                  onClick={() => {
                    setMenuOpen(false);
                    onClearRep(link);
                  }}
                >
                  <RotateCcw size={12} />
                  {p.auto}
                </button>
              )}
              {!isExcluded && onExclude && (
                <button
                  type="button"
                  className="hub-action justify-start text-[var(--danger)]"
                  onClick={() => {
                    setMenuOpen(false);
                    onExclude(link);
                  }}
                >
                  <Trash2 size={12} />
                  {p.exclude}
                </button>
              )}
              <button
                type="button"
                className="hub-action justify-start"
                onClick={() => {
                  setMenuOpen(false);
                  void unlink(link);
                }}
              >
                <Unlink size={12} />
                {kind.unlink}
              </button>
            </Popover.Content>
          </Popover.Portal>
        </Popover.Root>
      ) : (
        <button type="button" className="hub-action" title={kind.unlink} onClick={() => void unlink(link)}>
          <Unlink size={13} />
        </button>
      )}
    </div>
  );
}

export function SampleDetailPane() {
  const sample = useHubStore((s) => s.samples.find((x) => x.id === s.selectedSampleId));
  const any = useHubStore((s) => s.samples.length > 0);
  if (!sample) {
    return (
      <div className="hub-muted flex flex-1 flex-col items-center justify-center">
        {any ? HUB_COPY.sample.noSelection : <FirstSampleActions />}
      </div>
    );
  }
  return <Archive key={sample.id} sample={sample} />;
}

function Archive({ sample }: { sample: HubSample }) {
  const schemes = useHubStore((s) => s.schemes);
  const samples = useHubStore((s) => s.samples);
  const refs = useHubStore((s) => s.refs);
  const xrd = useHubStore((s) => s.xrdLinks);
  const ec = useHubStore((s) => s.ecLinks);
  const resolvedEcByFileId = useHubStore((s) => s.resolvedEcByFileId);
  const unreadSummary = useHubStore((s) => s.unreadSummary);
  const rootId = useHubStore((s) => s.rootId);
  const openInbox = useHubStore((s) => s.openInbox);
  const refreshUnreadSummary = useHubStore((s) => s.refreshUnreadSummary);
  const markFilesSeen = useHubStore((s) => s.markFilesSeen);
  const watchRoot = useEcFolderWatchStore((s) => s.root);

  const replicateMeta = useOverviewStore((s) => s.replicateMeta);
  const replicateMetaStatus = useOverviewStore((s) => s.replicateMetaStatus);
  const replicateMetaRootId = useOverviewStore((s) => s.replicateMetaRootId);
  const overviewOptions = useOverviewStore((s) => s.options);
  const overviewRows = useOverviewStore((s) => s.rows);
  const overviewTarget = useOverviewStore((s) => s.target);
  const overviewSnapshotVersion = useOverviewStore((s) => s.snapshotVersion);
  const ensureSampleRowsLoaded = useOverviewStore((s) => s.ensureSampleRowsLoaded);
  const loadReplicateMeta = useOverviewStore((s) => s.loadReplicateMeta);
  const annotateCells = useOverviewStore((s) => s.annotateCells);
  const setGroupRep = useOverviewStore((s) => s.setGroupRep);
  const annotationRevision = useOverviewStore((s) => s.annotationRevision);
  const showToast = useUiStore((s) => s.showToast);

  const effectiveRootId = rootId ?? watchRoot?.id ?? null;
  const effectiveRootName = watchRoot?.path ? (watchRoot.path.split(/[\\/]/).pop() || watchRoot.path) : "整个总文件夹";
  const effectiveVersion = watchRoot && watchRoot.id === effectiveRootId ? watchRoot.version : (unreadSummary?.version ?? 1);
  const effectiveSeenRevision = watchRoot && watchRoot.id === effectiveRootId
    ? Math.max(watchRoot.seenRevision, unreadSummary?.seenRevision ?? 0)
    : (unreadSummary?.seenRevision ?? 0);
  // 档案页始终展示全部文件，不受共享文件夹范围影响；replicateMeta 按全根加载，
  // 这样范围外文件的历史 digest 链也能正确识别剔除/代表状态（与性能总览的范围互不干扰）。
  const fullRootTarget = useMemo(() => {
    if (effectiveRootId == null) return null;
    return buildCustomOverviewTarget(
      { rootId: effectiveRootId, version: effectiveVersion },
      { scopeKeys: [""], directKeys: [] },
      effectiveRootName,
    );
  }, [effectiveRootId, effectiveVersion, effectiveRootName]);

  const sampleEcLinks = useMemo(() => ec.filter((l) => l.sampleId === sample.id), [ec, sample.id]);
  const sampleXrdLinks = useMemo(() => xrd.filter((l) => l.sampleId === sample.id), [xrd, sample.id]);

  // 确保 replicateMeta 对当前 rootId 全根就绪（不覆盖 overviewStore.target，也不触碰勾选）
  const scopeReqSignature = useMemo(() => {
    if (!fullRootTarget) return "";
    return JSON.stringify([
      fullRootTarget.rootId,
      fullRootTarget.scopeKey,
      fullRootTarget.scopeKeys ?? [],
      fullRootTarget.directKeys ?? [],
    ]);
  }, [fullRootTarget]);

  const loadedMetaSigRef = useRef("");
  useEffect(() => {
    if (!fullRootTarget) return;
    if (loadedMetaSigRef.current === scopeReqSignature && replicateMeta.rootId === fullRootTarget.rootId) return;
    loadedMetaSigRef.current = scopeReqSignature;
    void loadReplicateMeta(fullRootTarget);
  }, [fullRootTarget, scopeReqSignature, replicateMeta.rootId, loadReplicateMeta]);

  const metaReady = effectiveRootId == null || replicateMeta.rootId === effectiveRootId;
  const metaFailed =
    effectiveRootId != null
    && !metaReady
    && replicateMetaRootId === effectiveRootId
    && replicateMetaStatus === "error";
  const metaLoading = effectiveRootId != null && !metaReady && !metaFailed;
  const effectiveMeta = metaReady ? replicateMeta : null;

  // 只为当前选中样品的在线范围内电化学文件按需补读最新摘要（绝不触发全目录 loadTarget）
  const [loadedRows, setLoadedRows] = useState<OverviewRow[]>([]);
  const [loadingRows, setLoadingRows] = useState(false);
  const [rowsFailed, setRowsFailed] = useState(false);
  const [retryTick, setRetryTick] = useState(0);

  const hubContext = useMemo(
    () => ({ schemes, samples, refs, resolvedEcByFileId }),
    [schemes, samples, refs, resolvedEcByFileId],
  );

  const initialPartition = useMemo(
    () => buildSamplePerformance({
      links: sampleEcLinks,
      rows: [],
      meta: effectiveMeta,
      hub: hubContext,
      options: overviewOptions,
    }),
    [sampleEcLinks, effectiveMeta, hubContext, overviewOptions],
  );

  const targetFileIds = useMemo(
    () => initialPartition.normal.map((l) => l.currentFileId).filter((id): id is number => id != null),
    [initialPartition.normal],
  );
  const targetFileIdsKey = useMemo(() => targetFileIds.join(","), [targetFileIds]);
  const expectedDigests = useMemo(() => {
    const map = new Map<number, string>();
    for (const l of initialPartition.normal) {
      if (l.currentFileId != null) map.set(l.currentFileId, l.currentDigest || l.digest);
    }
    return map;
  }, [initialPartition.normal]);

  useEffect(() => {
    if (effectiveRootId == null || targetFileIds.length === 0) {
      setLoadedRows([]);
      setLoadingRows(false);
      setRowsFailed(false);
      return;
    }
    const controller = new AbortController();
    setLoadingRows(true);
    setRowsFailed(false);
    void ensureSampleRowsLoaded(
      effectiveRootId,
      effectiveVersion,
      targetFileIds,
      expectedDigests,
      effectiveSeenRevision,
      controller.signal,
    )
      .then((rows) => {
        if (controller.signal.aborted) return;
        setLoadedRows(rows);
        setRowsFailed(targetFileIds.length > 0 && rows.length === 0);
      })
      .catch(() => {
        if (controller.signal.aborted) return;
        setRowsFailed(true);
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoadingRows(false);
      });
    return () => controller.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [effectiveRootId, effectiveVersion, effectiveSeenRevision, targetFileIdsKey, overviewOptions, retryTick, ensureSampleRowsLoaded]);

  // 合并总览热行与按需补读结果（确保热数据即时呈现）
  const combinedRows = useMemo(() => {
    const byId = new Map<number, OverviewRow>();
    if (effectiveRootId != null && overviewTarget?.rootId === effectiveRootId && overviewSnapshotVersion === effectiveVersion) {
      for (const r of overviewRows) byId.set(r.fileId, r);
    }
    for (const r of loadedRows) byId.set(r.fileId, r);
    return [...byId.values()];
  }, [effectiveRootId, overviewTarget?.rootId, overviewSnapshotVersion, effectiveVersion, overviewRows, loadedRows]);

  const perf = useMemo(
    () => buildSamplePerformance({
      links: sampleEcLinks,
      rows: combinedRows,
      meta: effectiveMeta,
      hub: hubContext,
      options: overviewOptions,
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [sampleEcLinks, combinedRows, effectiveMeta, hubContext, overviewOptions, annotationRevision],
  );

  // 代表电池信息映射
  const repInfo = useMemo(() => {
    const repFileIds = new Set<number>();
    const manualRepDigests = new Set<string>();
    const validCyclingFileIds = new Set<number>();
    for (const cond of perf.conditions) {
      const g = cond.group;
      if (g.rep) repFileIds.add(g.rep.row.fileId);
      if (g.manualRepDigest) manualRepDigests.add(g.manualRepDigest);
      for (const m of g.members) {
        if (m.status === "valid" && !m.unreachedCutoff) {
          validCyclingFileIds.add(m.row.fileId);
        }
      }
    }
    const groupKey = `hub:${sample.id}`;
    const pref = effectiveMeta?.groupPrefs?.[groupKey];
    const currentManualDigest = pref?.repDigest ?? null;
    const currentManualLink = currentManualDigest
      ? sampleEcLinks.find((l) =>
        (l.currentDigest || l.digest) === currentManualDigest
        || l.digest === currentManualDigest
        || (l.currentFileId != null && effectiveMeta?.resolvedByFileId?.[l.currentFileId]?.historyDigests?.includes(currentManualDigest)))
      : null;
    return {
      repFileIds,
      manualRepDigests,
      validCyclingFileIds,
      groupKey,
      currentManualDigest,
      currentManualName: currentManualLink?.lastFileName ?? "",
    };
  }, [perf.conditions, sample.id, effectiveMeta, sampleEcLinks]);

  // 剔除站状态（打开前若总览尚未加载全范围清单，先补齐轻量清单与标注确保不空）
  const [binOpen, setBinOpen] = useState(false);
  const [binRows, setBinRows] = useState<OverviewRow[]>([]);
  const [binLoading, setBinLoading] = useState(false);

  const sampleDigests = useMemo(() => {
    const set = new Set<string>();
    for (const l of sampleEcLinks) {
      if (l.digest) set.add(l.digest);
      if (l.currentDigest) set.add(l.currentDigest);
      if (l.currentFileId != null) {
        const res = effectiveMeta?.resolvedByFileId?.[l.currentFileId];
        if (res?.matchedDigest) set.add(res.matchedDigest);
        for (const h of res?.historyDigests ?? []) set.add(h);
      }
    }
    return [...set];
  }, [sampleEcLinks, effectiveMeta]);

  const sampleNameByFileId = useMemo(() => {
    const map = new Map<number, string>();
    const bySampleId = new Map(samples.map((s) => [s.id, s.name]));
    for (const [idStr, metaEntry] of Object.entries(resolvedEcByFileId)) {
      if (metaEntry.sampleId != null) {
        const name = bySampleId.get(metaEntry.sampleId);
        if (name) map.set(Number(idStr), name);
      }
    }
    for (const l of sampleEcLinks) {
      if (l.currentFileId != null) map.set(l.currentFileId, sample.name);
    }
    return map;
  }, [samples, resolvedEcByFileId, sampleEcLinks, sample.name]);

  const openExcludedBin = useCallback(async () => {
    setBinOpen(true);
    if (!fullRootTarget) return;
    setBinLoading(true);
    try {
      await loadReplicateMeta(fullRootTarget);
      if (
        overviewTarget
        && overviewTarget.rootId === fullRootTarget.rootId
        && encodeScopeKey(overviewTarget) === encodeScopeKey(fullRootTarget)
        && overviewRows.length > 0
      ) {
        setBinRows(overviewRows);
        return;
      }
      const scopeReq = resolveTargetRequestScope(fullRootTarget);
      const collected: OverviewRow[] = [];
      let cursor: number | null = 0;
      while (cursor != null) {
        const res = await ecOverviewList({
          rootId: fullRootTarget.rootId,
          key: scopeReq.scopeKey,
          scopeKeys: scopeReq.scopeKeys,
          directKeys: scopeReq.directKeys,
          version: fullRootTarget.version,
          cursor,
          limit: 200,
        });
        if (!res.ok) break;
        for (const item of res.data.items) {
          collected.push({
            fileId: item.fileId,
            path: item.path,
            relativePath: item.relativePath,
            folderPath: item.folderPath,
            fileName: item.fileName,
            kind: item.kind,
            digest: item.digest,
            size: item.size,
            mtimeNs: item.mtimeNs,
            changeKind: item.changeKind,
            seenRevision: item.seenRevision,
            firstSeenAt: item.firstSeenAt,
            cacheHint: item.cacheHint,
            state: "pending",
            stale: false,
          });
        }
        cursor = res.data.next;
      }
      setBinRows(collected.length > 0 ? collected : combinedRows);
    } finally {
      setBinLoading(false);
    }
  }, [fullRootTarget, loadReplicateMeta, overviewTarget, overviewRows, combinedRows]);

  // 撤销剔除条
  const [excludeUndo, setExcludeUndo] = useState<{ digest: string; fileName: string; relativePath: string } | null>(null);

  const handleExclude = useCallback(async (link: HubEcLink) => {
    if (effectiveRootId == null) {
      showToast("error", "请先选择电化学监控文件夹");
      return;
    }
    const digest = link.currentDigest || link.digest;
    const relativePath = link.currentRelPath || link.lastRelPath || "";
    const res = await annotateCells(
      [{
        digest,
        relativePath: relativePath || undefined,
        fileName: link.lastFileName,
        excluded: true,
        excludeReason: "",
      }],
      effectiveRootId,
    );
    if (!res.ok) {
      showToast("error", res.error || "移入剔除站失败");
      return;
    }
    setExcludeUndo({ digest, fileName: link.lastFileName, relativePath });
    showToast("success", p.excludedToast(link.lastFileName));
    if (fullRootTarget) void loadReplicateMeta(fullRootTarget);
    void refreshUnreadSummary();
  }, [effectiveRootId, annotateCells, showToast, fullRootTarget, loadReplicateMeta, refreshUnreadSummary]);

  const handleUndoExclude = useCallback(async () => {
    if (!excludeUndo || effectiveRootId == null) return;
    const target = excludeUndo;
    setExcludeUndo(null);
    const res = await annotateCells(
      [{
        digest: target.digest,
        relativePath: target.relativePath || undefined,
        fileName: target.fileName,
        excluded: false,
      }],
      effectiveRootId,
    );
    if (!res.ok) {
      showToast("error", res.error || "撤销剔除失败");
      return;
    }
    showToast("success", p.restoredToast(target.fileName));
    if (fullRootTarget) void loadReplicateMeta(fullRootTarget);
    void refreshUnreadSummary();
  }, [excludeUndo, effectiveRootId, annotateCells, showToast, fullRootTarget, loadReplicateMeta, refreshUnreadSummary]);

  const handleSetRep = useCallback(async (link: HubEcLink) => {
    const digest = link.currentDigest || link.digest;
    const res = await setGroupRep({ groupKey: repInfo.groupKey, repDigest: digest });
    if (!res.ok) {
      showToast("error", res.error || "设置代表失败");
      return;
    }
    showToast("success", p.repSet(link.lastFileName));
    if (fullRootTarget) void loadReplicateMeta(fullRootTarget);
  }, [setGroupRep, repInfo.groupKey, showToast, fullRootTarget, loadReplicateMeta]);

  const handleClearRep = useCallback(async () => {
    const res = await setGroupRep({ groupKey: repInfo.groupKey, repDigest: null });
    if (!res.ok) {
      showToast("error", res.error || "恢复自动推荐失败");
      return;
    }
    showToast("success", p.repCleared);
    if (fullRootTarget) void loadReplicateMeta(fullRootTarget);
  }, [setGroupRep, repInfo.groupKey, showToast, fullRootTarget, loadReplicateMeta]);

  const scheme = schemes.find((sc) => sc.id === sample.schemeId);
  const [edit, setEdit] = useState(false);
  const [long, setLong] = useState(false);
  const [collapsed, setCollapsed] = useState<Partial<Record<GroupKey, boolean>>>({});
  const [showAll, setShowAll] = useState<Partial<Record<GroupKey, boolean>>>({});
  const [offlineOpen, setOfflineOpen] = useState(false);
  const [changeFilter, setChangeFilter] = useState<"all" | "updated" | "new">("all");
  const [markingSeen, setMarkingSeen] = useState(false);
  const sectionsRef = useRef(new Map<string, HTMLElement>());

  // 正常范围内记录 + XRD 分段（例外记录单独折叠，绝不挤占正常记录前 4 行）
  const normalSet = useMemo(() => new Set(perf.normal), [perf.normal]);
  const linkChange = useCallback((link: HubEcLink): LinkChangeKind => {
    const fid = link.currentFileId;
    const mapped = fid != null ? perf.changeKindByFileId.get(fid) : undefined;
    return mapped ?? perf.linkChangeKinds.get(link.digest) ?? linkChangeKind(link);
  }, [perf.changeKindByFileId, perf.linkChangeKinds]);
  const list = useMemo(() => {
    const map = new Map<GroupKey, Link[]>(groups.map((k) => [k, []]));
    for (const l of sampleXrdLinks) map.get("xrd")!.push(l);
    for (const l of sampleEcLinks) {
      if (!normalSet.has(l)) continue;
      if (changeFilter !== "all" && linkChange(l) !== changeFilter) continue;
      map.get(effectiveEcRole(l.role, l.summary?.programType, l.kind))!.push(l);
    }
    return groups.flatMap((key) => {
      const items = map.get(key)!;
      if (!items.length && key !== "xrd") return [];
      items.sort((a, b) => Number(b.isPrimary) - Number(a.isPrimary) || b.addedAt.localeCompare(a.addedAt));
      return [{ key, items, label: key === "xrd" ? "XRD" : HUB_COPY.ec.groups[key] }];
    });
  }, [sampleXrdLinks, sampleEcLinks, normalSet, changeFilter, linkChange]);

  const unreadFileItems = useMemo(() => {
    const items: { fileId: number; digest: string }[] = [];
    const seen = new Set<string>();
    for (const entry of [...perf.newFileItems, ...perf.updatedFileItems]) {
      const fileId = entry.link.currentFileId;
      const digest = entry.link.currentDigest || entry.link.digest;
      const key = `${fileId}:${digest}`;
      if (fileId == null || seen.has(key)) continue;
      seen.add(key);
      items.push({ fileId, digest });
    }
    return items;
  }, [perf.newFileItems, perf.updatedFileItems]);

  const handleMarkSampleSeen = useCallback(async () => {
    if (markingSeen) return;
    if (unreadFileItems.length === 0) {
      showToast("success", p.markSeenNone);
      return;
    }
    setMarkingSeen(true);
    try {
      const updated = await markFilesSeen(unreadFileItems, effectiveVersion);
      showToast("success", updated > 0 ? p.markedSeen(updated) : p.markSeenNone);
      setChangeFilter("all");
    } finally {
      setMarkingSeen(false);
    }
  }, [markingSeen, unreadFileItems, markFilesSeen, effectiveVersion, showToast]);

  const references = refs
    .filter((r) => r.sampleId === sample.id)
    .map((r) => `${schemes.find((sc) => sc.id === r.schemeId)?.name} · ${r.refLabel}`)
    .join("、");

  const showPerfStrip = sampleEcLinks.length > 0;
  const handleSelectCard = useCallback((card: PerformanceCard) => {
    openHubOverview({
      sample,
      role: card.role,
      program: card.program,
      bucketId: card.bucketId,
    });
  }, [sample]);

  return (
    <div className="min-w-0 flex-1 overflow-y-auto px-4 py-3">
      <header className="rounded-[var(--radius-card)] border border-[var(--divider)] bg-[var(--bg-panel)] px-4 py-2.5">
        <div className="hub-line">
          <i className="size-3 shrink-0 rounded-full" style={{ background: sample.color || scheme?.color || "var(--accent)" }} />
          <h2 className="truncate text-[17px] font-semibold" title={sample.name}>{sample.name}</h2>
          <span className="hub-muted truncate">{scheme?.name}</span>
          {scheme && (
            <button
              type="button"
              className="hub-action text-[11px] text-[var(--accent)]"
              onClick={() => openHubOverview({ schemeId: scheme.id, schemeName: scheme.name })}
            >
              {p.same}
            </button>
          )}
          <button type="button" className="hub-action ml-auto" onClick={() => setEdit(true)}>
            <Pencil size={12} />
            {HUB_COPY.sample.edit}
          </button>
          <button type="button" className="hub-action" onClick={() => openInbox("ec", "pending", { targetSampleId: sample.id })}>
            {t.sort}
          </button>
          <Button kind="primary" className="shrink-0" onClick={() => openHubOverview({ sample })}>
            {p.sample}
          </Button>
        </div>
        <div className="hub-line my-1">
          <span className="truncate" title={sample.formula}>{sample.formula || HUB_COPY.sample.formulaEmpty}</span>
          {references && <span className="hub-muted truncate" title={references}>{HUB_COPY.sample.referencedBy}{references}</span>}
        </div>
        <button type="button" className="hub-line hub-muted w-full text-left" disabled={!sample.processNote} onClick={() => setLong(!long)}>
          <span className={long ? "break-all whitespace-pre-wrap" : "truncate"}>{sample.processNote || HUB_COPY.sample.processEmpty}</span>
          {sample.processNote && <small className="shrink-0">{long ? t.collapse : t.expand}</small>}
        </button>
      </header>

      {showPerfStrip && (
        <ArchivePerformanceStrip
          cards={perf.cards}
          loading={loadingRows || metaLoading}
          failed={rowsFailed || metaFailed}
          onRetry={() => {
            loadedMetaSigRef.current = "";
            if (fullRootTarget) void loadReplicateMeta(fullRootTarget);
            setRetryTick((n) => n + 1);
          }}
          sampleNewCount={perf.newCount}
          sampleUpdatedCount={perf.updatedCount}
          onOpenNewData={() => openHubOverview({ newDataPreview: true, returnTab: "archive" })}
          onSelectCard={handleSelectCard}
        />
      )}

      {/* 合并锚点导航与变化筛选为单排，避免头部药丸多层堆积 (P1-4) */}
      <nav className="sticky top-0 z-10 flex flex-wrap items-center justify-between gap-2 bg-[var(--bg-app)] py-2">
        <div className="hub-line overflow-x-auto">
          {list.map(({ key, label, items }) => (
            <button
              type="button"
              className="hub-chip h-[24px] text-[11px]"
              key={key}
              onClick={() => {
                setCollapsed((prev) => ({ ...prev, [key]: false }));
                requestAnimationFrame(() => sectionsRef.current.get(key)?.scrollIntoView({ block: "start" }));
              }}
            >
              {label} {items.length}
            </button>
          ))}
        </div>

        {sampleEcLinks.length > 0 && (
          <div className="hub-line flex-wrap gap-1.5" data-archive-change-filter="true">
            <span className="hub-muted text-[11px]">变化</span>
            <button
              type="button"
              className="hub-chip h-[22px] text-[11px]"
              aria-pressed={changeFilter === "all"}
              data-archive-filter="all"
              onClick={() => setChangeFilter("all")}
            >
              {p.filterAll}
            </button>
            <button
              type="button"
              className="hub-chip h-[22px] text-[11px]"
              aria-pressed={changeFilter === "updated"}
              data-archive-filter="updated"
              onClick={() => setChangeFilter("updated")}
            >
              {p.onlyUpdated(perf.updatedCount)}
            </button>
            <button
              type="button"
              className="hub-chip h-[22px] text-[11px]"
              aria-pressed={changeFilter === "new"}
              data-archive-filter="new"
              onClick={() => setChangeFilter("new")}
            >
              {p.onlyNew(perf.newCount)}
            </button>
            {perf.newCount + perf.updatedCount > 0 && (
              <button
                type="button"
                className="hub-action h-[22px] px-1.5 text-[11px] text-[var(--accent)]"
                data-archive-mark-seen="true"
                disabled={markingSeen}
                onClick={() => void handleMarkSampleSeen()}
              >
                {p.markSampleSeen}
              </button>
            )}
          </div>
        )}
      </nav>

      {sampleEcLinks.length > 0 && (
        <div className="hub-archive-counts" data-archive-counts="true">
          <span className="tabular-nums">{p.counts(perf.counts.total, perf.counts.normal)}</span>
          {perf.counts.excluded > 0 && (
            <button
              type="button"
              className="hub-chip h-[22px] text-[11px] text-[var(--danger)]"
              data-archive-excluded-btn="true"
              onClick={() => void openExcludedBin()}
            >
              {p.excluded} {perf.counts.excluded} 份
            </button>
          )}
        </div>
      )}

      {excludeUndo && (
        <div className="hub-line mb-2 rounded-lg border border-[var(--divider)] bg-[var(--bg-panel)] px-3 py-1.5 text-[11.5px]" role="status">
          <span className="truncate">{p.excludedToast(excludeUndo.fileName)}</span>
          <button type="button" className="hub-action ml-auto text-[var(--accent)]" onClick={() => void handleUndoExclude()}>
            <RotateCcw size={12} />
            {p.undo}
          </button>
          <button type="button" className="hub-action" onClick={() => setExcludeUndo(null)}>{t.close}</button>
        </div>
      )}

      {list.map(({ key, items, label }) => (
        <section
          className="mb-3 scroll-mt-11"
          key={key}
          ref={(el) => {
            if (el) sectionsRef.current.set(key, el);
            else sectionsRef.current.delete(key);
          }}
        >
          <div className="hub-line mb-1">
            <button
              type="button"
              className="hub-action font-semibold"
              aria-expanded={!collapsed[key]}
              onClick={() => setCollapsed({ ...collapsed, [key]: !collapsed[key] })}
            >
              {collapsed[key] ? <ChevronRight size={13} /> : <ChevronDown size={13} />}
              {label} {items.length}
            </button>
            {key === "xrd" && (
              <button type="button" className="hub-action ml-auto" onClick={() => openInbox("xrd", "pending", { targetSampleId: sample.id })}>
                {HUB_COPY.xrd.goAssign}
              </button>
            )}
          </div>
          {!collapsed[key] && (
            <>
              {!items.length ? (
                <p className="hub-muted p-2">{key === "xrd" ? HUB_COPY.xrd.empty : p.noResult}</p>
              ) : (
                <div className="hub-archive-group-card">
                  {(showAll[key] ? items : items.slice(0, 4)).map((link) => {
                    if ("datasetId" in link) {
                      return <RecordRow key={link.id} link={link} sample={sample} />;
                    }
                    const fid = link.currentFileId ?? -1;
                    const digest = link.currentDigest || link.digest;
                    const isManualRep =
                      repInfo.currentManualDigest != null
                      && (digest === repInfo.currentManualDigest
                        || link.digest === repInfo.currentManualDigest
                        || Boolean(effectiveMeta?.resolvedByFileId?.[fid]?.historyDigests?.includes(repInfo.currentManualDigest)));
                    const changeKind = linkChange(link);
                    return (
                      <RecordRow
                        key={link.digest}
                        link={link}
                        sample={sample}
                        changeKind={changeKind}
                        progress={perf.progressByFileId.get(fid) ?? ""}
                        inlineMetrics={perf.inline.get(fid)}
                        metricsLoading={loadingRows && fid >= 0 && !perf.inline.has(fid)}
                        isRep={repInfo.repFileIds.has(fid)}
                        isManualRep={isManualRep}
                        currentManualRepName={repInfo.currentManualName}
                        canSetRep={key === "cycling" && repInfo.validCyclingFileIds.has(fid)}
                        onSetRep={(l) => void handleSetRep(l)}
                        onClearRep={() => void handleClearRep()}
                        onExclude={(l) => void handleExclude(l)}
                      />
                    );
                  })}
                </div>
              )}
              {items.length > 4 && (
                <button type="button" className="hub-action hub-muted mt-1" onClick={() => setShowAll({ ...showAll, [key]: !showAll[key] })}>
                  {showAll[key] ? t.less : t.all(items.length)}
                </button>
              )}
            </>
          )}
        </section>
      ))}

      {perf.counts.offline > 0 && (
        <section className="mb-3" data-archive-offline-section="true">
          <div className="hub-line mb-1">
            <button
              type="button"
              className="hub-action hub-muted font-medium"
              aria-expanded={offlineOpen}
              onClick={() => setOfflineOpen((v) => !v)}
            >
              {offlineOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
              {p.offline} {perf.counts.offline} 份
            </button>
          </div>
          {offlineOpen && (
            <div className="hub-archive-group-card">
              {perf.offline.map((link) => (
                <RecordRow
                  key={link.digest}
                  link={link}
                  sample={sample}
                  isOffline
                  onExclude={(l) => void handleExclude(l)}
                />
              ))}
            </div>
          )}
        </section>
      )}

      {sampleEcLinks.length === 0 && <p className="hub-muted p-2">{HUB_COPY.ec.empty}</p>}

      <SampleEditorDialog open={edit} editing={sample} defaultSchemeId={sample.schemeId} onOpenChange={setEdit} />

      <ExclusionBinDialog
        open={binOpen}
        onOpenChange={setBinOpen}
        filterDigests={sampleDigests}
        filterLabel={sample.name}
        rows={binRows.length > 0 ? binRows : combinedRows}
        meta={replicateMeta}
        sampleNameByFileId={sampleNameByFileId}
        onViewCurve={(row) => {
          setBinOpen(false);
          void jumpToEcFile({
            sampleId: sample.id,
            sampleName: sample.name,
            path: row.path,
            kind: row.kind,
            role: row.kind === "CV" ? "cv" : row.kind === "EIS" ? "eis" : "cycling",
          });
        }}
      />
      {binLoading && binOpen && (
        <span className="sr-only" role="status">{p.pending}</span>
      )}
    </div>
  );
}
