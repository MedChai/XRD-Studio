import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import * as Popover from "@radix-ui/react-popover";
import {
  CloudOff,
  FolderInput,
  Info,
  Pencil,
  Plus,
  RotateCcw,
  Trash2,
} from "lucide-react";
import { FloatingCapsuleDock } from "../../components/FloatingCapsuleDock";
import { CapsuleButton, CapsuleIsland } from "../../components/CapsuleIsland";
import { t as i18n } from "../../i18n";
import { ecOverviewList } from "../../services/engine";
import { useUiStore } from "../../stores";
import type { HubEcLink, HubEcRole, HubSample, HubXrdLink } from "../../types/hub";
import { useEcFolderWatchStore } from "../echem/folderWatch";
import { jumpToEcFile, jumpToXrdDataset, openComparedFiles } from "../echem/open";
import { BULK_EXCLUDE_QUICK_REASONS, ExclusionBinDialog } from "../echem/overview/ExclusionBinDialog";
import { DEFAULT_OVERVIEW_OPTIONS, resolveCellHealth, type OverviewRow } from "../echem/overview/model";
import {
  buildCustomOverviewTarget,
  encodeScopeKey,
  resolveTargetRequestScope,
} from "../echem/overview/scopeTree";
import { useOverviewStore } from "../echem/overview/store";
import { ArchiveRecordCard, XrdArchiveCard } from "./ArchiveRecordCard";
import { LocalLocations } from "./LocalLocations";
import { effectiveEcRole, HUB_COPY, type HubEcGroup } from "./copy";
import { useArchiveUndo } from "./inbox/archiveUndo";
import {
  ArchiveDualScatter,
  buildArchiveScatterPoints,
} from "./performance/ArchiveDualScatter";
import {
  buildSamplePerformance,
  linkChangeKind,
  type LinkChangeKind,
} from "./performance/buildSamplePerformance";
import { openHubOverview } from "./performance/openHubOverview";
import { FirstSampleActions, SampleEditorDialog } from "./SchemeSidebar";
import { useHubStore } from "./store";

const p = i18n.archivePerformance;

export type ArchiveTabKey = "cycling" | "rate_test" | "gitt" | "activation" | "cv" | "eis" | "xrd" | "other";

export const ARCHIVE_CORE_TABS: readonly Exclude<ArchiveTabKey, "other">[] = [
  "cycling",
  "rate_test",
  "gitt",
  "activation",
  "cv",
  "eis",
  "xrd",
];

export function resolveDefaultArchiveTab(counts: Partial<Record<ArchiveTabKey, number>>): ArchiveTabKey {
  if ((counts.cycling ?? 0) > 0) return "cycling";
  for (const key of ARCHIVE_CORE_TABS) {
    if ((counts[key] ?? 0) > 0) return key;
  }
  if ((counts.other ?? 0) > 0) return "other";
  return "cycling";
}

/** B2 严格代表电池守卫：仅常规循环、非死电池、meta 与行摘要已就绪且属于有效候选电池时才允许设代表。 */
export function canMarkArchiveRepresentative(input: {
  activeTab: ArchiveTabKey;
  isDead: boolean;
  fid: number | null;
  metaReady: boolean;
  rowsFailed: boolean;
  validCyclingFileIds: ReadonlySet<number>;
}): boolean {
  return (
    input.activeTab === "cycling"
    && !input.isDead
    && input.fid != null
    && input.metaReady
    && !input.rowsFailed
    && input.validCyclingFileIds.has(input.fid)
  );
}

