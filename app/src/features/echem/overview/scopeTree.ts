/** 性能总览多选子文件夹范围：树构建、三态勾选、最小化归约与匹配纯函数。 */

import type {
  OverviewFolderCounts,
  OverviewFolderNode,
  OverviewFoldersResponse,
  OverviewTarget,
} from "./model";

export const ROOT_DIRECT_LEAF_ID = "direct:";
export const makeDirectLeafId = (folderKey: string) => `direct:${folderKey}`;
export const makeSubtreeLeafId = (folderKey: string) => `subtree:${folderKey}`;

export interface MultiScopeSelection {
  scopeKeys: string[];
  directKeys: string[];
}

export interface ScopeTreeNode {
  /** 节点唯一 ID：目录用 `folder:<key>`；直属文件虚拟叶用 `direct:<key>`（根目录为 `direct:`） */
  id: string;
  /** 对应目录相对路径（根目录直属文件为 ""） */
  key: string;
  name: string;
  parent: string;
  depth: number;
  kind: "folder" | "direct";
  directCounts: OverviewFolderCounts;
  subtreeCounts: OverviewFolderCounts;
  /** 该节点展开后覆盖的所有最小可选叶子 ID */
  leafIds: string[];
  /** 仅当目录既含直属文件又含子目录时，或根目录直属文件叶，才会产生虚拟直属叶子 */
  children: ScopeTreeNode[];
  /** 用于纯空目录（无直属且子树 0 文件）的独立叶子 ID */
  emptyLeafId?: string;
}

export type ScopeCheckState = "checked" | "indeterminate" | "unchecked";

const EMPTY_COUNTS: OverviewFolderCounts = { total: 0, cex: 0, cv: 0, eis: 0 };

export function normalizeScopeKey(raw: string | null | undefined): string {
  const s = String(raw ?? "").replace(/\\/g, "/").trim().replace(/^\/+|\/+$/g, "");
  return s;
}

/** 大小写不敏感比较键（Windows 后端 `ec.overview_folders` 返回全小写 path_key，但保留原始展示名）。 */
export function scopeCompareKey(raw: string | null | undefined): string {
  return normalizeScopeKey(raw).toLocaleLowerCase();
}

function isSameOrChildScope(candidate: string, ancestor: string): boolean {
  const c = scopeCompareKey(candidate);
  const a = scopeCompareKey(ancestor);
  if (!a) return true;
  return c === a || c.startsWith(`${a}/`);
}

function dedupAndSort(keys: readonly string[] | undefined): string[] {
  if (!keys || !keys.length) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of keys) {
    const k = normalizeScopeKey(raw);
    const cmp = scopeCompareKey(k);
    if (!seen.has(cmp)) {
      seen.add(cmp);
      out.push(k);
    }
  }
  out.sort((a, b) => scopeCompareKey(a).localeCompare(scopeCompareKey(b), "zh-CN"));
  return out;
}

/** 规范化并做祖先覆盖去重（大小写不敏感），保证同一范围只有一种稳定表达。 */
export function normalizeMultiScope(
  scopeKeys?: readonly string[],
  directKeys?: readonly string[],
): MultiScopeSelection {
  const rawScopes = dedupAndSort(scopeKeys);
  if (rawScopes.includes("")) {
    return { scopeKeys: [""], directKeys: [] };
  }
  const prunedScopes: string[] = [];
  for (const key of rawScopes) {
    const covered = prunedScopes.some((anc) => isSameOrChildScope(key, anc));
    if (!covered) prunedScopes.push(key);
  }
  const rawDirects = dedupAndSort(directKeys);
  const prunedDirects = rawDirects.filter(
    (dk) => !prunedScopes.some((sk) => isSameOrChildScope(dk, sk)),
  );
  return { scopeKeys: prunedScopes, directKeys: prunedDirects };
}

export function isWholeRootScope(scopeKeys?: readonly string[], directKeys?: readonly string[]): boolean {
  const norm = normalizeMultiScope(scopeKeys, directKeys);
  return norm.scopeKeys.length === 1 && norm.scopeKeys[0] === "" && norm.directKeys.length === 0;
}

