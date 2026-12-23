/** 总样品库模块中文文案（大白话、无工程黑话；不修改共享 i18n/zh.ts）。 */

import type { HubEcRole, HubHealthFlag, HubIgnoreReasonCode, HubXrdRole } from "../../types/hub";

export const HUB_COPY = {
  title: "总样品库",
  tabs: {
    archive: "档案",
    overview: "性能总览",
    inbox: "收件箱",
  },
  scheme: {
    section: "研究方案",
    new: "新建方案",
    edit: "编辑方案",
    delete: "删除方案",
    deleteConfirm: (name: string, sampleCount: number) =>
      `确定删除方案「${name}」？其中 ${sampleCount} 个样品记录及关联关系会被移除，但原始 XRD 谱图和电化学文件不会被删除。`,
    nameLabel: "方案名称",
    namePlaceholder: "例如：AlMg 比例筛选",
    noteLabel: "备注（选填）",
    notePlaceholder: "研究目标、温度梯度或配方说明",
    colorLabel: "标识颜色",
    empty: "还没有研究方案，先建一个开始整理样品。",
    searchPlaceholder: "搜索方案或样品…",
    addRef: "引入其他方案对照样",
    refSection: "跨方案对照",
    refRemove: "取消引用",
    refBadgeDefault: "对照",
  },
  sample: {
    new: "新建样品",
    edit: "编辑样品",
    delete: "删除样品",
    deleteConfirm: (name: string) =>
      `确定删除样品「${name}」？仅移除档案条目与关联记录，原始 XRD 谱图和电化学文件均会保留。`,
    moveTo: "移到方案…",
    nameLabel: "样品名称",
    namePlaceholder: "例如：Nb-1-250-770",
    formulaLabel: "配方 / 化学式",
    formulaPlaceholder: "例如：LiNi0.9Co0.05Mn0.04Nb0.01O2",
    processLabel: "工艺备注",
    processPlaceholder: "烧结温度、包覆方式、组装备注等",
    colorLabel: "标识颜色",
    emptyInScheme: "该方案下还没有样品",
    noSelection: "从左侧选择一个样品查看档案，或前往「收件箱分拣」快速归类数据。",
    referencedBy: "被以下方案引作对照：",
    noRefs: "暂未引用其他方案的样品",
    save: "保存",
    cancel: "取消",
    create: "创建",
    saved: "已保存",
    formulaEmpty: "未填写配方",
    processEmpty: "未填写工艺备注",
  },
  refPicker: {
    title: "引入跨方案对照样",
    subtitle: "直接引用其他方案里的样品，不复制实体与数据关联。",
    labelInput: "对照标签",
    labelPlaceholder: "空白对照 / 基准 / 参比",
    searchPlaceholder: "搜索其他方案的样品…",
    empty: "其他方案中暂无可选样品。",
    alreadyAdded: "已引用",
    add: "引入",
  },
  xrd: {
    section: "XRD 谱图",
    primary: "主代表 XRD",
    setPrimary: "设为主代表 XRD",
    open: "去 XRD 页面打开",
    unlink: "移除关联",
    goAssign: "去收件箱归类 XRD",
    empty: "暂未收录 XRD 谱图。可在 XRD 侧栏一键归入，或到收件箱分拣。",
    points: (n: number) => `${n.toLocaleString()} 点`,
    roles: {
      as_prepared: "原始粉",
      retest: "复测",
      post_cycling: "循环后",
      heated: "热处理",
      other: "其他",
    } satisfies Record<HubXrdRole, string>,
    assignButton: "归入总样品库",
    assignTitle: "归入总样品库",
    assignEmpty: "还没有总样品，请先到「总样品库」新建方案与样品。",
    assignRole: "谱图角色",
    assignPrimary: "同时设为主代表 XRD",
    assignDone: (sampleName: string) => `已归入「${sampleName}」`,
    viewInHub: "在总样品库查看",
    alreadyLinked: "已归入",
  },
  ec: {
    section: "电化学数据",
    open: "去电化学页面打开",
    unlink: "移除关联",
    offline: "当前离线（显示保存的摘要快照）",
    offlineToast: "原文件当前不在监控目录或已离线，仅可查看摘要快照",
    goAssign: "去收件箱归类电化学数据",
    empty: "暂未收录电化学数据。前往「收件箱分拣」可按包或快捷键快速归入。",
    primaryMark: "主档",
    setPrimary: "标为主档",
    groups: {
      cycling: "常规循环",
      rate_test: "倍率测试",
      gitt: "GITT",
      activation: "纯活化",
      cv: "CV",
      eis: "EIS",
      other: "其他",
    } satisfies Record<Exclude<HubEcRole, "auto">, string>,
    roles: {
      auto: "自动识别",
      cycling: "常规循环",
      rate_test: "倍率测试",
      gitt: "GITT",
      activation: "纯活化",
      cv: "CV",
      eis: "EIS",
      other: "其他",
    } satisfies Record<HubEcRole, string>,
    health: {
      ok: "正常",
      no_discharge: "未放电",
      dead: "极低/死电池",
      warning: "需留意",
    } satisfies Record<HubHealthFlag, string>,
    snapshotDup: "同电池旧版本",
    snapshotKeeper: "建议保留主版",
    dupCopies: (n: number) => `${n} 份完全相同文件`,
  },
  inbox: {
    pools: {
      ec: "电化学数据",
      xrd: "XRD 谱图",
    },
    states: {
      pending: "待归类",
      ignored: "已忽略（可恢复）",
      linked: "已归入",
    },
    prescreen: {
      title: "自动发现可先跳过的异常/重复文件",
      subtitle: "点击只放进「已忽略」，不会删除任何原始文件，随时可以恢复。",
      noDischarge: (n: number) => `未放电（${n}）`,
      deadCell: (n: number) => `疑似废电池（${n}）`,
      snapshotDup: (n: number) => `同电池旧版本（${n}）`,
      preview: "查看清单",
      hidePreview: "收起清单",
      ignoreNow: (n: number) => `确认忽略这 ${n} 份`,
      ignoreOneClick: "一键忽略",
      ignoredToast: (n: number) => `已忽略 ${n} 份文件（可在「已忽略」里恢复）`,
    },
    tray: {
      title: "快捷样品槽",
      hint: "选中后按 1–9 归入样品，按 I 忽略。方向键移动，空格勾选，回车看明细，Esc 退出。",
      emptySlot: "点击放样品",
      addSlot: "加一个槽",
      removeSlot: "清空此槽",
      pickSample: "选择放入此槽的样品",
      magnetOn: (name: string) => `吸铁石模式已开启：点任意包裹或文件直接吸入「${name}」，按 Esc 退出`,
      magnetTitle: "开启吸铁石连点模式",
      magnetOffTitle: "退出吸铁石连点模式 (Esc)",
      stampAction: (slot: number, name: string) => `按 ${slot} 归入 ${name}`,
    },
    cluster: {
      assignAll: "整包归入",
      expand: "拆包单选",
      collapse: "收起明细",
      itemsCount: (n: number) => `${n} 份文件`,
      validCount: (n: number) => `有效主版 ${n}`,
      issueCount: (n: number) => `异常/空 ${n}`,
      dupCount: (n: number) => `旧版本 ${n}`,
      conflictPrefix: "疑似错放：",
      ignore: "忽略",
      restore: "恢复到待归类",
      linkedTo: (name: string) => `已归入：${name}`,
      reassign: "改归其他样品",
      unlink: "移出样品",
      noMatch: "当前分类下没有数据",
      emptyPendingEc: "所有电化学数据都已经分拣完毕！",
      emptyFilteredEc: "当前筛选条件下没有匹配的文件。",
      emptyPendingXrd: "所有 XRD 谱图都已经归入总样品库！",
      emptyIgnored: "还没有已忽略的文件。",
      emptyLinked: "还没有已归入的数据。",
      loading: "正在读取收件箱文件清单…",
      noFolderTitle: "还没有选择电化学数据文件夹",
      noFolderDesc: "先在「电化学数据」工作区选择一个要跟踪的文件夹，这里就会自动汇总所有待归类文件。",
      chooseFolderButton: "去选择电化学文件夹 →",
      scopePrefix: "当前仅看子目录：",
      clearScope: "查看全部文件夹",
      ledgerLine: (c: {
        ecPhysicalPending: number;
        ecShaDupSkipped: number;
        ecPending: number;
        ecValidPending: number;
        ecNoDischargePending: number;
        ecDeadPending: number;
        ecSnapshotDupPending: number;
      }) => {
        const parts: string[] = [`有效主版 ${c.ecValidPending}`];
        if (c.ecNoDischargePending > 0) parts.push(`未放电 ${c.ecNoDischargePending}`);
        if (c.ecDeadPending > 0) parts.push(`疑似废电池 ${c.ecDeadPending}`);
        if (c.ecSnapshotDupPending > 0) parts.push(`旧版本 ${c.ecSnapshotDupPending}`);
        const head =
          c.ecShaDupSkipped > 0
            ? `共 ${c.ecPhysicalPending} 份原文件，已合并 ${c.ecShaDupSkipped} 份完全重复 → ${c.ecPending} 份待归类：`
            : `共 ${c.ecPending} 份待归类：`;
        return `${head}${parts.join(" · ")}`;
      },
      dragHint: "拖到上方样品槽或左侧样品",
      firstDis: (v: number) => `首放 ${v.toFixed(1)} mAh/g`,
      endDis: (v: number) => `末放 ${v.toFixed(1)} mAh/g`,
      cycles: (n: number) => `${n} 圈`,
      ignoreReasons: {
        no_discharge: "未放电",
        dead_cell: "疑似废电池",
        snapshot_dup: "同电池旧版本",
        manual: "手动忽略",
      } satisfies Record<HubIgnoreReasonCode, string>,
    },
    undo: "撤销",
    assignedToast: (count: number, name: string) => `已把 ${count} 份数据归入「${name}」`,
    restoredToast: (count: number) => `已恢复 ${count} 份到待归类`,
    undoneToast: "已撤销刚才的操作",
    searchPlaceholder: "搜索文件名、目录或通道…",
    onlyConflict: "只看疑似错放",
    onlyValid: "只看有效主版",
  },
  statusBar: (schemes: number, samples: number, validPending: number) =>
    `总样品库 · ${schemes} 个方案 · ${samples} 个样品 · 待归类有效主版 ${validPending} 份`,
  purityNote: "仅用于档案收纳与数据归类；性能均值、标准差和误差棒图请前往「电化学数据 → 性能总览」查看。",
} as const;

