/** 收件箱乐观更新与精准回滚纯函数（零延迟移除卡片 + 计数同步 + 失败按项回滚）。 */

import type {
  HubEcLink,
  HubIgnoreReasonCode,
  HubInboxCluster,
  HubInboxCounts,
  HubInboxEcItem,
  HubInboxPayload,
  HubInboxXrdItem,
  HubUnlinkedCountPayload,
} from "../../types/hub";

export interface OptimisticTargetState {
  inbox: HubInboxPayload | null;
  ecLinks: HubEcLink[];
  unlinkedCount: HubUnlinkedCountPayload;
  selectedItemKeys: string[];
  selectionAnchorKey: string | null;
  drawerClusterKey: string | null;
}

export type OptimisticPatch = Partial<OptimisticTargetState>;

export interface OptimisticResult {
  patch: OptimisticPatch;
  rollback: (current: OptimisticTargetState) => OptimisticPatch;
}

function buildUnlinkedFromCounts(
  inbox: HubInboxPayload,
  counts: HubInboxCounts,
): HubUnlinkedCountPayload {
  return {
    rootId: inbox.rootId ?? null,
    rootPath: inbox.rootPath,
    physicalPendingEcCount: counts.ecPhysicalPending,
    shaDupSkippedCount: counts.ecShaDupSkipped,
    totalPendingEcCount: counts.ecPending,
    noDischargePendingCount: counts.ecNoDischargePending,
    deadPendingCount: counts.ecDeadPending,
    snapshotDupPendingCount: counts.ecSnapshotDupPending,
    snapshotDupAllPendingCount: counts.ecSnapshotDupAllPending,
    strictValidPendingEcCount: counts.ecValidPending,
    validPendingEcCount: counts.ecValidPending,
    pendingXrdCount: counts.xrdPending,
    ignoredEcCount: counts.ecIgnored,
    excludedUnlinkedEcCount: counts.excludedUnlinkedEcCount ?? 0,
  };
}

function normFolderKey(folderPath?: string | null): string {
  return (folderPath || "").replace(/\\/g, "/").replace(/^\/+|\/+$/g, "").toLowerCase();
}

/** Rebuild ecClusters by (state, folder) to keep pending/linked/ignored views consistent in-flight (M3). */
function rebuildEcClusters(
  ecItems: HubInboxEcItem[],
  prevClusters: HubInboxCluster[],
): { ecItems: HubInboxEcItem[]; ecClusters: HubInboxCluster[] } {
  const prevByKey = new Map(prevClusters.map((c) => [c.clusterKey, c]));
  const groups = new Map<string, { state: string; folderNorm: string; members: HubInboxEcItem[] }>();

  for (const item of ecItems) {
    if (item.state === "excluded") continue;
    const state = item.state || "pending";
    const folderNorm = normFolderKey(item.folderPath);
    const groupId = `${state}::${folderNorm || "__root__"}`;
    let entry = groups.get(groupId);
    if (!entry) {
      entry = { state, folderNorm, members: [] };
      groups.set(groupId, entry);
    }
    entry.members.push(item);
  }

  const keyByItemKey = new Map<string, string>();
  const usedClusterKeys = new Set<string>();
  const clusters: HubInboxCluster[] = [];

  for (const [canonicalKey, { members }] of groups.entries()) {
    // Preserve an existing custom clusterKey (e.g. from legacy fixtures without a state:: prefix) if all members already share it uniquely.
    const existingKeys = new Set(members.map((m) => m.clusterKey).filter(Boolean));
    const singleExisting = existingKeys.size === 1 ? [...existingKeys][0] : null;
    const isStatePrefixed = Boolean(singleExisting && /^(pending|linked|ignored)::/.test(singleExisting));
    const clusterKey =
      singleExisting && !isStatePrefixed && prevByKey.has(singleExisting) && !usedClusterKeys.has(singleExisting)
        ? singleExisting
        : canonicalKey;
    usedClusterKeys.add(clusterKey);

    const prevMeta = prevByKey.get(clusterKey) ?? prevByKey.get(canonicalKey);
    const folderPath = members[0].folderPath || "";
    const title = prevMeta?.title || (folderPath ? folderPath.split("/").pop() || folderPath : "根目录直属文件");
    const subtitle = prevMeta?.subtitle || folderPath || "根目录";

    const programCounts: Record<string, number> = {};
    const rateSet = new Set<string>();
    let validCount = 0;
    let deadOrEmptyCount = 0;
    let snapshotDupCount = 0;

    for (const m of members) {
      keyByItemKey.set(m.itemKey, clusterKey);
      const s = m.summary;
      const pt = String(s?.programType || (m.kind === "CV" || m.kind === "EIS" ? m.kind.toLowerCase() : "unknown"));
      programCounts[pt] = (programCounts[pt] ?? 0) + 1;
      const rl = String(s?.plannedRateLabel || "").trim();
      if (rl) rateSet.add(rl);
      const hf = s?.healthFlag;
      if (hf === "no_discharge" || hf === "dead") {
        deadOrEmptyCount++;
      } else if (m.snapshotRole !== "duplicate") {
        validCount++;
      }
      if (m.snapshotRole === "duplicate") snapshotDupCount++;
    }

    clusters.push({
      clusterKey,
      title,
      subtitle,
      itemKeys: members.map((m) => m.itemKey),
      hasConflictHint: prevMeta?.hasConflictHint ?? false,
      conflictHint: prevMeta?.conflictHint ?? "",
      programCounts,
      rateLabels: [...rateSet].sort(),
      validCount,
      deadOrEmptyCount,
      snapshotDupCount,
    });
  }

  const nextEcItems = ecItems.map((item) => {
    const nextKey = keyByItemKey.get(item.itemKey);
    return nextKey && nextKey !== item.clusterKey ? { ...item, clusterKey: nextKey } : item;
  });

  return { ecItems: nextEcItems, ecClusters: clusters };
}

