/** 循环对比与辰华叠图的显式白名单勾选逻辑（彻底杜绝默认全选与新开标签自动入画）。 */

export const SELECT_ALL_CONFIRM_THRESHOLD = 12;

/** 无显式传入 IDs（如顶部点击「循环对比」）时默认空集合，绝不自动全选；
 *  从总览/档案亲手勾选传入 IDs 时，仅勾选传入的那批文件。 */
export function initialCheckedIds(selectedIds: readonly string[] | null | undefined): Set<string> {
  if (!selectedIds || selectedIds.length === 0) return new Set();
  return new Set(selectedIds);
}

/** 响应外部 compareSeq 变化：有显式传入则精准替换，否则保持空/不自动全选。 */
export function resolveCheckedOnCompareSeq(
  selectedIds: readonly string[] | null | undefined,
): Set<string> {
  return initialCheckedIds(selectedIds);
}

/** 文档列表变动（新增或关闭标签）时，只移除已关闭的 ID，绝不把新打开的文件自动勾入。 */
export function pruneClosedCheckedIds(
  prev: ReadonlySet<string>,
  openIds: ReadonlySet<string>,
): Set<string> {
  const remaining: string[] = [];
  for (const id of prev) {
    if (openIds.has(id)) remaining.push(id);
  }
  if (remaining.length === prev.size) return prev as Set<string>;
  return new Set(remaining);
}

export function needsSelectAllConfirm(candidateCount: number): boolean {
  return candidateCount > SELECT_ALL_CONFIRM_THRESHOLD;
}