export function hasExplicitMultiScope(
  target?: Pick<OverviewTarget, "scopeKeys" | "directKeys" | "customScope"> | null,
): boolean {
  if (!target) return false;
  if (target.customScope) return true;
  const hasScopes = Array.isArray(target.scopeKeys) && target.scopeKeys.length > 0;
  const hasDirects = Array.isArray(target.directKeys) && target.directKeys.length > 0;
  if (!hasScopes && !hasDirects) return false;
  return !isWholeRootScope(target.scopeKeys, target.directKeys);
}

/** 将目标统一解析为请求参数 `{ scopeKeys?, directKeys? }`（向后兼容单 `scopeKey`）。 */
export function resolveTargetRequestScope(
  target?: Pick<OverviewTarget, "scopeKey" | "scopeKeys" | "directKeys"> | null,
): { scopeKey: string; scopeKeys?: string[]; directKeys?: string[] } {
  if (!target) return { scopeKey: "" };
  const hasMulti =
    (Array.isArray(target.scopeKeys) && target.scopeKeys.length > 0)
    || (Array.isArray(target.directKeys) && target.directKeys.length > 0);
  if (!hasMulti) {
    return { scopeKey: normalizeScopeKey(target.scopeKey) };
  }
  const norm = normalizeMultiScope(target.scopeKeys, target.directKeys);
  const fallbackKey =
    norm.scopeKeys.length === 1 && norm.directKeys.length === 0
      ? norm.scopeKeys[0]
      : "";
  return {
    scopeKey: fallbackKey,
    scopeKeys: norm.scopeKeys,
    directKeys: norm.directKeys,
  };
}

/** 判断某文件的 `folderPath` 是否命中 `{ scopeKey, scopeKeys, directKeys }`（大小写不敏感）。 */
export function matchesScopeFilter(
  folderPath: string,
  filter: { scopeKey?: string; scopeKeys?: readonly string[]; directKeys?: readonly string[] },
): boolean {
  const folder = scopeCompareKey(folderPath);
  const hasMulti =
    (Array.isArray(filter.scopeKeys) && filter.scopeKeys.length > 0)
    || (Array.isArray(filter.directKeys) && filter.directKeys.length > 0);
  if (!hasMulti) {
    const scope = scopeCompareKey(filter.scopeKey);
    if (!scope) return true;
    return folder === scope || folder.startsWith(`${scope}/`);
  }
  const norm = normalizeMultiScope(filter.scopeKeys, filter.directKeys);
  for (const sk of norm.scopeKeys) {
    const skCmp = scopeCompareKey(sk);
    if (!skCmp || folder === skCmp || folder.startsWith(`${skCmp}/`)) return true;
  }
  for (const dk of norm.directKeys) {
    if (folder === scopeCompareKey(dk)) return true;
  }
  return false;
}

/** 为缓存/偏好生成唯一、顺序无关且大小写不敏感的范围标识键。 */
export function encodeScopeKey(
  target?: Pick<OverviewTarget, "scopeKey" | "scopeKeys" | "directKeys"> | null,
): string {
  if (!target) return "__ROOT__";
  const resolved = resolveTargetRequestScope(target);
  if (!resolved.scopeKeys && !resolved.directKeys) {
    return scopeCompareKey(resolved.scopeKey) || "__ROOT__";
  }
  const sPart = (resolved.scopeKeys ?? []).map((k) => scopeCompareKey(k)).join("\u001f");
  const dPart = (resolved.directKeys ?? []).map((k) => scopeCompareKey(k)).join("\u001f");
  if (sPart === "" && dPart === "") return "__ROOT__";
  if ((resolved.scopeKeys?.length ?? 0) === 1 && (resolved.directKeys?.length ?? 0) === 0) {
    return scopeCompareKey(resolved.scopeKeys![0]) || "__ROOT__";
  }
  return `multi:s=[${sPart}]|d=[${dPart}]`;
}

function shortFolderName(key: string): string {
  if (!key) return "根目录直属文件";
  const idx = key.lastIndexOf("/");
  return idx >= 0 ? key.slice(idx + 1) : key;
}

