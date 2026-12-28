import type { HubInboxEcItem, HubInboxPool, HubInboxXrdItem, HubSample, HubScheme, HubBatchCreateResult } from "../../../types/hub";
import { encodeScopeKey, hasExplicitMultiScope, matchesScopeFilter } from "../../echem/overview/scopeTree";
import { HUB_COLOR_PALETTE, hubProgramLabel, hubText as t } from "../copy";
import { visibleInboxItemKeys, type HubState } from "../store";

export type Item = HubInboxEcItem | HubInboxXrdItem;
export type Bucket = "valid" | "dead" | "no_discharge" | "old";
export interface Pack {
  key: string;
  title: string;
  label: string;
  items: Item[];
  keys: string[];
  conflict: string;
  tags: string[];
  counts: Record<Bucket, number>;
  /** 包裹内待归类的「新加入」文件数（只统计 changeKind === "new"，不混入已更新） */
  newCount: number;
}

export function bucket(i: Item): Bucket {
  if ("datasetId" in i) return "valid";
  const flag = i.summary?.healthFlag;
  if (flag === "no_discharge" || flag === "dead") return flag;
  return i.snapshotRole === "duplicate" ? "old" : "valid";
}

export function folder(i: Item) {
  return "datasetId" in i
    ? [i.legacyProjectName, i.legacySampleName, i.legacyBatchName].filter(Boolean).join(" / ")
    : i.path?.replace(/[^\\/]+$/, "").replace(/(?<!:)[\\/]$/, "") || i.folderPath || t.root;
}
export function fullPath(i: Item) {
  return "datasetId" in i ? `${folder(i)} / ${i.originalFilename || i.name}` : i.path || i.relativePath;
}
export function program(i: HubInboxEcItem) {
  return hubProgramLabel(i.summary?.programType || (i.kind === "cex" ? "unknown" : i.kind));
}

// Mirrors _detect_conflict_hint for a partial package. Never carry a hidden file's warning over.
function conflictFor(items: Item[], hint: string) {
  if (!hint) return "";
  const parts = (text: string) => {
    const normal = text.normalize("NFKC");
    const li = normal.match(/(\d+(?:\.\d+)?)\s*li(?![a-z])/i);
    const bi = normal.match(/(\d+(?:\.\d+)?)\s*bi\s*(\d+(?:\.\d+)?)/i);
    return [li && `${Number(li[1]).toFixed(2)}Li`, bi && `${Number(bi[1])}bi${Number(bi[2])}`];
  };
  for (const i of items) {
    if ("datasetId" in i) continue;
    const file = parts(i.fileName);
    if (parts(i.folderPath).some((p, n) => p && file[n] && p !== file[n])) return t.conflict;
  }
  return "";
}

export function summarize(key: string, title: string, items: Item[], conflict = ""): Pack {
  const counts = { valid: 0, no_discharge: 0, dead: 0, old: 0 };
  const tags = new Map<string, number>();
  const rates = new Set<string>();
  let newCount = 0;
  for (const i of items) {
    counts[bucket(i)]++;
    if ("datasetId" in i) {
      tags.set(i.legacyBatchName || i.legacySampleName || "XRD", 1);
      if (i.legacyProjectName) rates.add(i.legacyProjectName);
    } else {
      const label = program(i);
      tags.set(label, (tags.get(label) ?? 0) + 1);
      if (i.summary?.plannedRateLabel) rates.add(i.summary.plannedRateLabel);
      if (i.state === "pending" && i.changeKind === "new") newCount++;
    }
  }
  return { key, title, items, keys: items.map(i => i.itemKey), label: title, counts, conflict, newCount,
    tags: [...[...tags].sort((a,b) => b[1] - a[1]).map(([label, n]) => items.length > 1 ? `${label} ${n}` : label), ...rates] };
}