export function recomputeInboxLedger(
  inbox: HubInboxPayload,
  ecItems: HubInboxEcItem[],
  xrdItems: HubInboxXrdItem[],
): { inbox: HubInboxPayload; unlinkedCount: HubUnlinkedCountPayload } {
  let ecPending = 0;
  let ecPhysicalPending = 0;
  let ecLinked = 0;
  let ecIgnored = 0;
  let ecExcludedUnlinked = 0;
  let ecSnapshotDupPending = 0;
  let ecValidPending = 0;

  const noDischargeKeys: string[] = [];
  const deadCellKeys: string[] = [];
  const snapshotDupKeys: string[] = [];

  for (const item of ecItems) {
    if (item.state === "linked") {
      ecLinked++;
    } else if (item.state === "ignored") {
      ecIgnored++;
    } else if (item.state === "excluded") {
      ecExcludedUnlinked++;
    } else {
      ecPending++;
      ecPhysicalPending += item.dupFileCount ?? 1;
      const hf = item.summary?.healthFlag;
      const isSnapDup = item.snapshotRole === "duplicate";
      if (isSnapDup) snapshotDupKeys.push(item.itemKey);
      if (hf === "no_discharge") {
        noDischargeKeys.push(item.itemKey);
      } else if (hf === "dead") {
        deadCellKeys.push(item.itemKey);
      } else if (isSnapDup) {
        ecSnapshotDupPending++;
      } else {
        ecValidPending++;
      }
    }
  }

  let xrdPending = 0;
  let xrdLinked = 0;
  let xrdIgnored = 0;
  for (const item of xrdItems) {
    if (item.state === "linked") xrdLinked++;
    else if (item.state === "ignored") xrdIgnored++;
    else xrdPending++;
  }

  const counts: HubInboxCounts = {
    ecPhysicalPending,
    ecShaDupSkipped: Math.max(0, ecPhysicalPending - ecPending),
    ecPending,
    ecLinked,
    ecIgnored,
    excludedUnlinkedEcCount: inbox.counts?.excludedUnlinkedEcCount ?? ecExcludedUnlinked,
    ecNoDischargePending: noDischargeKeys.length,
    ecDeadPending: deadCellKeys.length,
    ecSnapshotDupPending,
    ecSnapshotDupAllPending: snapshotDupKeys.length,
    ecValidPending,
    xrdPending,
    xrdLinked,
    xrdIgnored,
  };

  const rebuilt = rebuildEcClusters(ecItems, inbox.ecClusters ?? []);
  const nextInbox: HubInboxPayload = {
    ...inbox,
    ecItems: rebuilt.ecItems,
    ecClusters: rebuilt.ecClusters,
    xrdItems,
    prescreen: {
      noDischargeKeys,
      deadCellKeys,
      snapshotDupKeys,
    },
    counts,
  };

  return {
    inbox: nextInbox,
    unlinkedCount: buildUnlinkedFromCounts(nextInbox, counts),
  };
}