/** 生成用于顶部胶囊按钮 / 收件箱范围芯片 / 导出表头的简洁中文名称。 */
export function formatScopeLabel(
  scope: Pick<OverviewTarget, "scopeKey" | "scopeName" | "scopeKeys" | "directKeys"> | null | undefined,
  rootLabel = "整个总文件夹",
): string {
  if (!scope) return rootLabel;
  const hasMulti =
    (Array.isArray(scope.scopeKeys) && scope.scopeKeys.length > 0)
    || (Array.isArray(scope.directKeys) && scope.directKeys.length > 0);
  if (!hasMulti) {
    if (!normalizeScopeKey(scope.scopeKey)) return scope.scopeName || rootLabel;
    return scope.scopeName || shortFolderName(normalizeScopeKey(scope.scopeKey));
  }
  const norm = normalizeMultiScope(scope.scopeKeys, scope.directKeys);
  if (isWholeRootScope(norm.scopeKeys, norm.directKeys)) return rootLabel;
  const items: string[] = [
    ...norm.scopeKeys.map((k) => shortFolderName(k)),
    ...norm.directKeys.map((k) => (k ? `${shortFolderName(k)}（直属）` : "根目录直属文件")),
  ];
  if (items.length === 0) return rootLabel;
  if (items.length === 1) return items[0];
  return `${items[0]} 等 ${items.length} 项`;
}

/** 返回悬停 tooltip 或导出 Meta Sheet 使用的完整范围路径清单。 */
export function formatScopeDetailList(
  scope: Pick<OverviewTarget, "scopeKey" | "scopeName" | "scopeKeys" | "directKeys"> | null | undefined,
): string[] {
  if (!scope) return ["整个总文件夹"];
  const hasMulti =
    (Array.isArray(scope.scopeKeys) && scope.scopeKeys.length > 0)
    || (Array.isArray(scope.directKeys) && scope.directKeys.length > 0);
  if (!hasMulti) {
    const k = normalizeScopeKey(scope.scopeKey);
    return [k || "整个总文件夹"];
  }
  const norm = normalizeMultiScope(scope.scopeKeys, scope.directKeys);
  if (isWholeRootScope(norm.scopeKeys, norm.directKeys)) return ["整个总文件夹"];
  const out: string[] = [];
  for (const k of norm.scopeKeys) out.push(k);
  for (const k of norm.directKeys) out.push(k ? `${k}（仅本层直属）` : "根目录（仅直属文件）");
  return out.length ? out : ["整个总文件夹"];
}