function tabLabel(key: ArchiveTabKey): string {
  if (key === "xrd") return "XRD";
  return HUB_COPY.ec.groups[key];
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
  const updateEcLink = useHubStore((s) => s.updateEcLink);
  const updateXrdLink = useHubStore((s) => s.updateXrdLink);
  const watchRoot = useEcFolderWatchStore((s) => s.root);

  const replicateMeta = useOverviewStore((s) => s.replicateMeta);
  const replicateMetaStatus = useOverviewStore((s) => s.replicateMetaStatus);
  const replicateMetaRootId = useOverviewStore((s) => s.replicateMetaRootId);
  const overviewOptions = DEFAULT_OVERVIEW_OPTIONS;
  const overviewRows = useOverviewStore((s) => s.rows);
  const overviewTarget = useOverviewStore((s) => s.target);
  const ensureSampleRowsLoaded = useOverviewStore((s) => s.ensureSampleRowsLoaded);
  const loadReplicateMeta = useOverviewStore((s) => s.loadReplicateMeta);
  const annotateCells = useOverviewStore((s) => s.annotateCells);
  const setGroupRep = useOverviewStore((s) => s.setGroupRep);
  const annotationRevision = useOverviewStore((s) => s.annotationRevision);
  const showToast = useUiStore((s) => s.showToast);
  const { unlink } = useArchiveUndo();

  const paneRef = useRef<HTMLDivElement>(null);

  const effectiveRootId = rootId ?? watchRoot?.id ?? null;
  const effectiveRootName = watchRoot?.path ? (watchRoot.path.split(/[\\/]/).pop() || watchRoot.path) : p.wholeFolder;
  const effectiveVersion = watchRoot && watchRoot.id === effectiveRootId ? watchRoot.version : (unreadSummary?.version ?? 1);
  const effectiveSeenRevision = watchRoot && watchRoot.id === effectiveRootId
    ? Math.max(watchRoot.seenRevision, unreadSummary?.seenRevision ?? 0)
    : (unreadSummary?.seenRevision ?? 0);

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
      overviewOptions,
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

  // Archive metrics always use default options, even when the overview is aligned to C100.
  const combinedRows = loadedRows;

  const rowByFileId = useMemo(
    () => new Map(combinedRows.map((r) => [r.fileId, r])),
    [combinedRows],
  );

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

  // 仅保留手动代表（绝不出现自动代表）
  const repInfo = useMemo(() => {
    const manualRepFileIds = new Set<number>();
    const validCyclingFileIds = new Set<number>();
    for (const cond of perf.conditions) {
      const g = cond.group;
      if (g.rep && (g.repSource === "manual_group" || g.repSource === "manual_star")) {
        manualRepFileIds.add(g.rep.row.fileId);
      }
      for (const m of g.members) {
        if (m.status === "valid" && !m.unreachedCutoff && m.healthFlag !== "dead") {
          validCyclingFileIds.add(m.row.fileId);
        }
      }
    }
    const groupKey = `hub:${sample.id}`;
    const pref = effectiveMeta?.groupPrefs?.[groupKey];
    const currentManualDigest = pref?.repDigest ?? null;
    if (currentManualDigest) {
      for (const l of perf.normal) {
        if (l.currentFileId == null) continue;
        const fid = l.currentFileId;
        const matched =
          (l.currentDigest || l.digest) === currentManualDigest
          || l.digest === currentManualDigest
          || Boolean(effectiveMeta?.resolvedByFileId?.[fid]?.historyDigests?.includes(currentManualDigest));
        if (matched && validCyclingFileIds.has(fid)) {
          manualRepFileIds.add(fid);
        }
      }
    }
    return {
      manualRepFileIds,
      validCyclingFileIds,
      groupKey,
      currentManualDigest,
    };
  }, [perf.conditions, perf.normal, sample.id, effectiveMeta]);

  const [binOpen, setBinOpen] = useState(false);
  const [binRows, setBinRows] = useState<OverviewRow[]>([]);
  const [binLoading, setBinLoading] = useState(false);

  const sampleDigests = useMemo(() => {
    const set = new Set<string>();
    for (const l of perf.excluded) {
      if (l.currentDigest || l.digest) set.add(l.currentDigest || l.digest);
      if (l.currentFileId != null) {
        const res = effectiveMeta?.resolvedByFileId?.[l.currentFileId];
        if (res?.matchedDigest) set.add(res.matchedDigest);
      }
    }
    return [...set];
  }, [perf.excluded, effectiveMeta]);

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

  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [excludeUndo, setExcludeUndo] = useState<{
    rootId: number; fileName: string; items: { digest: string; fileName: string; relativePath?: string }[];
  } | null>(null);
  const [excluding, setExcluding] = useState(false);
  const handleExclude = useCallback(async (links: HubEcLink[], reason = "") => {
    if (effectiveRootId == null) return showToast("error", p.needWatchFolder);
    if (!links.length || excluding) return;
    const unique = new Map(links.map(l => [l.currentDigest || l.digest, l]));
    const items = [...unique].map(([digest, l]) => ({ digest, fileName: l.lastFileName,
      relativePath: l.currentRelPath || l.lastRelPath || undefined }));
    setExcluding(true);
    try {
      const res = await annotateCells(items.map(item => ({ ...item, excluded: true, excludeReason: reason })), effectiveRootId);
      if (!res.ok) return showToast("error", res.error || p.excludeFailed);
      const fileName = items.length === 1 ? items[0].fileName : i18n.hubActions.bulk(items.length);
      setExcludeUndo({ items, fileName, rootId: effectiveRootId });
      setSelected(new Set());
      if (fullRootTarget) void loadReplicateMeta(fullRootTarget);
      void refreshUnreadSummary();
    } finally { setExcluding(false); }
  }, [excluding, effectiveRootId, annotateCells, showToast, fullRootTarget, loadReplicateMeta, refreshUnreadSummary]);

  const handleUndoExclude = useCallback(async () => {
    if (!excludeUndo || effectiveRootId == null) return;
    const target = excludeUndo;
    const res = await annotateCells(target.items.map(item => ({ ...item, excluded: false })), target.rootId);
    if (!res.ok) {
      showToast("error", res.error || p.undoExcludeFailed);
      return;
    }
    setExcludeUndo(null);
    showToast("success", p.restoredToast(target.fileName));
    if (fullRootTarget) void loadReplicateMeta(fullRootTarget);
    void refreshUnreadSummary();
  }, [excludeUndo, effectiveRootId, annotateCells, showToast, fullRootTarget, loadReplicateMeta, refreshUnreadSummary]);

  const handleToggleRep = useCallback(async (link: HubEcLink) => {
    const fid = link.currentFileId;
    const isCurrentlyRep = fid != null && repInfo.manualRepFileIds.has(fid);
    if (
      !metaReady
      || metaFailed
      || rowsFailed
      || fid == null
      || (!isCurrentlyRep && !repInfo.validCyclingFileIds.has(fid))
    ) {
      showToast("error", p.repUnavailable);
      return;
    }
    const digest = link.currentDigest || link.digest;
    const res = await setGroupRep({
      groupKey: repInfo.groupKey,
      repDigest: isCurrentlyRep ? null : digest,
    });
    if (!res.ok) {
      showToast("error", res.error || (isCurrentlyRep ? p.clearRepFailed : p.setRepFailed));
      return;
    }
    if (fullRootTarget) {
      try {
        await loadReplicateMeta(fullRootTarget);
      } catch {
        showToast("error", p.repRefreshFailed);
        return;
      }
      const after = useOverviewStore.getState();
      if (after.replicateMetaStatus === "error") {
        showToast("error", after.replicateMetaError || p.repRefreshFailed);
        return;
      }
    }
    showToast("success", isCurrentlyRep ? p.repCleared : p.repSet(link.lastFileName));
  }, [
    repInfo.manualRepFileIds,
    repInfo.validCyclingFileIds,
    repInfo.groupKey,
    metaReady,
    metaFailed,
    rowsFailed,
    setGroupRep,
    showToast,
    fullRootTarget,
    loadReplicateMeta,
  ]);

  const scheme = schemes.find((sc) => sc.id === sample.schemeId);
  const [edit, setEdit] = useState(false);
  const [infoOpen, setInfoOpen] = useState(false);
  const [offlineOpen, setOfflineOpen] = useState(false);
  const [changeFilter, setChangeFilter] = useState<"all" | "updated" | "new">("all");
  const [markingSeen, setMarkingSeen] = useState(false);
  const [hoveredFileId, setHoveredFileId] = useState<number | null>(null);
  const [focusedFileId, setFocusedFileId] = useState<number | null>(null);
  const focusTimerRef = useRef<number | null>(null);

  useEffect(() => () => {
    if (focusTimerRef.current != null) window.clearTimeout(focusTimerRef.current);
  }, []);

  const linkChange = useCallback((link: HubEcLink): LinkChangeKind => {
    const fid = link.currentFileId;
    const mapped = fid != null ? perf.changeKindByFileId.get(fid) : undefined;
    return mapped ?? perf.linkChangeKinds.get(link.digest) ?? linkChangeKind(link);
  }, [perf.changeKindByFileId, perf.linkChangeKinds]);

  // 按分类统计全部正常记录
  const groupedRecords = useMemo(() => {
    const byTab: Record<ArchiveTabKey, HubEcLink[]> = {
      cycling: [],
      rate_test: [],
      gitt: [],
      activation: [],
      cv: [],
      eis: [],
      xrd: [],
      other: [],
    };
    for (const l of perf.normal) {
      const grp: HubEcGroup = effectiveEcRole(l.role, l.summary?.programType, l.kind);
      byTab[grp].push(l);
    }
    return byTab;
  }, [perf.normal]);

  const tabCounts = useMemo<Record<ArchiveTabKey, number>>(() => ({
    cycling: groupedRecords.cycling.length,
    rate_test: groupedRecords.rate_test.length,
    gitt: groupedRecords.gitt.length,
    activation: groupedRecords.activation.length,
    cv: groupedRecords.cv.length,
    eis: groupedRecords.eis.length,
    xrd: sampleXrdLinks.length,
    other: groupedRecords.other.length,
  }), [groupedRecords, sampleXrdLinks.length]);

  const defaultTab = useMemo(() => resolveDefaultArchiveTab(tabCounts), [tabCounts]);
  const [userPickedTab, setUserPickedTab] = useState<ArchiveTabKey | null>(null);
  const activeTab: ArchiveTabKey = userPickedTab ?? defaultTab;

  const visibleTabs = useMemo<ArchiveTabKey[]>(() => {
    const tabs: ArchiveTabKey[] = [...ARCHIVE_CORE_TABS];
    if (tabCounts.other > 0 || activeTab === "other") tabs.push("other");
    return tabs;
  }, [tabCounts.other, activeTab]);

  // 散点图数据（全样品常规循环正常记录，不受 changeFilter 限制以便完整预览同批分布）
  const scatterPoints = useMemo(() => {
    return buildArchiveScatterPoints(
      groupedRecords.cycling.map((link) => {
        const fid = link.currentFileId;
        const row = fid != null ? rowByFileId.get(fid) : undefined;
        return {
          link,
          row,
          isRep: fid != null && repInfo.manualRepFileIds.has(fid),
          changeKind: linkChange(link),
        };
      }),
    );
  }, [groupedRecords.cycling, rowByFileId, repInfo.manualRepFileIds, linkChange]);

  // 当前激活分类的卡片（健康评估 + 排序：置顶 > 手动代表 > 正常 > 死电池沉底）
  const activeEcCards = useMemo(() => {
    if (activeTab === "xrd") return [];
    const source = groupedRecords[activeTab];
    const filtered = changeFilter === "all"
      ? source
      : source.filter((l) => linkChange(l) === changeFilter);

    return filtered
      .map((link) => {
        const fid = link.currentFileId;
        const row = fid != null ? rowByFileId.get(fid) : undefined;
        const health = row && row.state === "ok"
          ? resolveCellHealth(row)
          : {
              flag: link.summary?.healthFlag ?? (link.summary?.terminalStatus === "no_discharge" ? "no_discharge" : "ok"),
              reasons: Array.isArray(link.summary?.healthReasons) ? link.summary.healthReasons : [],
            };
        const isNoDischarge = Boolean(row?.hasNoDischarge) || health.flag === "no_discharge" || link.summary?.terminalStatus === "no_discharge";
        const isDead = isNoDischarge || health.flag === "dead";
        const isRep = fid != null && repInfo.manualRepFileIds.has(fid) && !isDead;
        const canSetRep = canMarkArchiveRepresentative({
          activeTab,
          isDead,
          fid,
          metaReady,
          rowsFailed,
          validCyclingFileIds: repInfo.validCyclingFileIds,
        });
        return {
          link,
          row,
          fid,
          changeKind: linkChange(link),
          isDead,
          isNoDischarge,
          healthReasons: health.reasons,
          isRep,
          canSetRep,
        };
      })
      .sort((a, b) => {
        if (a.isDead !== b.isDead) return a.isDead ? 1 : -1;
        if (a.link.isPrimary !== b.link.isPrimary) return a.link.isPrimary ? -1 : 1;
        if (a.isRep !== b.isRep) return a.isRep ? -1 : 1;
        return b.link.addedAt.localeCompare(a.link.addedAt);
      });
  }, [activeTab, groupedRecords, changeFilter, linkChange, rowByFileId, repInfo.manualRepFileIds, repInfo.validCyclingFileIds, metaReady, rowsFailed]);

  useEffect(() => { setSelected(new Set()); }, [sample.id, activeTab, changeFilter, effectiveRootId]);
  const selectedLinks = activeTab === "cycling" ? activeEcCards.map(c => c.link).filter(l =>
    l.online && l.currentPath && !l.excluded && selected.has(l.currentDigest || l.digest)) : [];
  const activeDeadCount = useMemo(
    () => activeEcCards.filter((c) => c.isDead).length,
    [activeEcCards],
  );

  const sortedXrdLinks = useMemo(
    () => [...sampleXrdLinks].sort((a, b) => Number(b.isPrimary) - Number(a.isPrimary) || b.addedAt.localeCompare(a.addedAt)),
    [sampleXrdLinks],
  );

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

  const origin = useMemo(() => ({ sampleId: sample.id, sampleName: sample.name }), [sample.id, sample.name]);

  const handleOpenEcLink = useCallback((link: HubEcLink) => {
    void jumpToEcFile({
      ...origin,
      path: link.currentPath,
      kind: link.kind,
      role: effectiveEcRole(link.role, link.summary?.programType, link.kind),
    });
  }, [origin]);

  const handleOpenCurveByFileId = useCallback((fileId: number) => {
    const hit = perf.normal.find((l) => l.currentFileId === fileId);
    if (hit) handleOpenEcLink(hit);
  }, [perf.normal, handleOpenEcLink]);

  const handleLocateFile = useCallback((fileId: number) => {
    if (activeTab !== "cycling") setUserPickedTab("cycling");
    if (changeFilter !== "all") setChangeFilter("all");
    setFocusedFileId(fileId);
    if (focusTimerRef.current != null) window.clearTimeout(focusTimerRef.current);
    focusTimerRef.current = window.setTimeout(() => setFocusedFileId(null), 1800);
    window.requestAnimationFrame(() => {
      const card = paneRef.current?.querySelector(`[data-archive-file-id="${fileId}"]`);
      if (card && typeof card.scrollIntoView === "function") {
        card.scrollIntoView({ behavior: "smooth", block: "nearest" });
      }
    });
  }, [activeTab, changeFilter]);

  const handleToggleEcPin = useCallback((link: HubEcLink) => {
    void updateEcLink({ digest: link.digest, isPrimary: !link.isPrimary });
  }, [updateEcLink]);

  const handleMoveEcRole = useCallback((link: HubEcLink, role: HubEcRole) => {
    void updateEcLink({ digest: link.digest, role });
  }, [updateEcLink]);

  const handleToggleXrdPin = useCallback((link: HubXrdLink) => {
    void updateXrdLink({ id: link.id, isPrimary: !link.isPrimary });
  }, [updateXrdLink]);

  const references = refs
    .filter((r) => r.sampleId === sample.id)
    .map((r) => `${schemes.find((sc) => sc.id === r.schemeId)?.name ?? ""} · ${r.refLabel}`)
    .filter(Boolean);

  const hasSampleMeta = Boolean(sample.formula?.trim() || sample.processNote?.trim() || references.length > 0);
  const sampleDotColor = sample.color || scheme?.color || "var(--accent)";

  const handleRetryRows = useCallback(() => {
    if (fullRootTarget && metaFailed) void loadReplicateMeta(fullRootTarget);
    setRetryTick((x) => x + 1);
  }, [fullRootTarget, metaFailed, loadReplicateMeta]);

  return (
    <div ref={paneRef} className="hub-archive-pane min-w-0 flex-1 overflow-y-auto px-4 pb-6 pt-0">
      {/* ① 顶部双联液态玻璃悬浮样品头（与左侧 36px 导航胶囊水平齐平） */}
      <header className="hub-archive-floating-bar" data-archive-floating-header="true">
        <CapsuleIsland size="sm" className="hub-pill hub-archive-header-info">
          <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: sampleDotColor }} aria-hidden="true" />
          <h2 className="truncate text-[13.5px] font-semibold text-[var(--text-primary)]" title={sample.name}>
            {sample.name}
          </h2>
          {scheme && (
            <span className="hub-inline-chip shrink-0" title={scheme.name}>
              {scheme.name}
            </span>
          )}
          <LocalLocations compact target={{ sampleId: sample.id }} />
          <Popover.Root open={infoOpen} onOpenChange={setInfoOpen}>
            <Popover.Trigger asChild>
              <button
                type="button"
                className="hub-action h-6 shrink-0 gap-1 px-1.5 text-[11px] text-[var(--text-secondary)]"
                data-archive-info-trigger="true"
                title={hasSampleMeta ? p.sampleInfoBtn : p.sampleInfoEmpty}
              >
                <Info size={12} />
                <span className="hub-archive-info-label">{hasSampleMeta ? p.sampleInfoBtn : p.sampleInfoEmpty}</span>
              </button>
            </Popover.Trigger>
            <Popover.Portal>
              <Popover.Content align="start" sideOffset={6} className="hub-popup z-40 w-[320px] p-3 text-[12px]">
                <div className="mb-2 flex items-center justify-between gap-2">
                  <span className="font-semibold text-[var(--text-primary)]">{sample.name}</span>
                  <button
                    type="button"
                    className="hub-action h-6 px-2 text-[11px] text-[var(--accent)]"
                    onClick={() => { setInfoOpen(false); setEdit(true); }}
                  >
                    <Pencil size={11} />
                    {HUB_COPY.sample.edit}
                  </button>
                </div>
                <div className="flex flex-col gap-1.5 text-[11.5px]">
                  <div>
                    <span className="hub-muted">{HUB_COPY.sample.formulaLabel}：</span>
                    <span className="text-[var(--text-primary)]">{sample.formula?.trim() || HUB_COPY.sample.formulaEmpty}</span>
                  </div>
                  <div>
                    <span className="hub-muted">{HUB_COPY.sample.processLabel}：</span>
                    <span className="text-[var(--text-primary)]">{sample.processNote?.trim() || HUB_COPY.sample.processEmpty}</span>
                  </div>
                  {references.length > 0 && (
                    <div>
                      <span className="hub-muted">{HUB_COPY.sample.referencedBy}</span>
                      <span className="text-[var(--text-primary)]">{references.join("、")}</span>
                    </div>
                  )}
                </div>
              </Popover.Content>
            </Popover.Portal>
          </Popover.Root>
        </CapsuleIsland>

        <CapsuleIsland size="sm" className="hub-pill hub-archive-header-actions">
          {scheme && (
            <CapsuleButton
              onClick={() => openHubOverview({ schemeId: scheme.id, schemeName: scheme.name })}
            >
              {p.same}
            </CapsuleButton>
          )}
          <CapsuleButton onClick={() => setEdit(true)} title={HUB_COPY.sample.edit}>
            <Pencil size={12} />
            <span>{p.sampleEditShort}</span>
          </CapsuleButton>
          <CapsuleButton onClick={() => openInbox("ec", "pending", { targetSampleId: sample.id })} title={HUB_COPY.ec.goAssign}>
            <FolderInput size={12} />
            <span>{p.goInboxShort}</span>
          </CapsuleButton>
          <CapsuleButton
            primary
            onClick={() => openHubOverview({ sample })}
          >
            {p.sample}
          </CapsuleButton>
        </CapsuleIsland>
      </header>

      {/* ② 左右双预览散点图（切到非循环分类时自动折叠为紧凑细栏） */}
      <ArchiveDualScatter
        sampleId={sample.id}
        activeGroup={activeTab}
        points={scatterPoints}
        loading={metaLoading || loadingRows}
        failed={metaFailed || rowsFailed}
        hoveredFileId={hoveredFileId}
        onHoverFile={setHoveredFileId}
        onLocateFile={handleLocateFile}
        onOpenCurve={handleOpenCurveByFileId}
        onRetry={handleRetryRows}
      />

      {/* ③ 统一分类切换与变化筛选栏 */}
      <nav className="hub-archive-tabbar" aria-label={p.categoryNavAria} data-archive-unified-bar="true">
        <div className="hub-archive-tabs" role="tablist">
          {visibleTabs.map((key) => {
            const count = tabCounts[key];
            const selected = activeTab === key;
            return (
              <button
                key={key}
                type="button"
                role="tab"
                aria-selected={selected}
                className="hub-archive-tab"
                data-archive-tab={key}
                data-empty={count === 0 ? "true" : undefined}
                onClick={() => setUserPickedTab(key)}
              >
                <span title={tabLabel(key)}>{p.compact.tabs[key]}</span>
                <span className="hub-archive-tab-count">{count}</span>
              </button>
            );
          })}
        </div>

        <div className="hub-archive-bar-right">
          {activeTab !== "xrd" && (perf.updatedCount > 0 || perf.newCount > 0) && (
            <div className="flex items-center gap-1" data-archive-change-filter="true">
              <button
                type="button"
                className="hub-chip h-[22px] px-1.5 text-[11px]"
                aria-pressed={changeFilter === "all"}
                data-archive-filter="all"
                onClick={() => setChangeFilter("all")}
              >
                {p.filterAll}
              </button>
              {perf.updatedCount > 0 && (
                <button
                  type="button"
                  className="hub-chip h-[22px] px-1.5 text-[11px]"
                  aria-pressed={changeFilter === "updated"}
                  data-archive-filter="updated"
                  onClick={() => setChangeFilter(changeFilter === "updated" ? "all" : "updated")}
                >
                  {p.compact.updateCount(perf.updatedCount)}
                </button>
              )}
              {perf.newCount > 0 && (
                <button
                  type="button"
                  className="hub-chip h-[22px] px-1.5 text-[11px]"
                  aria-pressed={changeFilter === "new"}
                  data-archive-filter="new"
                  onClick={() => setChangeFilter(changeFilter === "new" ? "all" : "new")}
                >
                  {p.badgeNew(perf.newCount)}
                </button>
              )}
            </div>
          )}

          {unreadFileItems.length > 0 && (
            <button
              type="button"
              className="hub-action h-[22px] px-1.5 text-[11px] text-[var(--accent)]"
              disabled={markingSeen}
              data-archive-mark-seen="true"
              title={p.markSampleSeen}
              onClick={() => void handleMarkSampleSeen()}
            >
              {p.compact.markSeen}
            </button>
          )}

          {activeTab === "xrd" && (
            <button
              type="button"
              className="hub-action h-[22px] px-1.5 text-[11px] text-[var(--accent)]"
              onClick={() => openInbox("xrd", "pending", { targetSampleId: sample.id })}
            >
              <Plus size={12} />
              {p.linkXrdShort}
            </button>
          )}

          {perf.counts.excluded > 0 && (
            <button
              type="button"
              className="hub-chip h-[22px] px-1.5 text-[11px]"
              data-archive-open-bin="true"
              onClick={() => void openExcludedBin()}
            >
              <Trash2 size={11} />
              <span>{p.compact.bin}</span>
              <span className="tabular-nums opacity-75">{perf.counts.excluded}</span>
            </button>
          )}

          {perf.counts.offline > 0 && (
            <button
              type="button"
              className="hub-chip h-[22px] px-1.5 text-[11px]"
              aria-pressed={offlineOpen}
              data-archive-offline-toggle="true"
              onClick={() => setOfflineOpen((v) => !v)}
            >
              <CloudOff size={11} />
              <span>{p.compact.offline}</span>
              <span className="tabular-nums opacity-75">{perf.counts.offline}</span>
            </button>
          )}
        </div>
      </nav>

      {/* 撤销剔除轻提示 */}
      {excludeUndo && (
        <div className="hub-archive-undo-bar" role="status" data-archive-exclude-undo="true">
          <span className="truncate">{p.excludedToast(excludeUndo.fileName)}</span>
          <button
            type="button"
            className="hub-action h-6 px-2 text-[11.5px] font-medium text-[var(--accent)]"
            onClick={() => void handleUndoExclude()}
          >
            <RotateCcw size={11} />
            {p.undo}
          </button>
        </div>
      )}

      {/* ④ 当前激活分类的长方形卡片网格 */}
      {activeTab === "xrd" ? (
        sortedXrdLinks.length > 0 ? (
          <div className="hub-archive-card-grid" data-archive-grid="xrd">
            {sortedXrdLinks.map((link) => (
              <XrdArchiveCard
                key={link.id}
                link={link}
                onOpen={(datasetId) => jumpToXrdDataset(datasetId, origin)}
                onTogglePrimary={handleToggleXrdPin}
                onUnlink={(l) => void unlink(l)}
              />
            ))}
          </div>
        ) : (
          <div className="hub-archive-empty-box" data-archive-empty="xrd">
            <p className="text-[12.5px] text-[var(--text-secondary)]">{HUB_COPY.xrd.empty}</p>
            <button
              type="button"
              className="hub-action mt-2 text-[12px] text-[var(--accent)]"
              onClick={() => openInbox("xrd", "pending", { targetSampleId: sample.id })}
            >
              <Plus size={13} />
              {HUB_COPY.xrd.goAssign}
            </button>
          </div>
        )
      ) : activeEcCards.length > 0 ? (
        <>
          <div className="hub-archive-card-grid" data-archive-grid={activeTab}>
            {activeEcCards.map((item) => (
              <ArchiveRecordCard
                key={item.link.digest}
                link={item.link}
                row={item.row}
                group={activeTab}
                changeKind={item.changeKind}
                progress={item.fid != null ? perf.progressByFileId.get(item.fid) : undefined}
                mismatch={item.fid != null && perf.mismatchByFileId.has(item.fid)}
                isRep={item.isRep}
                isDead={item.isDead}
                isNoDischarge={item.isNoDischarge}
                healthReasons={item.healthReasons}
                canSetRep={item.canSetRep}
                pending={loadingRows && item.fid != null && !item.row && item.link.summary?.firstSqDischarge == null}
                failed={rowsFailed && item.fid != null && !item.row && item.link.summary?.firstSqDischarge == null}
                hovered={item.fid != null && hoveredFileId === item.fid}
                focused={item.fid != null && focusedFileId === item.fid}
                onHover={setHoveredFileId}
                onOpenCurve={handleOpenEcLink}
                onTogglePin={handleToggleEcPin}
                onToggleRep={(l) => void handleToggleRep(l)}
                onExclude={(l) => void handleExclude([l])}
                selected={selected.has(item.link.currentDigest || item.link.digest)}
                selecting={selectedLinks.length > 0}
                onSelect={activeTab === "cycling" && item.link.online && !!item.link.currentPath ? () => setSelected(prev => {
                  const next = new Set(prev);
                  const digest = item.link.currentDigest || item.link.digest;
                  if (!next.delete(digest)) next.add(digest);
                  return next;
                }) : undefined}
                onUnlink={(l) => void unlink(l)}
                onMoveRole={handleMoveEcRole}
                onRetry={handleRetryRows}
              />
            ))}
          </div>
          {activeDeadCount > 0 && activeDeadCount < activeEcCards.length && (
            <p className="mt-2 px-1 text-[11px] text-[var(--text-tertiary)]">
              {p.deadSectionNote(activeDeadCount)}
            </p>
          )}
        </>
      ) : (
        <div className="hub-archive-empty-box" data-archive-empty={activeTab}>
          <p className="text-[12.5px] text-[var(--text-secondary)]">
            {changeFilter !== "all" ? p.filterEmpty : p.tabEmpty(tabLabel(activeTab))}
          </p>
          {changeFilter !== "all" ? (
            <button
              type="button"
              className="hub-action mt-2 text-[12px] text-[var(--accent)]"
              onClick={() => setChangeFilter("all")}
            >
              {p.filterAll}
            </button>
          ) : (
            <button
              type="button"
              className="hub-action mt-2 text-[12px] text-[var(--accent)]"
              onClick={() => openInbox("ec", "pending", { targetSampleId: sample.id })}
            >
              <FolderInput size={13} />
              {HUB_COPY.ec.goAssign}
            </button>
          )}
        </div>
      )}

      {/* 离线记录展开区（点击工具栏「暂时找不到 N」展开） */}
      {offlineOpen && perf.counts.offline > 0 && (
        <section className="mt-4" data-archive-offline-section="true">
          <div className="mb-2 flex items-center gap-1.5 text-[11.5px] font-medium text-[var(--text-secondary)]">
            <CloudOff size={13} />
            <span>{p.offline}（{p.files(perf.counts.offline)}）</span>
          </div>
          <div className="hub-archive-card-grid">
            {perf.offline.map((link) => {
              const grp = effectiveEcRole(link.role, link.summary?.programType, link.kind);
              const healthFlag = link.summary?.healthFlag ?? "ok";
              const isNoDischarge = healthFlag === "no_discharge" || link.summary?.terminalStatus === "no_discharge";
              const isDead = isNoDischarge || healthFlag === "dead";
              return (
                <ArchiveRecordCard
                  key={link.digest}
                  link={link}
                  group={grp}
                  changeKind="seen"
                  isRep={false}
                  isDead={isDead}
                  isNoDischarge={isNoDischarge}
                  healthReasons={Array.isArray(link.summary?.healthReasons) ? link.summary.healthReasons : []}
                  canSetRep={false}
                  pending={false}
                  failed={false}
                  hovered={false}
                  focused={false}
                  offline
                  onHover={setHoveredFileId}
                  onOpenCurve={handleOpenEcLink}
                  onTogglePin={handleToggleEcPin}
                  onUnlink={(l) => void unlink(l)}
                  onMoveRole={handleMoveEcRole}
                />
              );
            })}
          </div>
        </section>
      )}

      <SampleEditorDialog open={edit} editing={sample} defaultSchemeId={sample.schemeId} onOpenChange={setEdit} />

      {selectedLinks.length > 0 && <FloatingCapsuleDock position="bottom" align="center" offsetPx={12}>
        <CapsuleIsland size="md" tone="dark" className="hub-island" data-archive-selection-dock="true">
          <span className="px-2 tabular-nums">{i18n.slimOverview.selectedCount(selectedLinks.length)}</span>
          <CapsuleButton tone="dark" disabled={excluding} onClick={() => void openComparedFiles(selectedLinks.map(l => ({
            path: l.currentPath!, kind: l.kind, digest: l.currentDigest || l.digest,
          })), origin)}>{selectedLinks.length > 1 ? i18n.slimOverview.compareCurves : p.curveShort}</CapsuleButton>
          <Popover.Root>
            <Popover.Trigger asChild><CapsuleButton tone="dark" disabled={excluding}>{i18n.slimOverview.moveToTrash}</CapsuleButton></Popover.Trigger>
            <Popover.Portal><Popover.Content side="top" sideOffset={8} className="hub-popup flex max-w-xs flex-wrap gap-1">
              <strong className="w-full">{i18n.slimOverview.chooseExcludeReason}</strong>
              {BULK_EXCLUDE_QUICK_REASONS.map(reason => <Popover.Close key={reason} className="hub-chip"
                onClick={() => void handleExclude(selectedLinks, reason)}>{reason}</Popover.Close>)}
            </Popover.Content></Popover.Portal>
          </Popover.Root>
          <CapsuleButton tone="dark" onClick={() => setSelected(new Set())}>{HUB_COPY.sample.cancel}</CapsuleButton>
        </CapsuleIsland>
      </FloatingCapsuleDock>}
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
