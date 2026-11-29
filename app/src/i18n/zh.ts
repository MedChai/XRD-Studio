import { version } from "../../package.json";

/** 界面文案(中文)。
 *
 * 为什么用集中常量而不是 i18n 库:
 * 本软件当前只有中文一种语言,引入 i18next/react-intl 会带来 Provider、
 * 语言包加载与持久化三层开销,收益为零。集中常量的两个实际好处是
 * ①文案有单一来源,统一措辞只需改这里;②`as const` 让 key 拼写错误在
 * `tsc` 阶段直接报错 —— 这正是放弃 i18n 库后最需要的补偿。
 *
 * 约定:
 *  - 带参数的文案写成函数,不要用字符串拼接(中文语序与英文不同,
 *    拼接后无法调整)。
 *  - 科学术语与品牌缩写保留英文,理由见下。
 */

/** 刻意保留英文的文案 —— 译成中文反而降低可读性。
 *
 *  - `2θ` / `FWHM` / `Area` / `Intensity` / `Prominence`:XRD 领域的通用符号
 *    与量名,中文文献里也直接写 FWHM。
 *  - `AsLS` / `Poly` / `Savgol`:算法名。
 *  - `XRD Studio`:产品名。
 *  - 样品名占位符(`LFP-500C`)与文件格式(`CSV · TXT · XY · DAT`):数据,不是文案。
 */