/** 将后端 `ec.overview_folders` 响应构造成支持三态复选框的树结构。 */
export function buildScopeTree(resp: OverviewFoldersResponse): {
  roots: ScopeTreeNode[];
  allLeafIds: string[];
  leafCounts: Map<string, number>;
  folderMap: Map<string, OverviewFolderNode>;
  nodeMap: Map<string, ScopeTreeNode>;
} {
  const folderMap = new Map<string, OverviewFolderNode>();
  const childrenByParent = new Map<string, OverviewFolderNode[]>();
  const leafCounts = new Map<string, number>();
  const nodeMap = new Map<string, ScopeTreeNode>();

  for (const raw of resp.folders ?? []) {
    const key = normalizeScopeKey(raw.key);
    if (!key) continue;
    const parent = normalizeScopeKey(raw.parent);
    const node: OverviewFolderNode = {
      ...raw,
      key,
      parent,
      name: raw.name || shortFolderName(key),
      directCounts: raw.directCounts ?? EMPTY_COUNTS,
      subtreeCounts: raw.subtreeCounts ?? raw.directCounts ?? EMPTY_COUNTS,
    };
    folderMap.set(key, node);
    const list = childrenByParent.get(parent);
    if (list) list.push(node);
    else childrenByParent.set(parent, [node]);
  }

  for (const list of childrenByParent.values()) {
    list.sort((a, b) => a.name.localeCompare(b.name, "zh-CN", { numeric: true }));
  }

  function buildNode(info: OverviewFolderNode): ScopeTreeNode {
    const rawChildren = childrenByParent.get(info.key) ?? [];
    const builtChildren = rawChildren.map(buildNode);
    const hasDirect = info.directCounts.total > 0;
    const hasSubfolders = builtChildren.length > 0;

    if (hasSubfolders) {
      const children: ScopeTreeNode[] = [];
      const leafIds: string[] = [];
      if (hasDirect) {
        const directId = makeDirectLeafId(info.key);
        const directNode: ScopeTreeNode = {
          id: directId,
          key: info.key,
          name: "本层直属文件",
          parent: info.key,
          depth: info.depth + 1,
          kind: "direct",
          directCounts: info.directCounts,
          subtreeCounts: info.directCounts,
          leafIds: [directId],
          children: [],
        };
        children.push(directNode);
        leafCounts.set(directId, info.directCounts.total);
        leafIds.push(directId);
        nodeMap.set(directId, directNode);
      }
      for (const child of builtChildren) {
        children.push(child);
        leafIds.push(...child.leafIds);
      }
      const treeNode: ScopeTreeNode = {
        id: `folder:${info.key}`,
        key: info.key,
        name: info.name,
        parent: info.parent,
        depth: info.depth,
        kind: "folder",
        directCounts: info.directCounts,
        subtreeCounts: info.subtreeCounts,
        leafIds,
        children,
      };
      nodeMap.set(treeNode.id, treeNode);
      return treeNode;
    }

    // 叶子目录（含直属文件或空目录）
    const leafId = hasDirect ? makeDirectLeafId(info.key) : makeSubtreeLeafId(info.key);
    leafCounts.set(leafId, info.directCounts.total);
    const treeNode: ScopeTreeNode = {
      id: `folder:${info.key}`,
      key: info.key,
      name: info.name,
      parent: info.parent,
      depth: info.depth,
      kind: "folder",
      directCounts: info.directCounts,
      subtreeCounts: info.subtreeCounts,
      leafIds: [leafId],
      children: [],
      emptyLeafId: hasDirect ? undefined : leafId,
    };
    nodeMap.set(treeNode.id, treeNode);
    return treeNode;
  }

  const roots: ScopeTreeNode[] = [];
  if ((resp.rootDirectCounts?.total ?? 0) > 0) {
    const rootDirectNode: ScopeTreeNode = {
      id: ROOT_DIRECT_LEAF_ID,
      key: "",
      name: "根目录直属文件",
      parent: "",
      depth: 0,
      kind: "direct",
      directCounts: resp.rootDirectCounts,
      subtreeCounts: resp.rootDirectCounts,
      leafIds: [ROOT_DIRECT_LEAF_ID],
      children: [],
    };
    roots.push(rootDirectNode);
    leafCounts.set(ROOT_DIRECT_LEAF_ID, resp.rootDirectCounts.total);
    nodeMap.set(ROOT_DIRECT_LEAF_ID, rootDirectNode);
  }

  for (const top of childrenByParent.get("") ?? []) {
    roots.push(buildNode(top));
  }

  const allLeafIds = roots.flatMap((n) => n.leafIds);
  return { roots, allLeafIds, leafCounts, folderMap, nodeMap };
}

export function computeCheckState(node: ScopeTreeNode, selected: ReadonlySet<string>): ScopeCheckState {
  if (!node.leafIds.length) return "unchecked";
  let count = 0;
  for (const id of node.leafIds) {
    if (selected.has(id)) count += 1;
  }
  if (count === 0) return "unchecked";
  if (count === node.leafIds.length) return "checked";
  return "indeterminate";
}

export function toggleNodeSelection(node: ScopeTreeNode, selected: ReadonlySet<string>): Set<string> {
  const next = new Set(selected);
  const state = computeCheckState(node, selected);
  const willCheck = state !== "checked";
  for (const id of node.leafIds) {
    if (willCheck) next.add(id);
    else next.delete(id);
  }
  return next;
}