function pruneSelection(
  state: OptimisticTargetState,
  removedKeys: Set<string>,
): Pick<OptimisticTargetState, "selectedItemKeys" | "selectionAnchorKey"> {
  const nextSelected = state.selectedItemKeys.filter((k) => !removedKeys.has(k));
  const nextAnchor =
    state.selectionAnchorKey && !removedKeys.has(state.selectionAnchorKey)
      ? state.selectionAnchorKey
      : null;
  return {
    selectedItemKeys: nextSelected,
    selectionAnchorKey: nextAnchor,
  };
}

export function applyOptimisticEcLink(
  state: OptimisticTargetState,
  sampleId: number,
  itemKeys: string[],
): OptimisticResult | null {
  const inbox = state.inbox;
  if (!inbox || !itemKeys.length) return null;

  const keySet = new Set(itemKeys);
  const prevEcByKey = new Map<string, HubInboxEcItem>();
  const movedDigests = new Set<string>();

  const nextEcItems = inbox.ecItems.map((item) => {
    if (!keySet.has(item.itemKey) || item.linkedSampleId === sampleId) return item;
    prevEcByKey.set(item.itemKey, item);
    movedDigests.add(item.digest.toLowerCase());
    return {
      ...item,
      state: "linked" as const,
      linkedSampleId: sampleId,
      ignoreInfo: null,
    };
  });

  if (!prevEcByKey.size) return null;

  const prevLinkByDigest = new Map<string, HubEcLink | null>();
  const existingByDigest = new Map(state.ecLinks.map((l) => [l.digest.toLowerCase(), l]));
  const nowIso = new Date().toISOString();
  const nextLinksMap = new Map(existingByDigest);

  for (const prevItem of prevEcByKey.values()) {
    const d = prevItem.digest.toLowerCase();
    const existing = existingByDigest.get(d) ?? null;
    prevLinkByDigest.set(d, existing);
    if (existing) {
      nextLinksMap.set(d, {
        ...existing,
        sampleId,
        isPrimary: existing.sampleId === sampleId ? existing.isPrimary : false,
        updatedAt: nowIso,
      });
    } else {
      nextLinksMap.set(d, {
        digest: d,
        sampleId,
        kind: prevItem.kind,
        role: "auto",
        isPrimary: false,
        note: "",
        lastRootKey: "",
        lastRelKey: prevItem.relativePath.toLowerCase(),
        lastRelPath: prevItem.relativePath,
        lastFileName: prevItem.fileName,
        lastSize: prevItem.size ?? null,
        lastMtimeNs: prevItem.mtimeNs ?? null,
        summary: prevItem.summary ?? { v: 1 },
        summaryUpdatedAt: prevItem.summary ? nowIso : null,
        matchSource: "digest",
        currentFileId: prevItem.fileId,
        currentDigest: d,
        currentPath: prevItem.path,
        currentRelPath: prevItem.relativePath,
        online: true,
        changeKind: prevItem.changeKind ?? "seen",
        excluded: false,
        addedAt: nowIso,
        updatedAt: nowIso,
      });
    }
  }

  const { inbox: nextInbox, unlinkedCount } = recomputeInboxLedger(inbox, nextEcItems, inbox.xrdItems);
  const movedKeys = new Set(prevEcByKey.keys());
  const selection = pruneSelection(state, movedKeys);

  return {
    patch: {
      inbox: nextInbox,
      ecLinks: [...nextLinksMap.values()],
      unlinkedCount,
      ...selection,
    },
    rollback: (current) => {
      if (!current.inbox) return {};
      const restoredEcItems = current.inbox.ecItems.map((item) =>
        prevEcByKey.has(item.itemKey) ? prevEcByKey.get(item.itemKey)! : item,
      );
      const restoredLinks = current.ecLinks.flatMap((link) => {
        const d = link.digest.toLowerCase();
        if (!prevLinkByDigest.has(d)) return [link];
        const prev = prevLinkByDigest.get(d);
        return prev ? [prev] : [];
      });
      for (const [d, prev] of prevLinkByDigest.entries()) {
        if (prev && !restoredLinks.some((l) => l.digest.toLowerCase() === d)) {
          restoredLinks.push(prev);
        }
      }
      const recomputed = recomputeInboxLedger(current.inbox, restoredEcItems, current.inbox.xrdItems);
      return {
        inbox: recomputed.inbox,
        ecLinks: restoredLinks,
        unlinkedCount: recomputed.unlinkedCount,
      };
    },
  };
}