const PROGRAM_TYPE_LABELS: Record<string, string> = {
  cycling: "常规循环",
  rate_test: "倍率测试",
  gitt: "GITT",
  standalone_activation: "纯活化",
  special_activation: "专项激活",
  cv: "CV",
  eis: "EIS",
  unknown: "未识别",
};

export function hubProgramLabel(rawKey: string): string {
  if (Object.prototype.hasOwnProperty.call(PROGRAM_TYPE_LABELS, rawKey)) {
    return PROGRAM_TYPE_LABELS[rawKey];
  }
  const lower = rawKey.toLowerCase();
  if (Object.prototype.hasOwnProperty.call(PROGRAM_TYPE_LABELS, lower)) {
    return PROGRAM_TYPE_LABELS[lower];
  }
  return rawKey || "其他";
}

export const hubText = {
  back: (label: string) => `← ${label.startsWith("返回") ? label : `返回${label}`}`,
  archive: (name: string) => `返回样品档案「${name}」`,
  overview: "看此样品总览", sort: "去收件箱归类", first: "新建第一个样品", fromInbox: "去收件箱分拣建样",
  move: "移动到其他方案", compare: "作为其他方案对照（引用，不复制）", otherScheme: "先新建另一个方案",
  expand: "展开", collapse: "收起", all: (n: number) => `展开全部 ${n} 条`, less: "只看前 4 条",
  unlinked: (name: string) => `已移除「${name}」的关联`, unreferenced: (name: string) => `已取消引用「${name}」`,
  changed: "数据已变动，无法安全还原，请查看档案。", restored: "已还原", inherited: "默认颜色",
  close: "关闭", copy: "复制路径", copied: "路径已复制", copyFailed: "复制失败，请手动复制路径。",
  group: "包裹", file: "单文件", refresh: "刷新", retry: "重试", failed: "收件箱读取失败，请重试。",
  xrdSearch: "搜索名称、原始文件名、项目、实验或批次…", reset: "清除筛选", ignored: "已忽略",
  chooseAll: "全选筛选结果", invert: "反选", clear: "清空", removed: (n: number) => `已取消选择筛选范围外的 ${n} 份文件`,
  target: (name: string) => `目标样品：${name} · 点选卡片后可一键归入`, assign: "归入目标样品",
  count: (n: number) => `${n} 份`, selected: (n: number, total: number) => `选 ${n}/${total}`,
  totals: (packs: number, n: number) => `${packs} 包 · ${n} 份`, copies: (n: number, dup: number) => `（共 ${n} 份，已合并 ${dup} 份重复）`,
  selectedPrefix: "已选", valid: "有效", dead: "疑似废电池", no_discharge: "未放电", old: "旧版", issue: "异常", conflict: "疑似错放",
  details: "明细 ›", onlyHere: "仅此包", remaining: (n: number) => `选本包剩余有效 ${n} 份`,
  channel: (n: string) => `通道 ${n}`, firstDis: "首放", lastDis: "末放", cycles: "圈数", keeper: "对应主版", unknown: "未识别",
  create: "＋新建并归入", newSample: "＋新建样品", createTitle: "新建并归入", taking: (n: number) => `将归入 ${n} 份`,
  existing: (name: string, ec: number, xrd: number) => `同方案已有「${name}」，电化学 ${ec} 份，XRD ${xrd} 份。`,
  reuse: "直接归入已有样品", rename: "改名", firstScheme: "第一个方案名称", recent: (name: string) => `最近归入「${name}」`,
  multi: "如何建立样品？", merge: "合入同一个新样品", batch: "按包裹分别建样（预览确认）", preview: "确认每个包裹的归属",
  conflictName: "同一方案内重名，请改名", already: "文件已归入其他样品，请刷新核对。", badName: "名称需填写 1–80 个字",
  onlyIssues: "仅异常或旧版", retryFailed: "仅重试失败项", confirm: "确认建样", error: "未能建样，请重试。",
  more: "更多", replace: "替换样品", magnet: "进入磁吸", exit: "退出", history: "历史",
  returnLabel: "返回", pool: "数据类型", status: "归类状态", selection: "选择文件", selectAll: "全选",
  ecPool: "电化学", xrdPool: "XRD", clearSearch: "清空搜索", search: "搜索", filters: "查看进度和筛选文件",
  linkedProgress: (linked: number, total: number) => `已归入 ${linked} / ${total} 份`,
  progressNote: "已忽略的文件不计入归类进度", pendingCopies: (n: number, dup: number) => `待归类原文件 ${n} 份 · 已自动合并 ${dup} 份重复`,
  pendingAll: "全部待归类", pendingList: "待整理", validMain: "有效主版", oldVersion: "同电池旧版",
  review: "复核 / 忽略", programType: "测试类型", allTypes: "全部", rate: "倍率", inRange: "当前筛选范围",
  conflictNote: "疑似错放的文件也计入上面的分类", folder: "当前文件夹", currentView: "当前显示",
  addShortcut: "绑定或新建样品", bind: "绑定已有样品到快捷位", shortcut: (n: number) => `快捷键 ${n}`,
  manage: (name: string) => `管理快捷样品「${name}」`, clearSlot: "清空该位", newBound: (name: string) => `已新建「${name}」`,
  activeMagnet: "磁吸中", targetLabel: "目标", retryUndo: "重试撤销", restore: "恢复待归类", chooseShortcut: "选择快捷键",
  fullShortcuts: "快捷键已用完，选择要替换的样品", selectionChanged: "文件列表有变化，请返回收件箱重新勾选。",
  packCount: (n: number) => `${n} 包`,
  failedUndo: "未还原", noHistory: "暂无可撤销的操作", undoLatest: "撤销最近一次", newHere: "新建样品并绑定",
  root: "根目录", noData: "还没有文件。", busy: "正在保存…", noSelection: "请先勾选文件", backStep: "上一步",
} as const;

export const HUB_COLOR_PALETTE = [
  "#007aff",
  "#34c759",
  "#ff9f0a",
  "#af52de",
  "#ff3b30",
  "#32ade6",
  "#5856d6",
  "#a2845e",
] as const;

export function roleFromSummary(programType?: string, kind?: string): Exclude<HubEcRole, "auto"> {
  if (kind === "CV") return "cv";
  if (kind === "EIS") return "eis";
  if (programType === "cycling") return "cycling";
  if (programType === "rate_test") return "rate_test";
  if (programType === "gitt") return "gitt";
  if (programType === "standalone_activation" || programType === "special_activation") return "activation";
  return "other";
}

export function effectiveEcRole(role: HubEcRole, programType?: string, kind?: string): Exclude<HubEcRole, "auto"> {
  return role === "auto" ? roleFromSummary(programType, kind) : role;
}