/** 将叶子勾选集合最小化归约为后端 `{ scopeKeys, directKeys }`。 */
export function reduceSelectionToScopeParams(
  resp: OverviewFoldersResponse,
  selected: ReadonlySet<string>,
): MultiScopeSelection & { totalFiles: number; selectedNodeCount: number; isWholeRoot: boolean } {
  const tree = buildScopeTree(resp);
  if (tree.allLeafIds.length === 0) {
    return { scopeKeys: [""], directKeys: [], totalFiles: resp.totalCounts.total, selectedNodeCount: 0, isWholeRoot: true };
  }
  const allChecked = tree.allLeafIds.every((id) => selected.has(id));
  if (allChecked) {
    return {
      scopeKeys: [""],
      directKeys: [],
      totalFiles: resp.totalCounts.total,
      selectedNodeCount: tree.roots.length,
      isWholeRoot: true,
    };
  }

  const scopeKeys: string[] = [];
  const directKeys: string[] = [];
  let selectedNodeCount = 0;

  function visit(node: ScopeTreeNode) {
    const state = computeCheckState(node, selected);
    if (state === "unchecked") return;
    if (node.kind === "direct") {
      directKeys.push(node.key);
      selectedNodeCount += 1;
      return;
    }
    if (state === "checked") {
      // 若为叶子目录，直接归入 scopeKeys；若为含子目录的目录且全部后代+直属都选中，也直接归入 scopeKeys
      scopeKeys.push(node.key);
      selectedNodeCount += 1;
      return;
    }
    // indeterminate: 递归下钻，确保混合目录的直属文件独立输出到 directKeys
    for (const child of node.children) {
      visit(child);
    }
  }

  for (const root of tree.roots) {
    visit(root);
  }

  let totalFiles = 0;
  for (const id of selected) {
    totalFiles += tree.leafCounts.get(id) ?? 0;
  }

  const norm = normalizeMultiScope(scopeKeys, directKeys);
  return {
    scopeKeys: norm.scopeKeys,
    directKeys: norm.directKeys,
    totalFiles,
    selectedNodeCount,
    isWholeRoot: false,
  };
}

/** 将 `{ scopeKeys, directKeys }`（或单 `scopeKey`）展开为树上的叶子 ID 集合。 */
export function expandScopeToLeaves(
  resp: OverviewFoldersResponse,
  params: { scopeKey?: string; scopeKeys?: readonly string[]; directKeys?: readonly string[] },
): Set<string> {
  const tree = buildScopeTree(resp);
  const selected = new Set<string>();
  const resolved = resolveTargetRequestScope({
    scopeKey: params.scopeKey ?? "",
    scopeKeys: params.scopeKeys ? [...params.scopeKeys] : undefined,
    directKeys: params.directKeys ? [...params.directKeys] : undefined,
  });

  const scopeList = resolved.scopeKeys ?? [resolved.scopeKey];
  const directList = resolved.directKeys ?? [];

  if (scopeList.includes("")) {
    for (const id of tree.allLeafIds) selected.add(id);
    return selected;
  }

  function addByPrefix(prefix: string) {
    const prefixCmp = scopeCompareKey(prefix);
    const exact = tree.folderMap.get(prefix);
    if (exact) {
      const folderNode = tree.nodeMap.get(`folder:${exact.key}`);
      if (folderNode) {
        for (const id of folderNode.leafIds) selected.add(id);
        return;
      }
    }
    for (const node of tree.nodeMap.values()) {
      if (node.kind === "folder" && isSameOrChildScope(node.key, prefixCmp)) {
        for (const id of node.leafIds) selected.add(id);
      }
    }
  }

  for (const sk of scopeList) {
    if (sk) addByPrefix(sk);
  }
  for (const dk of directList) {
    if (!dk) {
      if (tree.leafCounts.has(ROOT_DIRECT_LEAF_ID)) selected.add(ROOT_DIRECT_LEAF_ID);
      continue;
    }
    const dkCmp = scopeCompareKey(dk);
    const directNode = [...tree.nodeMap.values()].find(
      (n) => scopeCompareKey(n.key) === dkCmp && (n.kind === "direct" || n.children.length === 0),
    );
    if (directNode) {
      const leafId = makeDirectLeafId(directNode.key);
      if (tree.leafCounts.has(leafId)) selected.add(leafId);
    }
  }
  return selected;
}