export const t = {
  app: {
    name: "XRD Studio",
  },

  topbar: {
    search: "搜索 (Ctrl+K)",
    settings: "设置",
    trend: "结构趋势",
    import: "导入",
  },

  /** 顶栏工作区切换:XRD 谱图 与 电化学数据 各自独立。 */
  workspace: {
    xrd: "谱图",
    ec: "电化学数据",
  },

  project: {
    /** 顶栏项目切换器:未选中任何项目 */
    none: "未选择项目",
    empty: "还没有项目",
    newProject: "新建项目",
    newProjectEllipsis: "新建项目…",
    dialogTitle: "新建项目",
    nameLabel: "名称",
    namePlaceholder: "LFP Study",
    descriptionLabel: "描述(可选)",
    descriptionPlaceholder: "选填",
    cancel: "取消",
    create: "创建",
    creating: "创建中…",
    created: (name: string) => `已创建项目 ${name}`,
  },

  trend: {
    title: "结构趋势",
    xAxis: "横轴",
    metric: "纵轴",
    loading: "计算中…",
    empty: "该项目下还没有数据。先导入并运行结构分析。",
    notAnalyzed: "尚未分析(点此数据集可先运行分析)",
    open: "结构趋势",
    sourceHint:
      "晶胞参数取自全谱精修(与晶面标注同源,含零点校正)。空心点表示该数据集尚未运行结构分析,不参与连线。",
    /** 轴/指标显示名。a / c / c·a⁻¹ 是领域记号,保留符号本身 */
    metrics: {
      a: "a (Å)",
      c: "c (Å)",
      c_over_a: "c/a",
      cell_volume: "晶胞体积 (Å³)",
      i003_i104: "I(003)/I(104)",
      fwhm_003: "FWHM(003)",
      rwp: "Rwp",
    } as Record<string, string>,
    axes: {
      temperature: "煅烧温度",
      batch: "批次",
      index: "导入顺序",
    } as Record<string, string>,
  },

  library: {
    title: "数据库",
    search: "搜索",
    newExperiment: "新建实验",
    newExperimentName: "实验名称",
    newExperimentPlaceholder: "如 GENBB-1",
    experimentCreated: "实验已创建",
    noExperiments: "该项目下还没有实验",
    createFirst: "新建第一个实验",
    batchLabel: "批次",
    addToCompare: "加入对比",
    removeFromCompare: "移出对比",
    clearCompare: "清空对比",
    compareHint: (n: number) => `对比中 ${n} 条(点曲线名可移除)`,
    compareFull: "对比最多 6 条,请先移除一些",
    empty: "还没有样品。点击「导入」开始。",
    newProject: "新建项目",
    importNewSample: "导入 / 新建样品",
    /** 条目上的悬浮菜单 */
    more: "更多操作",
    rename: "重命名",
    delete: "移到回收站",
    /** 右键 / ⋯ 菜单:定位到磁盘上的实际文件 */
    revealStored: "定位项目副本",
    revealSource: "定位原始文件",
    /** 浏览器 dev 没有系统 shell:降级展示路径(已尽力复制) */
    revealPath: (p: string) => `浏览器预览模式,文件路径:${p}`,
    trash: "回收站",
  },

  sample: {
    title: "实验信息",
    name: "实验名称",
    temperature: "煅烧温度",
    temperaturePlaceholder: "如 750",
    duration: "保温时间",
    durationPlaceholder: "如 12h",
    material: "材料体系",
    materialPlaceholder: "如 NCM811",
    batch: "批次",
    batchPlaceholder: "如 第一批",
    notes: "备注",
    saved: "实验信息已保存",
    hint: "温度/批次是「结构趋势」图的横轴 —— 填了才能在趋势图上按条件排列。",
    edit: "编辑实验信息",
    wavelength: "波长 (Å)",
    wavelengthPlaceholder: "如 1.5406(Cu Kα),0.3–3.0",
    wavelengthInvalid: "波长必须是 0.3–3.0 之间的数字",
  },

  rename: {
    title: "重命名",
    label: "新名称",
    cancel: "取消",
    confirm: "确定",
    saving: "保存中…",
  },

  trash: {
    title: "回收站",
    empty: "回收站是空的",
    /** 每条的层级路径标签 */
    kindBatches: "批次",
    kindProjects: "项目",
    kindSamples: "样品",
    kindDatasets: "数据集",
    kindEcCells: "电化学 · 蓝电",
    kindChi: "电化学 · 辰华",
    restore: "恢复",
    purge: "彻底删除",
    purging: "删除中…",
    confirmPurge: "确认删除?",
    purgeAll: "清空回收站",
    confirmPurgeAll: "确认清空?",
    close: "关闭",
    /** 「彻底删除」是不可恢复的,文案必须说清后果 */
    purgeWarning: "彻底删除后数据与文件都无法恢复。",
    childHint: (n: number) => `含 ${n} 个子项`,
    /** 操作结果 toast(此前硬编码在 store 里) */
    toastDeleted: (n: number) => (n > 0 ? `已移入回收站(含 ${n} 个数据集)` : "已移入回收站"),
    toastRestored: (names: string) =>
      names ? `已恢复(并一并恢复其所属 ${names})` : "已恢复",
    toastPurged: "已彻底删除",
    toastEmptied: "回收站已清空",
  },

  status: {
    saved: "已保存",
    unsaved: "参数未保存",
    saving: "保存中…",
    computing: "计算中…",
    /** 峰参数改过但还没点「检测峰」固化 */
    peaksDirty: "峰未固化",
    points: (n: string) => `${n} 点`,
    pointsDisplay: (display: string, source: string) =>
      `显示 ${display} 点 / 原始 ${source} 点`,
  },

  plot: {
    current: "当前谱图",
    placeholder: "XRD 图谱",
    /** 曲线显示模式。中文比英文窄,不存在 Segmented 宽度问题 */
    overlay: "叠加",
    stacked: "堆叠",
    crosshair: "十字光标",
    toggleMode: "叠加模式切换",
    fitAll: "适应全部(双击图表 / Ctrl+0)",
    /** 导出出版图 */
    exportFigure: "导出图",
    exportTitle: "导出 XRD 图",
    exportHint:
      "白底、矢量优先,与界面深浅色无关。图内字体可在「设置 → 绘图」中切换;峰标签只标有晶面归属的峰,ambiguous 用斜体。",
    exportSize: "尺寸",
    exportSingle: "单栏 85 mm",
    exportDouble: "双栏 170 mm",
    exportFormat: "格式",
    exportPeakLabels: "峰标签",
    exportUseZoom: "按当前缩放",
    exportUseZoomHint: "勾选后只导出当前视口,否则导出全谱",
    exportPreview: "正在生成预览…",
    layoutPreview: "出版图排版预览",
    layoutReset: "恢复自动排版",
    layoutMoveHint: "拖动图例或峰标签可移动位置。也可按 Tab 选中，再用方向键微调；按住 Shift 每次移动 10 像素。",
    layoutScaleHint: "选中图例后，拖动右下角可等比缩放。",
    layoutWrapHint: "拖动图例左右边缘可调整换行宽度。",
    layoutNoTargets: "当前图中没有可调整的图例或峰标签。",
    layoutLegend: "图例",
    layoutPeak: (text: string) => `峰标签 ${text}`,
    layoutScale: "等比缩放图例",
    layoutWrapLeft: "调整图例左边缘",
    layoutWrapRight: "调整图例右边缘",
    layoutPixels: (n: number) => `${n} 像素`,
    exportCancel: "取消",
    exportConfirm: "导出",
    exportBusy: "正在导出…",
    exportFailed: "导出失败",
    exportNoDataset: "当前没有可导出的数据集",
    /** 电化学图出版导出(与 XRD 同一套版式) */
    exportEcTitle: "导出电化学图",
    exportEcHint:
      "白底、矢量优先,与 XRD 出版图同一套版式;图内字体在「设置 → 绘图」切换。",
  },

  inspector: {
    processing: "处理",
    highNi: "高镍结构分析",
    profile: "材料档案",
    noProfile: "暂无材料档案",
    createProfile: "新建档案",
    profileCreated: "材料档案已创建",
    defaultProfileName: "高镍无钴层状默认档案",
    /** 杂相保守报 none 后必须提示 —— "没标"不等于"没有杂相" */
    unassignedHint: (n: number) =>
      `存在 ${n} 个未归属峰 —— “没标”不代表“没有杂相”:样品含残碱(Li₂CO₃/LiOH)、尖晶石等未建模物相时峰会如实报未归属。`,
    runHighNi: "运行高镍分析",
    highNiRunning: "分析中…",
    highNiDone: "高镍分析完成",
    mixingRisk: "Li/Ni 混排风险",
    riskLow: "低",
    riskMedium: "中",
    riskHigh: "高",
    riskUnknown: "未知",
    layeredOrder: "层状结构",
    orderGood: "良好",
    orderAcceptable: "可接受",
    orderDegraded: "偏弱",
    orderUnknown: "未知",
    split006102: "006/102 分裂",
    split018110: "108/110 分裂",
    confidence: "置信度",
    crop: "分析范围裁剪",
    cropMin: "裁剪起点",
    cropMax: "裁剪终点",
    cropMinPlaceholder: "起点",
    cropMaxPlaceholder: "终点",
    cropUnit: "单位: 2θ (°)",
    useVisibleRange: "使用当前视图范围",
    cropInvalid: "裁剪范围无效,请检查起点和终点",
    background: "背景扣除",
    method: "方法",
    smoothness: "平滑度",
    asymmetry: "不对称度",
    order: "阶数",
    smoothing: "平滑",
    window: "窗口长度",
    peaks: "寻峰",
    sensitivity: "灵敏度",
    sensitivityLow: "低",
    sensitivityMed: "中",
    sensitivityHigh: "高",
    minHeight: "最小峰高",
    minDistance: "最小峰距",
    advanced: "高级",
    prominence: "显著度",
    width: "峰宽",
    labels: "峰标签",
    detectPeaks: "检测峰",
    detecting: "检测中…",
    detected: (n: number) => `已检测到 ${n} 个峰并保存`,
    annotateHkl: "按高镍 R-3m 标注",
    annotating: "标注中…",
    annotateExpect: "仅用于已知高镍层状正极，按 R-3m 模型归属晶面",
    annotatedHkl: (n: number) => `已标注 ${n} 个峰的晶面`,
    annotatePartial: (matched: number, total: number) =>
      `只匹配上 ${matched}/${total} 个峰 —— 当前图与已保存参数不一致,请先点「检测峰」固化后再标注`,
    annotationTitle: "标注依据(本谱精修)",
    annotationStale: "处理参数已修改,当前标注基于旧参数 —— 点「标注晶面」刷新",
    presetSection: "参数预设",
    presetNamePlaceholder: "预设名称",
    presetSave: "存为预设",
    presetApply: "应用",
    /** 套用范围(此前固定整项目,会误改全部数据集) */
    presetScopeLabel: "套用范围",
    presetScopeCurrent: "当前数据集",
    presetScopeSelected: "所选数据集",
    presetScopeProject: "整项目",
    presetNoTarget: "没有可套用的数据集",
    presetSaved: (name: string) => `已保存预设「${name}」`,
    presetApplied: (n: number) => `已把预设应用到 ${n} 个数据集`,
    presetNone: "暂无预设",
    presetNameRequired: "请先填写预设名称",
    presetPick: "选择预设",
    zeroShift: "零点偏移",
    annotationHint:
      "晶胞按本谱精修;Rwp 越低拟合越可信。归属依据可按峰表「晶面」列的悬停提示查看。",
    areaRatio: "I(003)/I(104) 面积比",
    heightRatio: "I(003)/I(104) 峰高比",
    rOrder: "R_order (006+102)/101",
    display: "显示",
    /** 横轴视图切换(§4.1):2θ/d/Q 是领域符号,保留不译 */
    xAxisView: "横轴",
    xAxisTwoTheta: "2θ",
    xAxisD: "d",
    xAxisQ: "Q",
    xAxisGeneric: "该数据集采集轴无法换算",
    xAxisViewHint: "只影响显示;峰表结果仍按采集轴存储",
    normalization: "归一化",
    normalizationValue: "最大值 = 100",
    offset: "纵向偏移",
    showBackground: "显示背景",
    needBackgroundFirst: "请先在上方启用背景扣除",
    smoothingWarning: "⚠ 当前 FWHM / Area 在平滑后曲线上计算",
    statusSaved: "已保存",
    statusPreviewing: "计算中…",
    statusCommitting: "保存中…",
    statusNoDataset: "选择左侧样品开始",
    // 引擎返回的是内部枚举值。直接渲染会在中文界面里出现 clear / weak /
    // unresolved / not_found 与 high / medium / low —— 用户看不懂,而这些
    // 恰恰是"这个结果可不可信"的关键信息。
    splitClear: "已分开",
    splitWeak: "分裂不明显",
    splitUnresolved: "未分开",
    splitNotFound: "未找到峰",
    confHigh: "高",
    confMedium: "中",
    confLow: "低",
    staleResult: "结果基于旧版数据,请重新运行分析",
  },

  peaks: {
    title: "峰列表",
    colIndex: "#",
    colPosition: "2θ",
    colIntensity: "强度",
    colFwhm: "FWHM",
    colArea: "面积",
    colHkl: "晶面",
    colLeft: "左界",
    colRight: "右界",
    empty: "未检出峰",
    boundsHint: "双击左界/右界可编辑(需先「检测峰」固化),回车确认",
    boundsNeedStore: "峰未固化 —— 先点「检测峰」再编辑积分边界",
    boundsInvalid: "右界必须大于左界",
    boundsSaved: "边界已更新,面积已重算",
    manualBadge: "手动",
    /** 晶面悬停提示:把归属依据摊开(§14 dominance 一路带到 UI) */
    hkl: {
      ambiguousAlts: (alts: string) => `双峰未分开,候选:${alts}`,
      ambiguous: "双峰未分开,无法唯一归属",
      noneWeak: (weak: string) =>
        `该 2θ 处没有占主导的 R-3m 允许反射 —— 近邻弱匹配:${weak}(疑似杂相或未建模峰)`,
      none: "该 2θ 附近没有本物相(R-3m)的允许反射,可能是杂相或未建模的峰",
      noneShare: (base: string, pct: string) => `${base}(最强也仅占 ${pct}%)`,
      dominance: (pct: string) => `归属依据:该反射贡献 ${pct}%`,
      others: (alts: string) => `附近还有:${alts}`,
    },
  },

  import: {
    title: "导入 XRD 数据",
    mappingTitle: "选择数据列",
    pickFile: "点击选择文件",
    formats: "CSV · TXT · XY · DAT",
    fileCount: (n: number) => `${n} 个文件`,
    projectLabel: "项目",
    newSampleLabel: "新样品名",
    newSamplePlaceholder: "LFP-500C",
    defaultSampleName: "新样品",
    // 归属三选一 —— 此前只有"新建样品"一条路,每导一次就多一个文件夹,
    // 用户没法把一批文件归到同一个实验下。
    destLabel: "归属",
    destNew: "新建实验",
    destExisting: "已有实验",
    destExistingEmpty: "该项目下还没有实验",
    batchLabel: "批次(可选)",
    batchPlaceholder: "留空则不分组",
    batchHint: "同一次制样的可归一批",
    /** 采集坐标与波长:导入时问清,避免非 Cu 靶静默错位 */
    axisLabel: "采集坐标",
    axisHint: "与波长",
    axisTwoTheta: "2θ (°)",
    axisD: "d (Å)",
    axisQ: "Q (Å⁻¹)",
    wavelengthHint: "留空沿用样品波长，填写后固定为本次采集波长。Cu Kα=1.5418,Co Kα≈1.789 —— 填错会让 d 值与晶面标注整体错位",
    scanFolder: "导入整个文件夹",
    folderNeedsDesktop: "文件夹导入需要桌面版;浏览器开发模式请手动选择文件",
    scanTitle: "确认实验分组",
    scanHint: (n: number) =>
      `扫描到 ${n} 个文件,按文件名建议分为以下几组。分组只是建议,请核对后再导入。`,
    scanGroupFiles: (n: number) => `${n} 个文件`,
    scanConfirm: "确认导入",
    scanNoGroups: "该文件夹下没有可导入的数据文件",
    scanPartial: (ok: number, bad: number) =>
      `已导入 ${ok} 个,${bad} 个失败`,
    colHeader: (n: number) => `第 ${n} 列`,
    xAxis: "X 轴列",
    yAxis: "Y 轴列",
    cancel: "取消",
    import: "导入",
    importing: "导入中…",
    needProject: "请先创建项目",
    imported: (n: number) => `导入 ${n} 个数据集`,
    failed: (n: number) => `${n} 个文件无法读取`,
    done: "完成",
    duplicate: (project: string, sample: string, dataset: string) =>
      `重复数据:${project} / ${sample} / ${dataset}`,
    duplicateTitle: "发现重复文件",
    duplicateHint: (n: number) =>
      `有 ${n} 个文件此前已导入过。可以打开已有数据,或仍然导入一份副本。`,
    openExisting: "打开已有",
    importAnyway: "仍然导入",
  },

  command: {
    importData: "导入 XRD 数据",
    newProject: "新建项目",
    detectPeaks: "检测峰",
    fitAll: "适应全部(回到全局视图)",
    exportPeaks: "导出峰表 (CSV)",
    exportData: "导出处理后数据 (CSV)",
    exportBatch: "批量导出(当前项目全部峰表+数据)",
    exportBatchDone: (n: number) => `批量导出完成:${n} 个文件`,
    exportFigure: "导出当前图表 (PNG)",
    exportFigureSvg: "导出当前图表 (SVG)",
    exportPending: "当前没有可导出的数据集",
    exportSuccess: "导出完成",
    exportCancelled: "已取消导出",
    switchToLight: "切换浅色模式",
    switchToDark: "切换深色模式",
    renameDataset: "重命名当前数据集",
    trashDataset: "将当前数据集移到回收站",
    openTrash: "打开回收站",
    groupCommands: "命令",
    groupSamples: "样品",
    placeholder: "搜索命令或样品…",
    noMatch: "无匹配结果",
    title: "命令面板",
  },

  settings: {
    tabGeneral: "通用",
    tabAppearance: "外观",
    tabData: "数据",
    tabPlot: "绘图",
    tabAbout: "关于",
    appearance: "外观",
    theme: "主题",
    themeSystem: "跟随系统",
    themeLight: "浅色",
    themeDark: "深色",
    accent: "强调色 · 蓝(Graphite 暂未开放)",
    plotTitle: "绘图",
    figureFont: "图内字体",
    fontTimes: "Times New Roman",
    fontArial: "Arial",
    fontSystem: "跟随界面",
    figureFontHint:
      "只作用于「导出图」生成的出版图,不影响界面显示。默认 Times New Roman,与多数期刊正文一致。",
    version: `V${version}`,
    techStack: "Tauri 2 · React · ECharts · Python Engine",
    nonDestructive: "数据非破坏性管理,原始谱永不被修改。",
    pending: (tab: string) => `${tab}设置将在 Milestone 5–6 落地`,
    /** Data 页:数据存哪了/崩溃看什么(README §8.3) */
    dataTitle: "数据与存储",
    dataRootLabel: "数据存储位置",
    dataRootHint: "XRD 谱文件副本按项目保存在 projects 文件夹中",
    openDataDir: "打开数据目录",
    openLog: "打开日志",
    openLogMissing: "日志文件还不存在(引擎尚未写过日志)",
    revealFailed: (err: string) => `无法打开:${err}`,
  },

  empty: {
    hint: "拖入衍射数据文件开始分析",
    importButton: "导入 XRD 数据",
    dropHere: "拖入 XRD 数据",
  },

} as const;