export function applyOptimisticIgnore(
  state: OptimisticTargetState,
  itemKeys: string[],
  reasonCode: HubIgnoreReasonCode,
  reason: string,
): OptimisticResult | null {
  const inbox = state.inbox;
  if (!inbox || !itemKeys.length) return null;

  const keySet = new Set(itemKeys);
  const prevEcByKey = new Map<string, HubInboxEcItem>();
  const prevXrdByKey = new Map<string, HubInboxXrdItem>();
  const nowIso = new Date().toISOString();

  const nextEcItems = inbox.ecItems.map((item) => {
    if (!keySet.has(item.itemKey) || item.state === "linked" || item.state === "ignored") return item;
    prevEcByKey.set(item.itemKey, item);
    return {
      ...item,
      state: "ignored" as const,
      ignoreInfo: {
        itemKey: item.itemKey,
        itemKind: "ec" as const,
        digest: item.digest,
        datasetId: null,
        reasonCode,
        reason,
        lastRelPath: item.relativePath,
        lastFileName: item.fileName,
        ignoredAt: nowIso,
      },
    };
  });

  const nextXrdItems = inbox.xrdItems.map((item) => {
    if (!keySet.has(item.itemKey) || item.state === "linked" || item.state === "ignored") return item;
    prevXrdByKey.set(item.itemKey, item);
    return {
      ...item,
      state: "ignored" as const,
      ignoreInfo: {
        itemKey: item.itemKey,
        itemKind: "xrd" as const,
        digest: null,
        datasetId: item.datasetId,
        reasonCode,
        reason,
        lastRelPath: item.originalFilename ?? "",
        lastFileName: item.name,
        ignoredAt: nowIso,
      },
    };
  });

  if (!prevEcByKey.size && !prevXrdByKey.size) return null;

  const movedKeys = new Set([...prevEcByKey.keys(), ...prevXrdByKey.keys()]);
  const { inbox: nextInbox, unlinkedCount } = recomputeInboxLedger(inbox, nextEcItems, nextXrdItems);
  const selection = pruneSelection(state, movedKeys);

  return {
    patch: {
      inbox: nextInbox,
      unlinkedCount,
      ...selection,
    },
    rollback: (current) => {
      if (!current.inbox) return {};
      const restoredEc = current.inbox.ecItems.map((item) =>
        prevEcByKey.has(item.itemKey) ? prevEcByKey.get(item.itemKey)! : item,
      );
      const restoredXrd = current.inbox.xrdItems.map((item) =>
        prevXrdByKey.has(item.itemKey) ? prevXrdByKey.get(item.itemKey)! : item,
      );
      const recomputed = recomputeInboxLedger(current.inbox, restoredEc, restoredXrd);
      return {
        inbox: recomputed.inbox,
        unlinkedCount: recomputed.unlinkedCount,
      };
    },
  };
}