/** 核对已保存的多选范围里哪些目录仍存在（大小写不敏感匹配，保留规范目录键），自动丢弃已删除目录；全失效则回退为整个总文件夹。 */
export function pruneDeletedScopes(
  resp: OverviewFoldersResponse,
  saved: { scopeKeys?: readonly string[]; directKeys?: readonly string[] },
): { scopeKeys: string[]; directKeys: string[]; prunedCount: number; fellBackToRoot: boolean } {
  const norm = normalizeMultiScope(saved.scopeKeys, saved.directKeys);
  if (isWholeRootScope(norm.scopeKeys, norm.directKeys)) {
    return { scopeKeys: [""], directKeys: [], prunedCount: 0, fellBackToRoot: false };
  }
  const byLowerKey = new Map<string, OverviewFolderNode>();
  for (const f of resp.folders ?? []) {
    const k = normalizeScopeKey(f.key);
    if (k) byLowerKey.set(scopeCompareKey(k), { ...f, key: k });
  }
  const validScopes: string[] = [];
  for (const sk of norm.scopeKeys) {
    const matched = byLowerKey.get(scopeCompareKey(sk));
    if (matched) validScopes.push(matched.key);
  }
  const validDirects: string[] = [];
  for (const dk of norm.directKeys) {
    if (!dk) {
      if ((resp.rootDirectCounts?.total ?? 0) > 0) validDirects.push("");
      continue;
    }
    const matched = byLowerKey.get(scopeCompareKey(dk));
    if (matched && (matched.directCounts?.total ?? 0) > 0) {
      validDirects.push(matched.key);
    }
  }
  const prunedCount = (norm.scopeKeys.length - validScopes.length) + (norm.directKeys.length - validDirects.length);
  if (!validScopes.length && !validDirects.length) {
    return { scopeKeys: [""], directKeys: [], prunedCount, fellBackToRoot: true };
  }
  const deduped = normalizeMultiScope(validScopes, validDirects);
  return { scopeKeys: deduped.scopeKeys, directKeys: deduped.directKeys, prunedCount, fellBackToRoot: false };
}

/** 按关键词和“仅看有文件”过滤目录树，匹配时自动收集需要展开的祖先节点 ID。 */
export function filterScopeTree(
  roots: ScopeTreeNode[],
  query: string,
  onlyWithFiles: boolean,
): { nodes: ScopeTreeNode[]; autoExpandIds: Set<string> } {
  const q = query.trim().toLocaleLowerCase();
  const autoExpandIds = new Set<string>();

  function visit(node: ScopeTreeNode): ScopeTreeNode | null {
    if (onlyWithFiles && node.subtreeCounts.total <= 0) return null;
    const selfMatches =
      !q
      || node.name.toLocaleLowerCase().includes(q)
      || node.key.toLocaleLowerCase().includes(q);

    if (!node.children.length) {
      return selfMatches ? node : null;
    }

    const filteredChildren: ScopeTreeNode[] = [];
    for (const child of node.children) {
      const res = visit(child);
      if (res) filteredChildren.push(res);
    }

    if (q) {
      if (filteredChildren.length > 0) {
        autoExpandIds.add(node.id);
        return { ...node, children: filteredChildren };
      }
      if (selfMatches) {
        const visibleChildren = onlyWithFiles
          ? node.children.filter((c) => c.subtreeCounts.total > 0)
          : node.children;
        return { ...node, children: visibleChildren };
      }
      return null;
    }

    if (onlyWithFiles && filteredChildren.length === 0 && node.directCounts.total <= 0) {
      return null;
    }
    return { ...node, children: filteredChildren };
  }

  const nodes: ScopeTreeNode[] = [];
  for (const r of roots) {
    const kept = visit(r);
    if (kept) nodes.push(kept);
  }
  return { nodes, autoExpandIds };
}

/** 根据归约后的多范围生成完整 `OverviewTarget`。 */
export function buildCustomOverviewTarget(
  base: Pick<OverviewTarget, "rootId" | "version">,
  selection: MultiScopeSelection,
  rootName = "整个总文件夹",
): OverviewTarget {
  const norm = normalizeMultiScope(selection.scopeKeys, selection.directKeys);
  const whole = isWholeRootScope(norm.scopeKeys, norm.directKeys);
  if (whole) {
    return {
      rootId: base.rootId,
      scopeKey: "",
      scopeName: rootName,
      version: base.version,
      scopeKeys: [""],
      directKeys: [],
      customScope: false,
    };
  }
  const singleFolder = norm.scopeKeys.length === 1 && norm.directKeys.length === 0;
  const scopeKey = singleFolder ? norm.scopeKeys[0] : "";
  const scopeName = formatScopeLabel({ scopeKey, scopeName: "", scopeKeys: norm.scopeKeys, directKeys: norm.directKeys }, rootName);
  return {
    rootId: base.rootId,
    scopeKey,
    scopeName,
    version: base.version,
    scopeKeys: norm.scopeKeys,
    directKeys: norm.directKeys,
    customScope: true,
  };
}