function disambiguate(packs: Pack[]) {
  const groups = new Map<string, Pack[]>();
  for (const p of packs) {
    const list = groups.get(p.title) ?? [];
    list.push(p);
    groups.set(p.title, list);
  }
  for (const list of groups.values()) {
    if (list.length < 2) continue;
    const paths = list.map(p => folder(p.items[0]).split(/\s*[\\/]\s*/));
    const suffixes = new Map<string, number>();
    for (const path of paths) for (let n=1; n<=path.length; n++) {
      const suffix = path.slice(-n).join("/");
      suffixes.set(suffix, (suffixes.get(suffix) ?? 0) + 1);
    }
    list.forEach((p,i) => {
      const path = paths[i];
      let suffix = path[path.length - 1];
      for (let n=2; suffixes.get(suffix)! > 1 && n<=path.length; n++) suffix = path.slice(-n).join("/");
      p.label = `${p.title} · ${suffix}`;
    });
  }
  return packs;
}

export function canSort(pool: HubInboxPool, rootId: number | null) {
  return pool === "xrd" || rootId != null;
}

// XRD's local search also covers original filename and batch, fields absent from the store predicate.
// Keep its store search empty so the mutation guard accepts those matches too.
export function inboxPacks(s: HubState, xrdQuery = ""): Pack[] {
  if (!s.inbox || !canSort(s.inboxPool, s.inbox.rootId ?? s.rootId)) return [];
  const visible = new Set(visibleInboxItemKeys(s));
  if (s.inboxPool === "xrd") {
    const q = xrdQuery.trim().toLowerCase();
    return disambiguate(s.inbox.xrdItems.filter(i => visible.delete(i.itemKey) && (!q ||
      [i.name, i.originalFilename, i.legacyProjectName, i.legacySampleName, i.legacyBatchName].some(v => v?.toLowerCase().includes(q))))
      .map(i => summarize(i.itemKey, i.name || i.originalFilename, [i])));
  }
  // Older payloads may return the entire root even for a scoped request.
  const normalize = (path: string) => path.replace(/\\/g, "/").replace(/^\/+|\/+$/g, "").toLowerCase();
  const byKey = new Map(s.inbox.ecItems.map(i => [i.itemKey,i]));
  const hasMultiScope = hasExplicitMultiScope({ scopeKeys: s.inboxScopeKeys, directKeys: s.inboxDirectKeys });
  if (hasMultiScope) {
    const reqEnc = encodeScopeKey({ scopeKey: s.inboxScopeKey, scopeKeys: s.inboxScopeKeys, directKeys: s.inboxDirectKeys });
    const respEnc = encodeScopeKey({ scopeKey: s.inbox.scopeKey ?? "", scopeKeys: s.inbox.scopeKeys, directKeys: s.inbox.directKeys });
    if (reqEnc !== respEnc) {
      for (const i of s.inbox.ecItems) {
        if (!matchesScopeFilter(i.folderPath, { scopeKey: s.inboxScopeKey, scopeKeys: s.inboxScopeKeys, directKeys: s.inboxDirectKeys })) {
          visible.delete(i.itemKey);
        }
      }
    }
  } else {
    const scope = normalize(s.inboxScopeKey);
    if (scope && normalize(s.inbox.scopeKey ?? "") !== scope) {
      for (const i of s.inbox.ecItems) if (!normalize(i.relativePath).startsWith(`${scope}/`)) visible.delete(i.itemKey);
    }
  }
  const packs: Pack[] = [];
  for (const c of s.inbox.ecClusters) {
    const items = c.itemKeys.flatMap(k => visible.delete(k) && byKey.has(k) ? [byKey.get(k)!] : []);
    if (!items.length) continue;
    const hint = c.hasConflictHint ? c.conflictHint || t.conflict : "";
    packs.push(summarize(c.clusterKey, c.title, items, items.length === c.itemKeys.length ? hint : conflictFor(items, hint)));
  }
  for (const k of visible) {
    const i = byKey.get(k);
    if (i) packs.push(summarize(k, i.fileName, [i]));
  }
  return disambiguate(packs);
}

export type InboxCategory = "all" | Bucket | "conflict";
export type TestType = "all" | "cycling" | "rate_test" | "gitt" | "standalone_activation";