export function applyOptimisticRestore(
  state: OptimisticTargetState,
  itemKeys: string[],
): OptimisticResult | null {
  const inbox = state.inbox;
  if (!inbox || !itemKeys.length) return null;

  const keySet = new Set(itemKeys);
  const prevEcByKey = new Map<string, HubInboxEcItem>();
  const prevXrdByKey = new Map<string, HubInboxXrdItem>();

  const nextEcItems = inbox.ecItems.map((item) => {
    if (!keySet.has(item.itemKey) || item.state !== "ignored") return item;
    prevEcByKey.set(item.itemKey, item);
    return {
      ...item,
      state: "pending" as const,
      ignoreInfo: null,
    };
  });

  const nextXrdItems = inbox.xrdItems.map((item) => {
    if (!keySet.has(item.itemKey) || item.state !== "ignored") return item;
    prevXrdByKey.set(item.itemKey, item);
    return {
      ...item,
      state: "pending" as const,
      ignoreInfo: null,
    };
  });

  if (!prevEcByKey.size && !prevXrdByKey.size) return null;

  const movedKeys = new Set([...prevEcByKey.keys(), ...prevXrdByKey.keys()]);
  const { inbox: nextInbox, unlinkedCount } = recomputeInboxLedger(inbox, nextEcItems, nextXrdItems);
  const selection = pruneSelection(state, movedKeys);

  return {
    patch: {
      inbox: nextInbox,
      unlinkedCount,
      ...selection,
    },
    rollback: (current) => {
      if (!current.inbox) return {};
      const restoredEc = current.inbox.ecItems.map((item) =>
        prevEcByKey.has(item.itemKey) ? prevEcByKey.get(item.itemKey)! : item,
      );
      const restoredXrd = current.inbox.xrdItems.map((item) =>
        prevXrdByKey.has(item.itemKey) ? prevXrdByKey.get(item.itemKey)! : item,
      );
      const recomputed = recomputeInboxLedger(current.inbox, restoredEc, restoredXrd);
      return {
        inbox: recomputed.inbox,
        unlinkedCount: recomputed.unlinkedCount,
      };
    },
  };
}

export function applyOptimisticXrdLink(
  state: OptimisticTargetState,
  sampleId: number,
  datasetIds: number[],
): OptimisticResult | null {
  const inbox = state.inbox;
  if (!inbox || !datasetIds.length) return null;

  const keySet = new Set(datasetIds.map((id) => `xrd:${id}`));
  const prevXrdByKey = new Map<string, HubInboxXrdItem>();

  const nextXrdItems = inbox.xrdItems.map((item) => {
    if (!keySet.has(item.itemKey)) return item;
    const prevLinked = item.linkedSampleIds ?? [];
    if (prevLinked.includes(sampleId) && item.state === "linked") return item;
    prevXrdByKey.set(item.itemKey, item);
    return {
      ...item,
      state: "linked" as const,
      linkedSampleIds: prevLinked.includes(sampleId)
        ? prevLinked
        : [...prevLinked, sampleId],
      ignoreInfo: null,
    };
  });

  if (!prevXrdByKey.size) return null;

  const movedKeys = new Set(prevXrdByKey.keys());
  const { inbox: nextInbox, unlinkedCount } = recomputeInboxLedger(inbox, inbox.ecItems, nextXrdItems);
  const selection = pruneSelection(state, movedKeys);

  return {
    patch: {
      inbox: nextInbox,
      unlinkedCount,
      ...selection,
    },
    rollback: (current) => {
      if (!current.inbox) return {};
      const restoredXrd = current.inbox.xrdItems.map((item) =>
        prevXrdByKey.has(item.itemKey) ? prevXrdByKey.get(item.itemKey)! : item,
      );
      const recomputed = recomputeInboxLedger(current.inbox, current.inbox.ecItems, restoredXrd);
      return {
        inbox: recomputed.inbox,
        unlinkedCount: recomputed.unlinkedCount,
      };
    },
  };
}
