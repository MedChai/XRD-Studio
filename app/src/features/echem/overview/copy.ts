/** Item 17 性能总览新增大白话中文文案（避免修改共享 i18n/zh.ts）。 */

import type { HubUnlinkedCountPayload } from "../../../types/hub";

export function formatUnlinkedBannerText(counts: HubUnlinkedCountPayload): string {
  const total = counts.totalPendingEcCount ?? 0;
  const physical = counts.physicalPendingEcCount ?? total;
  const shaDup = counts.shaDupSkippedCount ?? Math.max(0, physical - total);
  const noDis = counts.noDischargePendingCount ?? 0;
  const dead = counts.deadPendingCount ?? 0;
  const snapDup = counts.snapshotDupPendingCount ?? 0;
  const valid = counts.strictValidPendingEcCount ?? counts.validPendingEcCount ?? total;

  const extraParts: string[] = [];
  if (noDis > 0) extraParts.push(`${noDis} 份未放电`);
  if (dead > 0) extraParts.push(`${dead} 份疑似废电池`);
  if (snapDup > 0) extraParts.push(`${snapDup} 份旧版本`);

  if (shaDup === 0 && extraParts.length === 0) {
    return `当前还有 ${total} 份数据尚未归入样品`;
  }
  const dedupNote = shaDup > 0 ? `（${physical} 份原文件已合并 ${shaDup} 份完全重复）` : "";
  if (valid <= 0) {
    return `当前还有 ${extraParts.join("、") || `${total} 份异常或重复文件`} 未处理${dedupNote}，可去收件箱一键忽略或归类`;
  }
  const tail = extraParts.length > 0 ? `，另有 ${extraParts.join("、")}` : "";
  return `当前还有 ${total} 份数据待归入样品${dedupNote}：含 ${valid} 份有效主版${tail}`;
}