// Take a fresh subset before computing counts, badges, details or submission keys.
// A misplaced file is a warning on a package, separate from its health category.
export function filterPacks(packs: Pack[], category: InboxCategory, test: TestType = "all", onlyNew = false): Pack[] {
  if (category === "all" && test === "all" && !onlyNew) return packs;
  const filtered: Pack[] = [];
  for (const p of packs) {
    const items = p.items.filter(i => {
      if (onlyNew && ("datasetId" in i || i.state !== "pending" || i.changeKind !== "new")) return false;
      if (test !== "all" && ("datasetId" in i || i.summary?.programType?.toLowerCase() !== test)) return false;
      return category === "all" || category === "conflict" || bucket(i) === category;
    });
    if (!items.length) continue;
    const conflict = items.length === p.items.length ? p.conflict : conflictFor(items, p.conflict);
    if (category === "conflict" && !conflict) continue;
    filtered.push(summarize(p.key, p.title, items, conflict));
  }
  return disambiguate(filtered);
}

export function pendingLedger(packs: Pack[]) {
  const files: Record<Bucket, Item[]> = { valid: [], no_discharge: [], dead: [], old: [] };
  const seen = new Set<string>();
  let conflict = 0;
  for (const pack of packs) for (const item of pack.items) {
    if (item.state !== "pending" || seen.has(item.itemKey)) continue;
    seen.add(item.itemKey);
    files[bucket(item)].push(item);
    if (pack.conflict) conflict++;
  }
  return { files, total: seen.size, issues: seen.size - files.valid.length, conflict };
}

export function singleFiles(packs: Pack[]) {
  return disambiguate(packs.flatMap(p => p.items.map(i => summarize(i.itemKey,
    "fileName" in i ? i.fileName : p.title, [i], p.items.length === 1 ? p.conflict : conflictFor([i], p.conflict)))));
}

export function selectedPacks(packs: Pack[], selected: Set<string>) {
  return packs.flatMap(p => {
    const items = p.items.filter(i => selected.has(i.itemKey));
    if (!items.length) return [];
    if (items.length === p.items.length) return [p];
    return [summarize(p.key, p.title, items, conflictFor(items, p.conflict))];
  });
}
export function explicitKeys(keys: string[], visible: string[]) {
  const allowed = new Set(visible);
  return keys.filter(k => allowed.delete(k));
}
// A modal can outlive a file refresh. Never silently submit a smaller set than the user reviewed.
export function selectionChanged(packs: Pack[], visibleSelection: string[]) {
  const current = new Set(visibleSelection);
  return packs.some(p => p.keys.some(k => !current.has(k)));
}
export function dragKeys(card: Pack, selected: string[]) {
  const chosen = new Set(selected);
  return card.keys.some(k => chosen.has(k)) ? selected : card.keys;
}

export function sampleDraft(editing: HubSample | null, defaultSchemeId: number | null, schemes: HubScheme[]) {
  return { name: editing?.name ?? "", schemeId: editing?.schemeId ?? defaultSchemeId ?? schemes[0]?.id ?? null,
    formula: editing?.formula ?? "", processNote: editing?.processNote ?? "", color: editing ? editing.color : HUB_COLOR_PALETTE[0] };
}
export function validName(raw: string) {
  const n = [...raw.trim()].length;
  return n > 0 && n <= 80;
}
export function duplicate(samples: HubSample[], schemeId: number | null, name: string) {
  return samples.find(s => s.schemeId === schemeId && s.name === name.trim());
}
export interface DraftRow {
  pack: Pack;
  name: string;
  schemeId: number | null;
  checked: boolean;
  error?: string;
}
export function validateRows(rows: DraftRow[], samples: HubSample[], newScheme: string) {
  const names = new Set<string>();
  const repeated = new Set<string>();
  const key = (r: DraftRow) => `${r.schemeId}:${r.name.trim()}`;
  for (const r of rows) if (r.checked) {
    if (names.has(key(r))) repeated.add(key(r));
    names.add(key(r));
  }
  return rows.map(r => !r.checked ? "" : !validName(r.name) || (r.schemeId == null && !validName(newScheme))
    ? t.badName : repeated.has(key(r)) || duplicate(samples, r.schemeId, r.name) ? t.conflictName : "");
}
export function failedRows(rows: DraftRow[], result: HubBatchCreateResult) {
  const results = new Map(result.results.map(r => [r.clientKey, r]));
  return rows.filter(r => r.checked && !results.get(r.pack.key)?.ok).map(row => {
    const r = results.get(row.pack.key);
    return { ...row, error: r?.error || (r?.conflict === "duplicate_sample_name" ? t.conflictName : r?.conflict === "linked_elsewhere" ? t.already : t.error) };
  });
}