export const overviewItem17Copy = {
  // 顶部未归类提醒横幅
  unlinkedBannerText: (count: number) => `当前文件夹还有 ${count} 份有效主版尚未归入样品`,
  formatUnlinkedBannerText,
  unlinkedBannerButton: "去收件箱快速归类 →",
  unlinkedBannerIgnoredHint: (count: number) => `（另有 ${count} 份已忽略）`,

  // 方案 / 样品 / 分桶筛选
  hubFilterSection: "总样品库筛选",
  hubSchemeLabel: "所属方案",
  hubSchemeAll: "全部方案",
  hubSchemeUnlinked: "仅看未归类",
  hubSampleLabel: "所属样品",
  hubSampleAll: "全部样品",
  rateBucketModeLabel: "倍率分桶方式",
  rateBucketPlannedC: "程序设定倍率 (C)",
  rateBucketMeasuredMaG: "实测电流 (mA/g)",
  rateBucketPlannedTip: "优先按测试程序里设定的 C 倍率和电压窗口分桶，避免 190/200 mA/g 等微小质量差异把同组电池拆散",
  rateBucketMeasuredTip: "按实测电流密度 (mA/g) 和容差百分比分桶",
  rateFallbackTip: "该文件缺少程序设定倍率，已自动按实测电流分桶",

  // 健康度与快照去重筛选
  healthSection: "数据健康度与去重",
  hideNoDischarge: "隐藏未放电文件",
  hideDeadCells: "隐藏疑似废电池",
  collapseSnapshotDups: "合并同电池旧快照",
  collapseSnapshotDupsTip: "同一通道、同一启动时间的重复快照或重编辑副本只保留 1 份主版本参与统计，防止重复计算",
  showUnlinkedInReplicate: "查看未归类文件",
  hideUnlinkedInReplicate: "收起未归类文件",
  unlinkedSectionHint: (count: number) => `另有 ${count} 份文件尚未归入任何样品（不参与正式样品统计）`,

  // 非循环表征折叠条
  nonCyclingSectionTitle: (count: number) => `仅含非循环表征的样品（${count} 个）`,
  nonCyclingSectionEmpty: "这些样品目前没有常规循环数据，仅含倍率、GITT 或纯活化等测试，因此不占用主统计表和误差棒图。",
  nonCyclingKindLabel: (kind: string) => {
    switch (kind) {
      case "rate_test": return "倍率";
      case "gitt": return "GITT";
      case "standalone_activation": return "纯活化";
      case "special_activation": return "专项激活";
      default: return "其他";
    }
  },

  // 徽标文案（接地气的大白话）
  badgeRef: "对照",
  badgeUnlinked: "未归类",
  badgeIgnored: "已忽略",
  badgeNoDischarge: "未放电",
  badgeDead: "疑为废电池",
  badgeSnapshotDup: "同电池旧快照",
  badgeWarning: "需复核",
  badgeRateFallback: "按实测电流分桶",

  // 徽标提示
  tipNoDischarge: "没有完成有效放电，已从有效样本数中剔除，绝不计入统计平均值",
  tipDead: "首放极低或中途容量几乎归零，建议确认后剔除",
  tipSnapshotDup: (keeperName: string) => `与「${keeperName}」来自同通道同一启动时间，已折叠避免重复计数`,
  tipIgnored: "已在总样品库收件箱中标记忽略，不计入统计",
  tipUnlinked: "尚未归入总样品库中的任何样品，可在收件箱中一键归类",
  tipRefSample: (label: string) => `本方案引用的跨方案${label}样品，可直接与当前方案样品对比`,

  // 疑似废电池批量剔除确认条
  deadBatchBanner: (count: number) => `当前列表中有 ${count} 颗疑似废电池尚未剔除`,
  deadBatchAction: "一键全部剔除",
  deadBatchConfirmTitle: "确认批量剔除疑似废电池？",
  deadBatchConfirmButton: "确认剔除",
  deadBatchCancelButton: "取消",
  deadBatchDefaultReason: "疑似废电池（极低容量或中途跑死）",
  deadBatchSuccess: (count: number) => `已将 ${count} 颗疑似废电池移入剔除站（可在剔除站一键恢复）`,

  // 归属信息与跳转
  goToHubToEdit: "去总样品库修改 →",
  currentHubSampleLabel: "当前所属样品",
  unlinkedSampleText: "未归入任何样品",
  ignoredSampleText: "已在收件箱忽略",
  groupManageLabel: "视图操作",
  groupManageHubHint: "样品分组、跨方案对照与合并请在「总样品库」中统一管理。",
  openHubButton: "打开总样品库",
  hubSampleNotePrefix: "配方/工艺：",

  // 统计口径说明（大白话）
  sampleSdNote: "样本标准差",
  noBucketEmptyHint: "当前筛选条件下没有可展示的常规循环统计组（未归类或仅含非循环表征的数据不会生成空行）。",
  noBucketUnlinkedTip: "如果文件尚未归类，请点击上方横幅前往收件箱快速归入样品。",
  nonCyclingBadgeCount: (label: string, count: number) => `${label} ${count}`,
  chartEmptyHint: "当前筛选条件下没有可绘制的统计柱子（空组已自动隐藏）",

  // 芯片文案
  chipSchemeUnlinked: "仅看未归类",
  chipScheme: (name: string) => `方案 · ${name}`,
  chipSample: (name: string) => `样品 · ${name}`,
  chipRateMeasured: "倍率分桶 · 实测电流 (mA/g)",
  chipShowNoDischarge: "显示未放电文件",
  chipHideDeadCells: "隐藏疑似废电池",
  chipNoCollapseSnapshots: "不合并同电池旧快照",

  // Item 19：标题行精简账本芯片、就地批量归类、紧凑排版
  viewModeSampleStats: "按样品统计",
  viewModeSampleStatsTip: "按样品、倍率和电压窗自动分组计算均值±标准差",
  unlinkedChip: (total: number, valid: number) => `待归类 ${total} · 有效 ${valid}`,
  unlinkedGoLink: "去归类 ›",
  unlinkedLedgerTitle: "当前目录未归类账本",
  unlinkedLedgerFormula: (c: HubUnlinkedCountPayload) => {
    const total = c.totalPendingEcCount ?? 0;
    const physical = c.physicalPendingEcCount ?? total;
    const shaDup = c.shaDupSkippedCount ?? Math.max(0, physical - total);
    const valid = c.strictValidPendingEcCount ?? c.validPendingEcCount ?? total;
    const noDis = c.noDischargePendingCount ?? 0;
    const dead = c.deadPendingCount ?? 0;
    const snapDup = c.snapshotDupPendingCount ?? 0;
    const left = shaDup > 0 ? `${physical} → ${total}（合并 ${shaDup} 重复）` : `${total} 份`;
    const parts = [`${valid} 有效`];
    if (noDis > 0) parts.push(`${noDis} 未放电`);
    if (dead > 0) parts.push(`${dead} 疑似废`);
    if (snapDup > 0) parts.push(`${snapDup} 旧版`);
    return `${left} = ${parts.join(" + ")}`;
  },
  bulkSelectedSummary: (rowCount: number, uniqueCount: number) =>
    uniqueCount < rowCount
      ? `已选 ${rowCount} 行（去重 ${uniqueCount} 份）`
      : `已选 ${rowCount} 行`,
  bulkSelectedCompact: (rowCount: number, uniqueCount: number) =>
    uniqueCount < rowCount
      ? `已选 ${rowCount} 行 · 去重 ${uniqueCount} 份`
      : `已选 ${rowCount} 行`,
  bulkAssign: "归入样品…",
  bulkCompare: (count: number) => `对比 ${count}`,
  bulkExportSelected: "导出所选",
  bulkIgnore: "收件箱忽略",
  bulkExclude: "移入剔除站",
  bulkClear: "清空",
  unlinkedDockSelected: (count: number) => `已选 ${count} 份`,
  densityCompact: "紧凑",
  densityComfortable: "舒适",
  layoutTableFirst: "表格优先",
  layoutChartFirst: "图表优先",

  // Item 19：统计表语义与零分组指引
  starPriorityTip: "标为优先候选代表",
  starPriorityActiveTip: "已标为优先候选代表（点击取消）",
  repManualGroupClickTip: "手动指定代表样（点击标为优先候选）",
  repSourceAuto: "未指定",
  repSourceManual: "指定",
  repSourcePriority: "优先候选",
  repRestoreAuto: "取消代表",
  repSet: "设代表",
  excludeStatsOnlyTip: "从统计剔除（仅不参与均值±标准差，区别于在收件箱忽略）",
  restoreStatsOnlyTip: "恢复参与本表均值±标准差统计",
  replicateChartHint: "点柱展开分组 · 点散点定位单颗",
  replicateColumnsButton: "列",
  replicateColumnsHint: "默认精简 6 列以便一屏查看；切换图表指标时会自动显示对应列。",
  emptyReplicateUnlinkedTitle: "当前电化学文件尚未归入任何样品",
  emptyReplicateUnlinkedDesc: "可在下方「未归类文件」里直接勾选并归入样品，或前往收件箱按包裹快速分拣。",
  emptyReplicateNonCyclingTitle: "已归类样品均为非循环测试",
  emptyReplicateNonCyclingDesc: "倍率、GITT、纯活化等测试不参与常规循环统计，可在下方折叠栏查看。",
  emptyReplicateFilteredTitle: "当前筛选条件下没有可统计的分组",
  emptyReplicateFilteredDesc: "试试清除部分筛选条件，或切换到「单颗明细」查看全部文件。",
  emptyReplicateNoValidTitle: "当前没有可统计的有效循环数据",
  emptyReplicateNoValidDesc: "已归类文件均为未放电、疑似废电池或解析失败，可在单颗明细中查看原因。",
  clearFiltersButton: "清除筛选",
  viewSingleCellsButton: "查看单颗明细",
};
