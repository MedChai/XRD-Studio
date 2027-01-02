/** 引擎调用客户端(§10.4)。
 *
 * 生产路径:invoke("engine_command", {cmd, payload}) → Rust → sidecar。
 * 开发兜底:纯 vite dev(非 Tauri 窗口)时使用确定性 mock 曲线,
 * 让 Milestone 1 的 UI 不依赖 sidecar 也能完整驱动。
 */

import type {
  ScanResult,
  TrendResult,
  AnnotationContext,
  CurvePayload,
  EngineResponse,
  HklCandidate,
  ImportResult,
  MetaFilePathResult,
  PeakResult,
  PipelineParams,
  PreviewResult,
  HighNiResult,
  MaterialProfile,
  ProjectNode,
  RestoreResult,
  SampleNode,
  SoftDeleteResult,
  SyncConfig,
  SyncConflictItem,
  SyncState,
  TrashItem,
  TrashKind,
  TrashListResult,
} from "../types/engine";
import type { CexDocument } from "../features/echem/cex/model";
import { mockEcFolder } from "./mockEcFolder";
import { mockHub } from "./mockHub";
import type {
  CellScalar,
  OverviewBatchResponse,
  OverviewExportResult,
  OverviewFoldersResponse,
  OverviewListResponse,
  OverviewOptions,
  OverviewPrewarmResponse,
} from "../features/echem/overview/model";
import type {
  CustomReplicateGroup,
  GroupPref,
  ReplicateAnnotateItemInput,
  ReplicateExportResult,
  ReplicateExportSheet,
  ReplicateMetaPayload,
  CellAnnotation,
} from "../features/echem/overview/replicates";

export type { ReplicateAnnotateItemInput as ReplicateAnnotateItem };

/**
 * 单次显示最多传给前端的点数。引擎仍用全量数据计算峰和指标，
 * 这里只限制主图与范围概览的显示负载。
 */
export const DISPLAY_MAX_POINTS = 5000;

/** 对比曲线的配色。**刻意避开 --accent 与 --plot-line** —— 那两条是当前
 *  分析对象的颜色,参考曲线用了会让用户分不清哪条才是正在分析的数据。 */
export const COMPARE_COLORS = [
  "#e8833a", "#3aa76d", "#a855c7", "#c74b6a", "#4a90d9", "#8a8f3a",
];

export const isTauri = "__TAURI_INTERNALS__" in window;

/** 拆 Rust 返回的字节包,并把曲线信封还原成 Float32Array。
 *
 *  **不做静默降级。** 长度对不上就抛错 —— 截断的曲线画出来是"谱图少了
 *  后半段",用户完全看不出是传输出了问题,只会以为数据本身有问题。
 */
function unwrapResponse<T>(raw: ArrayBuffer | number[]): EngineResponse<T> {
  const buf = raw instanceof ArrayBuffer ? new Uint8Array(raw) : Uint8Array.from(raw);
  if (buf.length < 4) throw new Error("引擎响应帧过短");
  const jsonLen =
    (buf[0] << 24) | (buf[1] << 16) | (buf[2] << 8) | buf[3];
  if (jsonLen < 0 || 4 + jsonLen > buf.length) throw new Error("引擎响应帧长度不符");
  const head = JSON.parse(
    new TextDecoder().decode(buf.subarray(4, 4 + jsonLen)),
  ) as EngineResponse<T>;
  const body = buf.subarray(4 + jsonLen);
  if (head.ok && head.data) attachBinary(head.data, body);
  return head;
}

/** 把二进制体按 __bin__.layout 切成 Float32Array,挂回 data 上。
 *
 *  **递归**:`datasets.curve` 的信封在 `data` 顶层,而
 *  `analysis.preview` 在 `data.curve` 里。只查顶层的话,preview 的曲线
 *  永远解不出来 —— 而且不会报错,只是图上没有曲线(所有点都是
 *  undefined),极难排查。
 *
 *  layout 是有序的:第 k 个字段对应第 k 段连续 f32[n]。切片顺序错了
 *  x 会读到 y 的值 —— 图能画出来,但完全是错的,所以这里严格按
 *  layout 顺序走,并校验总长度。 */
function attachBinary(data: unknown, body: Uint8Array): void {
  if (typeof data !== "object" || data === null) return;
  const holder = data as Record<string, unknown>;
  const meta = holder.__bin__ as
    | { bytes: number; n: number; layout: string[] }
    | undefined;
  if (!meta || !meta.layout || meta.n <= 0) {
    // 本层没有信封 —— 往下一层找(preview 的曲线嵌在 data.curve 里)
    for (const value of Object.values(holder)) {
      if (typeof value === "object" && value !== null) {
        attachBinary(value, body);
      }
    }
    return;
  }
  const expected = meta.n * meta.layout.length * 4;
  if (body.length !== expected) {
    throw new Error(
      `曲线数据长度不符:期望 ${expected} 字节,实际 ${body.length}`,
    );
  }
  const stride = meta.n * 4;
  meta.layout.forEach((name, i) => {
    // 必须 slice 而不是 subarray:subarray 与整个 body 共享底层
    // ArrayBuffer,而 body 之后可能还被别处引用;slice 出一份独立副本,
    // 生命周期清晰,且长度正好是 4n 字节(满足 Float32Array 的对齐要求)。
    const chunk = body.slice(i * stride, (i + 1) * stride);
    holder[name] = new Float32Array(chunk.buffer);
  });
  delete holder.__bin__;
}

export async function engineCommand<T>(
  cmd: string,
  payload: Record<string, unknown> = {},
): Promise<EngineResponse<T>> {
  if (isTauri) {
    const { invoke } = await import("@tauri-apps/api/core");
    // Rust 侧返回的是原始字节,约定与引擎帧一致(§9.1):
    //   [u32 BE jsonLen][json header][binary body]
    // 用 ipc::Response 而不是 Value 是为了让曲线二进制体走原始字节通道;
    // 若走 Value,serde 会把它转成 JSON 数组(每个字节一个数字),比
    // 原来的 number[] 还慢。
    const raw = await invoke<ArrayBuffer | number[]>("engine_command", {
      cmd,
      payload: JSON.stringify(payload),
    });
    return unwrapResponse<T>(raw);
  }
  return mockCommand(cmd, payload) as Promise<EngineResponse<T>>;
}


// ============================================================
// 开发期 mock —— 数学形状与引擎一致(§4.3 LFP 示例谱)
// ============================================================

function fakeLfpCurve(offset = 0, scale = 1): CurvePayload {
  const peaks: [number, number, number][] = [
    [17.15, 3154, 0.16], [20.8, 6939, 0.17], [25.58, 11040, 0.17],
    [29.72, 17350, 0.18], [32.21, 13248, 0.18], [34.39, 31542, 0.18],
    [35.62, 19241, 0.18], [36.85, 6308, 0.19], [37.9, 4731, 0.19],
    [39.22, 4100, 0.19], [42.05, 2839, 0.2], [45.6, 2208, 0.2],
    [47.8, 1577, 0.21], [52.55, 5047, 0.21], [55.9, 1892, 0.22],
    [58.2, 3785, 0.22], [61.4, 1577, 0.23], [63.9, 1262, 0.23],
    [66.3, 946, 0.24], [70.1, 1262, 0.24], [74.5, 946, 0.25],
  ];
  const x: number[] = [];
  const y: number[] = [];
  // 确定性伪随机,模拟计数噪声
  let seedState = offset + 1;
  const rand = () => {
    seedState = (seedState * 1103515245 + 12345) & 0x7fffffff;
    return seedState / 0x7fffffff - 0.5;
  };
  for (let i = 0; i < 3501; i++) {
    const xi = 10 + i * 0.02;
    x.push(xi);
    let v = 120 + 850 * Math.exp(-(xi - 10) / 12);
    for (const [c, a, w] of peaks) {
      v += a * scale * Math.exp(-((xi - c) ** 2) / (2 * (w / 2.355) ** 2));
    }
    y.push(Math.max(0, Math.round(v + rand() * 80)));
  }
  // mock 也必须返回 Float32Array —— 形状与真实引擎不一致的话,
  // 浏览器开发模式会验证到一个现实里不存在的行为。
  return {
    x: Float32Array.from(x),
    y: Float32Array.from(y),
    xAxisType: "two_theta",
    wavelength: 1.5418,
    pointCount: 3501,
    sourcePointCount: 3501,
    downsampled: false,
  };
}

/** 模拟 AsLS 背景:一条随角度缓慢衰减的基线。
 *
 * mock 必须在这里返回背景曲线 —— 真实引擎只在 background.enabled 时返回
 * 它,前端「显示背景」开关依赖这个数组是否存在。mock 不返回的话,这个开关
 * 在纯浏览器下永远无法验证(点了只会弹「请先启用背景扣除」)。 */
function fakeBackground(curve: CurvePayload): Float32Array {
  const { x, y } = curve;
  const minY = Math.min(...y);
  const out = new Float32Array(x.length);
  for (let i = 0; i < x.length; i++) {
    const decay = 900 * Math.exp(-(x[i] - 10) / 14);
    out[i] = Math.max(0, Math.min(y[i] - 1, minY + decay));
  }
  return out;
}

function fakePeaks(curve: CurvePayload, sensitivity: string): PeakResult[] {  const { x, y } = curve;
  const range = Math.max(...y) - Math.min(...y);
  const factor = sensitivity === "high" ? 0.015 : sensitivity === "low" ? 0.15 : 0.05;
  const threshold = range * factor;
  const minDist = 5; // 0.1° / 0.02 步长
  const peaks: PeakResult[] = [];
  let lastIdx = -minDist;
  for (let i = 1; i < x.length - 1; i++) {
    if (y[i] > y[i - 1] && y[i] >= y[i + 1] && y[i] - Math.min(y[0], 200) > threshold && i - lastIdx >= minDist) {
      const half = y[i] / 2;
      let li = i; while (li > 0 && y[li] > half) li--;
      let ri = i; while (ri < y.length - 1 && y[ri] > half) ri++;
      const fwhm = x[ri] - x[li];
      peaks.push({
        index: peaks.length,
        position: x[i],
        intensity: y[i],
        fwhm,
        area: (y[i] - 200) * fwhm * 1.06,
        left_bound: x[li],
        right_bound: x[ri],
        manual_override: false,
        prominence: y[i] - Math.min(y[0], 200),
      });
      lastIdx = i;
    }
  }
  return peaks;
}

const SAMPLES = ["LFP-500C", "LFP-450C", "LFP-400C", "NCM811-03"];
/** samples.create 的自增 id(模拟 DB 主键)。 */
let mockSampleSeq = 100;

/** mock 的 R-3m 允许反射表(消光 -h+k+l ≡ 0 mod 3)。
 *
 * 双峰第二个分量对外用**文献名 (102)/(108)** —— 与引擎
 * `indexing._LITERATURE_HKL` 一致(同一物理反射,d 相同)。位置按
 * a=2.878 / c=14.240 / Cu Kα1 反算,与引擎口径一致。 */
const MOCK_REFLECTIONS: { label: string; t2: number }[] = [
  { label: "(003)", t2: 18.703 }, { label: "(101)", t2: 36.639 },
  { label: "(006)", t2: 37.951 }, { label: "(102)", t2: 38.310 },
  { label: "(104)", t2: 44.371 }, { label: "(015)", t2: 48.560 },
  { label: "(107)", t2: 58.549 }, { label: "(108)", t2: 64.250 },
  { label: "(110)", t2: 64.831 }, { label: "(113)", t2: 68.079 },
  { label: "(116)", t2: 77.615 }, { label: "(202)", t2: 77.844 },
  { label: "(024)", t2: 81.750 },
];

function nearestAllowed(position: number): { label: string; t2: number } | null {
  let best: { label: string; t2: number } | null = null;
  let bestD = 0.15;
  for (const ref of MOCK_REFLECTIONS) {
    const d = Math.abs(position - ref.t2);
    if (d <= bestD) {
      bestD = d;
      best = ref;
    }
  }
  return best;
}

/** mock 晶面归属:与引擎同为三态 reliable/ambiguous/none。
 *
 * 双峰物理上未分开时必须报 ambiguous 并给候选 —— 只给 nearest 的两态
 * 会让浏览器开发模式验证不到「未分开」的斜体/候选列表 UI。
 * 判据:两个允许反射都在邻域内且间距 < 0.45°(如 (006)/(102) 间距 0.36°)。 */
function annotateMock(position: number): {
  hkl: string | null;
  hkl_confidence: "reliable" | "ambiguous" | "none";
  dominance: number | null;
  hkl_candidates: HklCandidate[];
} {
  const within = MOCK_REFLECTIONS.filter((r) => Math.abs(position - r.t2) <= 0.22).sort(
    (a, b) => Math.abs(position - a.t2) - Math.abs(position - b.t2),
  );
  const cand = (r: { label: string; t2: number }, dom: number | null): HklCandidate => ({
    hkl: null,
    label: r.label,
    position: r.t2,
    dominance: dom,
  });
  if (within.length >= 2 && within[1].t2 - within[0].t2 < 0.45) {
    const share = 0.5;
    return {
      hkl: null,
      hkl_confidence: "ambiguous",
      dominance: share,
      hkl_candidates: within.slice(0, 2).map((r) => cand(r, share)),
    };
  }
  const best = nearestAllowed(position);
  return {
    hkl: best?.label ?? null,
    hkl_confidence: best ? "reliable" : "none",
    dominance: best ? 1 : null,
    hkl_candidates: best ? [cand(best, 1)] : [],
  };
}

const MOCK_ANNOTATION = {
  phase: "R-3m 层状",
  a: 2.878,
  c: 14.24,
  zeroShift: 0,
  fwhm0: 0.12,
  fwhmSlope: 0.003,
  rwp: 0.09,
};

/** mock 的 pipeline 指纹(与引擎 sha1 不同值,但同一 mock 内自洽即可 ——
 *  前端只比较 annotation.pipelineHash 与 preview/state 回传的 hash 是否相等)。 */
function hashPipeline(p: unknown): string {
  const s = JSON.stringify(p ?? {});
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
  return (h >>> 0).toString(16).padStart(8, "0");
}

/** 模拟 analyses.annotation_json:按 dataset 存标注快照(context+labels+hash)。
 *  与引擎同语义:打开图读回、commit 不删、annotate 覆盖。 */
const mockAnnotations = new Map<number, AnnotationContext>();
/** 模拟 peaks 表的固化状态:detect 写入、pipeline 变化的 commit 删除。
 *  与引擎一致 —— 只改 mockPipeline 不清这个的话,浏览器模式下改参数→
 *  commit→重开仍报 peaksStored:true,验证到真机不存在的假行为。 */
const mockStoredPeaks = new Set<number>();
/** mock 当前分析的 pipeline(preview/commit 时更新,annotate 时取指纹)。 */
const mockPipelines = new Map<number, Record<string, unknown>>();

function saveMockPipeline(id: number, pipeline: Record<string, unknown>) {
  if (hashPipeline(pipeline) !== hashPipeline(mockPipelines.get(id) ?? {})) {
    mockStoredPeaks.delete(id);
    mockDomainCache.delete(id);
  }
  mockPipelines.set(id, pipeline);
}
/** 预设列表(按项目过滤),与 analysis_presets 表同构。 */
const mockPresets: {
  id: number;
  project_id: number;
  name: string;
  pipeline: Record<string, unknown>;
}[] = [];
let mockPresetSeq = 1;

/** 把 labels 快照按位置合回峰(引擎 _merge_annotation_labels 的同款逻辑)。 */
function mergeMockLabels(peaks: PeakResult[], ann: AnnotationContext | undefined): PeakResult[] {
  const labels = ann?.labels ?? [];
  if (!labels.length) return peaks;
  const step = peaks.length > 1
    ? Math.abs(peaks[1].position - peaks[0].position)
    : 0.02;
  const tol = Math.max(1.5 * step, 0.02);
  return peaks.map((p) => {
    let best: (typeof labels)[number] | null = null;
    let bestD = Infinity;
    for (const lb of labels) {
      const d = Math.abs(lb.position - p.position);
      if (d < bestD) { bestD = d; best = lb; }
    }
    if (!best || bestD > tol) return p;
    return {
      ...p,
      hkl: best.hkl ?? null,
      hkl_confidence: (best.hklConfidence as PeakResult["hkl_confidence"]) ?? null,
      dominance: best.dominance ?? null,
      hkl_candidates: best.candidates ?? null,
    };
  });
}

let mockCurveCache: CurvePayload | null = null;

function mockRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

/** 与真实引擎共用的语义是先在本谱工作网格上裁剪，再按剩余点数校验。 */
function mockProcessedCurve(id: number, raw: unknown): CurvePayload | string {
  if (!Number.isInteger(id) || id <= 0 || isTrashed("datasets", id) || isTrashed("samples", id)
      || isTrashed("projects", 1)) return "数据集不存在";
  if (!mockRecord(raw)) return "处理参数格式无效";
  for (const key of ["crop", "background", "smoothing", "peaks", "normalization"]) {
    const group = raw[key];
    if (group === undefined) continue;
    if (!mockRecord(group)) return "处理参数格式无效";
    for (const [field, value] of Object.entries(group)) {
      if (["mode", "sensitivity", "method"].includes(field)) continue;
      if (value === null && ["x_min", "x_max", "prominence", "width"].includes(field)) continue;
      if (field === "enabled" ? typeof value !== "boolean" : !Number.isFinite(value)) {
        return `处理参数 ${key}.${field} 的值无效`;
      }
    }
  }
  const { crop, smoothing: sm, background: bg, peaks, normalization } = raw as Partial<PipelineParams>;
  if (normalization?.mode !== undefined && !["raw", "max1", "max100"].includes(normalization.mode)) {
    return "未知的归一化模式";
  }
  const curve = fakeLfpCurve(id);
  if (crop?.enabled) {
    const lo = crop.x_min ?? curve.x[0];
    const hi = crop.x_max ?? curve.x[curve.x.length - 1];
    let first = 0, end = curve.x.length;
    // 使用生成网格的双精度坐标，避免显示用 Float32 舍入改变裁剪点数。
    while (first < end && 10 + first * 0.02 < lo) first++;
    while (end > first && 10 + (end - 1) * 0.02 > hi) end--;
    if (lo >= hi || end - first < 4) return "裁剪区间内数据点不足 4 个";
    curve.x = curve.x.slice(first, end);
    curve.y = curve.y.slice(first, end);
    curve.pointCount = curve.sourcePointCount = end - first;
  }
  if (sm?.method !== undefined && sm.method !== "savgol") return "未知的平滑方法";
  if (sm?.enabled) {
    const win = sm.window_length ?? 7, order = sm.polyorder ?? 2;
    const odd = win % 2 === 0 ? win + 1 : win;
    if (!Number.isInteger(win) || !Number.isInteger(order) || win < 3 || odd > 501
        || order < 1 || order >= odd || odd > Math.floor(curve.x.length * 0.1)) {
      return `平滑窗口或阶数无效，裁剪后共 ${curve.x.length} 点`;
    }
  }
  if (bg?.method !== undefined && !["polynomial", "asls"].includes(bg.method)) return "未知的背景估计方法";
  if (bg?.enabled) {
    const { order = 3, smoothness = 1e5, asymmetry = 0.01, iterations = 10 } = bg;
    if (bg.method === "polynomial") {
      if (!Number.isInteger(order) || order < 1 || order > 8 || curve.x.length <= order + 1) {
        return "多项式阶数无效或裁剪后数据点不足";
      }
    } else if (smoothness < 100 || smoothness > 1e10 || asymmetry < 0.0001 || asymmetry > 0.5
        || !Number.isInteger(iterations) || iterations < 1 || iterations > 50) return "背景参数无效";
    curve.background = fakeBackground(curve);
  }
  if (peaks && (peaks.min_distance_deg <= 0 || peaks.min_height_pct < 0 || peaks.min_height_pct > 100
      || (peaks.width ?? 0) < 0 || (peaks.prominence ?? 0) < 0 || peaks.rel_height < 0
      || !["low", "medium", "high"].includes(peaks.sensitivity ?? "medium"))) return "寻峰参数无效";
  return curve;
}

function mockCommitPreprocessing(items: unknown) {
  if (!Array.isArray(items) || !items.length) return fail("请选择要保存的谱图");
  const allowed = {
    background: { enabled: false, method: "asls", smoothness: 1e5, asymmetry: 0.01, order: 3 },
    smoothing: { enabled: false, window_length: 7, polyorder: 2 },
  };
  const prepared = new Map<number, Record<string, unknown>>();
  for (const item of items) {
    if (!mockRecord(item) || Object.keys(item).length !== 2 || typeof item.dataset_id !== "number"
        || !mockRecord(item.patch) || !Object.keys(item.patch).length || prepared.has(item.dataset_id)) {
      return fail("对比保存请求格式无效");
    }
    const id = item.dataset_id;
    const current = mockPipelines.get(id) ?? {};
    const next = { ...current };
    let changed = false;
    for (const [group, fields] of Object.entries(item.patch)) {
      if ((group !== "background" && group !== "smoothing") || !mockRecord(fields)
          || !Object.keys(fields).length || Object.keys(fields).some((k) => !Object.prototype.hasOwnProperty.call(allowed[group], k))) {
        return fail("对比保存仅支持背景扣除和平滑面板中的参数");
      }
      const previous = current[group] as Record<string, unknown> | undefined;
      const base = { ...allowed[group], ...previous };
      changed ||= Object.entries(fields).some(([k, v]) => Reflect.get(base, k) !== v);
      next[group] = { ...previous, ...fields };
    }
    const checked = mockProcessedCurve(id, next);
    if (typeof checked === "string") return fail(`数据集 ${id} 无法保存，${checked}`);
    prepared.set(id, changed ? next : current);
  }
  for (const [id, pipeline] of prepared) saveMockPipeline(id, pipeline);
  return ok({ items: Array.from(prepared, ([dataset_id, pipeline]) => ({ dataset_id, pipeline })) });
}

/** 开发期 mock 的回收站。让「删除 → 出现在回收站 → 恢复 → 消失」这条链
 * 在纯浏览器 `npm run dev` 下也能完整走通,否则回收站 UI 没法验证。 */
const mockTrash: TrashItem[] = [];
/** 上次 domain.high_ni.analyze 的结果,按 dataset_id 存 —— 供
 *  domain.high_ni.get 读回,行为与引擎的 domain_results 表一致。 */
const mockDomainCache = new Map<number, HighNiResult>();
const mockRenamed = new Map<string, string>();
// 同一份模拟逐圈数据供表格、经典图和对比图使用，效率已经是百分数。
function mockCycle(id: string, n: number, baseline = 4) {
  const doc = mockCexDocs.get(id);
  const mg = doc?.massMg;
  const nominal = 205 - 6 * (Number(doc?.channel.split("_").pop() ?? 1) - 1);
  const decay = (c: number) => 1 - (c - 1) * 0.0012;
  const efficiency = n === 1 ? 86.5 : 99.4;
  const discharge = nominal * decay(n) * (mg ?? 1.85) / 1000;
  const charge = discharge * 100 / efficiency;
  return {
    charge, discharge, efficiency,
    specificCharge: mg ? charge * 1000 / mg : null,
    specificDischarge: mg ? discharge * 1000 / mg : null,
    retention: n < baseline ? null : decay(n) / decay(baseline) * 100,
  };
}

function mockStep(id: string, number: number) {
  const cycle = Math.ceil(number / 4);
  const row = mockCycle(id, cycle);
  const charging = number % 4 === 1;
  const rest = number % 2 === 0;
  const capacity = rest ? 0 : charging ? row.charge : row.discharge;
  const current = rest ? 0 : charging ? capacity : -capacity;
  return { number, cycle, mode: rest ? "静置" : charging ? "恒流充电" : "恒流放电",
    firstRecord: (number - 1) * 50, recordCount: 50, seconds: rest ? 60 : 3600,
    capacity, specificCapacity: rest ? 0 : charging ? row.specificCharge : row.specificDischarge,
    energy: capacity * (charging ? 3.86 : 3.76), startV: charging || rest ? 2.8 : 4.3,
    endV: charging ? 4.3 : 2.8, startI: current, endI: current };
}

function mockRecordAt(id: string, number: number) {
  const step = mockStep(id, Math.ceil(number / 50));
  const fraction = ((number - 1) % 50) / 49;
  return { number, time: (number - 1) * 36, stepTime: step.seconds * fraction,
    current: step.startI, capacity: step.capacity * fraction, energy: step.energy * fraction,
    specificCapacity: step.specificCapacity == null ? null : step.specificCapacity * fraction,
    voltage: step.startV + (step.endV - step.startV) * fraction };
}

const mockCexDocs = new Map<string, CexDocument>();

const mockProfiles: MaterialProfile[] = [
  {
    id: 1,
    project_id: 1,
    name: "NCM811 / 高镍层状默认档案",
    family: "high_ni_layered",
    formula: "LiNi0.8Co0.1Mn0.1O2",
    ni_fraction: 0.8,
    li_tm_ratio: 1,
    dopants: {},
    wavelength: 1.5418,
    instrument_name: "",
    reference_dataset_id: null,
    thresholds: { i003_i104_area_low: 1.2, i003_i104_area_good: 1.3 },
  },
];

function mockKey(table: string, id: number): string {
  return `${table}:${id}`;
}

function isTrashed(table: string, id: number): boolean {
  return mockTrash.some((x) => x.kind === table && x.id === id);
}

async function mockCommand(
  cmd: string,
  payload: Record<string, unknown>,
): Promise<EngineResponse<unknown>> {
  await new Promise((r) => setTimeout(r, 15)); // 模拟引擎往返
  const folder = mockEcFolder(cmd, payload);
  if (folder) {
    // 文件夹 mock 优先处理打开和关闭。同步相同的文档身份与质量供 plot / compare 读取。
    if (cmd === "cex.open" && folder.ok) {
      const doc = folder.data as CexDocument;
      const existing = mockCexDocs.get(doc.id);
      if (existing) return ok(existing);
      mockCexDocs.set(doc.id, doc);
    }
    if (cmd === "cex.close") mockCexDocs.delete(String(payload.id));
    return folder;
  }
  const hub = mockHub(cmd, payload);
  if (hub) return hub;
  switch (cmd) {
    case "datasets.curve": {
      const dsId = Number(payload.id ?? 1);
      mockCurveCache = fakeLfpCurve(dsId);
      return ok(mockCurveCache);
    }
    case "analysis.preview": {
      const dsId = Number(payload.dataset_id ?? 1);
      const pipeline = (payload.pipeline === undefined ? {} : payload.pipeline) as Partial<PipelineParams>;
      const curve = mockProcessedCurve(dsId, pipeline);
      if (typeof curve === "string") return fail(curve);
      const doAnnotate = payload.annotate === true;
      const restore = payload.restoreAnnotation === true;
      let peaks = fakePeaks(curve, pipeline.peaks?.sensitivity ?? "medium");
      // 与引擎一致:compute_peak_metrics=false 时只给位置/强度,
      // FWHM/Area/边界为 null(拖动预览跳过度量)。
      if (payload.compute_peak_metrics === false) {
        peaks = peaks.map((p) => ({
          ...p,
          fwhm: null,
          area: null,
          left_bound: null,
          right_bound: null,
        }));
      }
      // 与引擎一致:annotate=false 时不带晶面;restoreAnnotation=true 时
      // 把 annotation_json 的 labels 快照按位置合回(不重算)。
      if (doAnnotate) {
        for (const p of peaks) {
          const a = annotateMock(p.position);
          p.hkl = a.hkl;
          p.hkl_confidence = a.hkl_confidence;
          p.dominance = a.dominance;
          p.hkl_candidates = a.hkl_candidates;
        }
      } else if (restore) {
        peaks = mergeMockLabels(peaks, mockAnnotations.get(dsId));
      }
      return ok({
        curve,
        peaks,
        smoothingAffectsMetrics: !!pipeline.smoothing?.enabled,
        warnings: [],
        annotation: doAnnotate ? MOCK_ANNOTATION : null,
        pipelineHash: hashPipeline(pipeline),
      } satisfies PreviewResult);
    }
    case "analysis.state": {
      const dsId = Number(payload.dataset_id ?? 1);
      const pipeline = (mockPipelines.get(dsId) ?? {}) as Partial<PipelineParams>;
      const curve = mockProcessedCurve(dsId, pipeline);
      if (typeof curve === "string") return fail(curve);
      const stored = mockAnnotations.get(dsId);
      let peaks = fakePeaks(curve, pipeline.peaks?.sensitivity ?? "medium");
      if (stored) peaks = mergeMockLabels(peaks, stored);
      return ok({
        analysisId: 1,
        pipeline,
        curve,
        peaks,
        peaksStored: mockStoredPeaks.has(dsId),
        smoothingAffectsMetrics: !!pipeline.smoothing?.enabled,
        warnings: [],
        annotation: stored ?? null,
        pipelineHash: hashPipeline(mockPipelines.get(dsId) ?? {}),
      });
    }
    case "peaks.detect": {
      if (!mockCurveCache) mockCurveCache = fakeLfpCurve();
      const dsId = Number(payload.dataset_id ?? 1);
      const peaks = fakePeaks(mockCurveCache, "medium");
      if (!mockAnnotations.has(dsId) && payload.annotate !== true) {
        mockStoredPeaks.add(dsId);
        return ok({ peaks, annotation: null });
      }
      for (const p of peaks) {
        const a = annotateMock(p.position);
        p.hkl = a.hkl;
        p.hkl_confidence = a.hkl_confidence;
        p.dominance = a.dominance;
        p.hkl_candidates = a.hkl_candidates;
      }
      const labels = peaks.map((p) => ({
        position: p.position,
        hkl: p.hkl ?? null,
        hklConfidence: p.hkl_confidence ?? null,
        dominance: p.dominance ?? null,
        candidates: (p.hkl_candidates ?? []) as HklCandidate[],
      }));
      mockAnnotations.set(dsId, {
        ...MOCK_ANNOTATION,
        pipelineHash: hashPipeline(mockPipelines.get(dsId) ?? {}),
        annotatedAt: new Date().toISOString(),
        labels,
      });
      mockStoredPeaks.add(dsId);
      return ok({
        peaks,
        annotation: mockAnnotations.get(dsId),
      });
    }
    case "peaks.annotate": {
      if (!mockCurveCache) mockCurveCache = fakeLfpCurve();
      const dsId = Number(payload.dataset_id ?? 1);
      const peaks = fakePeaks(mockCurveCache, "medium");
      // 与引擎的 annotate_high_ni 同口径:按 R-3m 允许反射表归属(三态)。
      // 归属依据也要给:引擎返回 dominance / candidates,前端峰表 tooltip
      // 靠它显示"该反射贡献 X%"。mock 缺这两个字段会让浏览器开发模式
      // 下 tooltip 恒显示 0%,与真实引擎行为不符。
      const annotated = peaks.map((p) => {
        const a = annotateMock(p.position);
        return {
          index: p.index,
          position: p.position,
          hkl_label: a.hkl,
          hkl_confidence: a.hkl_confidence,
          dominance: a.dominance,
          candidates: a.hkl_candidates,
        };
      });
      // 与引擎一致:annotate = 权威刷新,覆盖 annotation_json 快照。
      const saved: AnnotationContext = {
        ...MOCK_ANNOTATION,
        pipelineHash: hashPipeline(mockPipelines.get(dsId) ?? {}),
        annotatedAt: new Date().toISOString(),
        labels: annotated.map((a) => ({
          position: a.position,
          hkl: a.hkl_label ?? null,
          hklConfidence: a.hkl_confidence ?? null,
          dominance: a.dominance ?? null,
          candidates: a.candidates ?? [],
        })),
      };
      mockAnnotations.set(dsId, saved);
      mockStoredPeaks.add(dsId);
      return ok({
        peaks: mergeMockLabels(peaks, saved),
        annotated,
        count: annotated.filter((a) => a.hkl_label).length,
        updated: annotated.length,
        annotation: saved,
      });
    }
    case "analysis.commit_preprocessing":
      return mockCommitPreprocessing(payload.items);
    case "processing.commit":
    case "analysis.commit": {
      const next = payload.pipeline as Record<string, unknown>;
      const id = Number(payload.dataset_id);
      const checked = mockProcessedCurve(id, next);
      if (typeof checked === "string") return fail(checked);
      saveMockPipeline(id, next);
      return ok({ analysisId: 1 });
    }
    case "profiles.list":
      return ok({
        profiles: mockProfiles.filter(
          (profile) => profile.project_id === Number(payload.project_id ?? 1),
        ),
      });
    case "profiles.create": {
      const profile: MaterialProfile = {
        id: mockProfiles.length + 1,
        project_id: Number(payload.project_id ?? 1),
        name: String(payload.name ?? "高镍层状默认档案"),
        family: "high_ni_layered",
        formula: String(payload.formula ?? "LiNi0.90Mn0.05Al0.05O2"),
        ni_fraction: Number(payload.ni_fraction ?? 0.9),
        li_tm_ratio: Number(payload.li_tm_ratio ?? 1),
        dopants: {},
        wavelength: Number(payload.wavelength ?? 1.5418),
        instrument_name: "",
        reference_dataset_id: null,
        thresholds: { i003_i104_area_low: 1.2, i003_i104_area_good: 1.3 },
      };
      mockProfiles.push(profile);
      return ok({ profileId: profile.id });
    }
    case "domain.high_ni.get": {
      // 与引擎同语义:没算过返回 found:false,算过就原样读回。
      const key = Number(payload.dataset_id ?? 1);
      const cached = mockDomainCache.get(key);
      return ok({
        found: cached != null,
        result: cached ?? null,
        stale: false,
      });
    }

    case "domain.high_ni.analyze": {
      const profileId = Number(payload.profile_id ?? 1);
      const result: HighNiResult = {
        domain: "high_ni_layered",
        analysisVersion: "high-ni-0.1",
        analysisId: 1,
        datasetId: Number(payload.dataset_id ?? 1),
        profileId,
        sourceHash: "mock-source-hash",
        confidence: "low",
        warnings: ["浏览器开发模式使用模拟结果,正式结果由 Python 引擎计算"],
        mixing: {
          i003_i104_area_ratio: 1.28,
          i003_i104_height_ratio: 1.19,
          r_order: 0.44,
          risk: "medium",
          referenceMode: "literature_hint",
          confidence: "low",
          evidence: ["003/104 面积比", "006/102 双峰结果"],
          warnings: ["经验阈值仅用于筛查,不是 Li/Ni 占位率标定"],
          peaks_area_bounds: {
            "003": [18.4, 19.0],
            "104": [44.1, 44.8],
            "101": [36.4, 37.0],
          },
        },
        layered: {
          layeredOrder: "acceptable",
          split006_102: {
            peaks: {}, peakSeparation: 0.62, valleyRatio: 0.71,
            singleFitError: 10, doubleFitError: 5, fitImprovement: 0.5,
            splitStatus: "clear", fit: true,
          },
          split018_110: {
            peaks: {}, peakSeparation: 0.44, valleyRatio: 0.89,
            singleFitError: 10, doubleFitError: 8, fitImprovement: 0.2,
            splitStatus: "weak", fit: true,
          },
          evidence: ["003/101/104 主峰顺序可识别", "006/102 clear", "108/110 weak"],
          confidence: "medium",
          warnings: ["R-3m 结论是粉末 XRD 层状特征筛查"],
        },
        lattice: {
          a: 2.86, c: 14.25, c_over_a: 4.98, cell_volume: 100.8,
          fit_rms: 0.0004, zero_shift: 0, uncertainty_a: 0.01,
          uncertainty_c: 0.03, used_peaks: ["003", "101", "104"],
          confidence: "low",
          warnings: ["零点校正尚未拟合"],
        },
      };
      mockDomainCache.set(Number(payload.dataset_id ?? 1), result);
      return ok(result);
    }
    case "projects.list": {
      const projects: ProjectNode[] = [
        { id: 1, uuid: "mock-proj-1", name: mockRenamed.get("projects:1") ?? "LFP Study", description: "" },
        { id: 2, uuid: "mock-proj-2", name: mockRenamed.get("projects:2") ?? "NCM Study", description: "" },
      ];
      return ok({
        projects: projects.filter((p) => !isTrashed("projects", p.id)),
      });
    }
    case "projects.create":
      return ok({ projectId: 2 });
    case "library.tree": {
      const samples: SampleNode[] = SAMPLES.map((name, i) => ({
        id: i + 1,
        project_id: 1,
        name: mockRenamed.get(`samples:${i + 1}`) ?? name,
        temperature: name.startsWith("LFP") ? name.slice(4, 7) : "",
        duration: "2 h",
        material: name.startsWith("LFP") ? "LiFePO4" : "NCM811",
        batch: "",
        wavelength: 1.5418,
        notes: "",
        dataset_count: 1,
        datasets: [
          {
            id: i + 1,
            name: mockRenamed.get(`datasets:${i + 1}`) ?? "scan-01.xy",
            batch_id: null,
            point_count: 3501,
          },
        ],
        batches: [],
      }));
      // 删项目 → 里面样品一并不可见(隐式级联);删样品同理
      const visible = isTrashed("projects", 1)
        ? []
        : samples
            .filter((s) => !isTrashed("samples", s.id))
            .map((s) => ({
              ...s,
              datasets: s.datasets.filter((d) => !isTrashed("datasets", d.id)),
            }));
      return ok({ samples: visible } satisfies { samples: SampleNode[] });
    }
    case "trend.series": {
      // mock:两个点,其中一个"尚未分析" —— 浏览器开发模式下也要能看到
      // 空心点的画法,否则这条分支的真实行为无从验证。
      const points = [
        { datasetId: 1, datasetName: "scan-01.xy", sampleName: "LFP-500C",
          xValue: 500, xLabel: "500", value: 2.8781, source: "refine_cell" },
        { datasetId: 2, datasetName: "scan-02.xy", sampleName: "LFP-550C",
          xValue: 550, xLabel: "550", value: 2.8794, source: "refine_cell" },
        { datasetId: 3, datasetName: "scan-03.xy", sampleName: "LFP-600C",
          xValue: 600, xLabel: "600", value: null, source: null },
      ];
      return ok({
        xAxis: String(payload.x_axis ?? "temperature"),
        metric: String(payload.metric ?? "a"),
        points,
        availableMetrics: ["a", "c", "c_over_a", "cell_volume", "i003_i104", "fwhm_003", "rwp"],
        availableAxes: ["temperature", "batch", "index"],
      } satisfies TrendResult);
    }
    case "datasets.scan_folder": {
      // mock 里没有真实文件系统,给一组固定的示例分组。
      const folder = String(payload.folder ?? "C:/data");
      return ok({
        folder,
        files: ["GENBB-1-14.txt", "GENBB-1-15.txt", "GENBB-2-06.txt"],
        groups: [
          { name: "GENBB-1", paths: [`${folder}/GENBB-1-14.txt`, `${folder}/GENBB-1-15.txt`] },
          { name: "GENBB-2", paths: [`${folder}/GENBB-2-06.txt`] },
        ],
      } satisfies ScanResult);
    }
    case "datasets.import": {
      const first = Array.isArray(payload.paths) ? String(payload.paths[0]) : "file.xy";
      return ok({
        imported: [{ id: 99, name: first.split(/[\\/]/).pop() ?? first }],
        duplicates: [],
        needColumns: [],
        failures: [],
        sampleId: Number(payload.sample_id ?? 1),
      } satisfies ImportResult);
    }
    // 预设按项目存内存,浏览器开发模式下保存/列出/应用可完整走通。
    // apply 把 mockPipeline 换成预设内容 —— 与真引擎"更新 analyses 后
    // loadDataset 读回"的可见效果一致。
    case "presets.save": {
      const name = String(payload.name ?? "").trim();
      if (!name) return fail("预设名称不能为空");
      const preset: (typeof mockPresets)[number] = {
        id: mockPresetSeq++,
        project_id: Number(payload.project_id ?? 1),
        name,
        pipeline: (payload.pipeline ?? {}) as Record<string, unknown>,
      };
      mockPresets.push(preset);
      return ok({ presetId: preset.id });
    }
    case "presets.list": {
      const pid = Number(payload.project_id ?? 1);
      return ok({
        presets: mockPresets
          .filter((x) => x.project_id === pid)
          .map(({ id, name, pipeline }) => ({ id, name, pipeline })),
      });
    }
    case "presets.apply": {
      const preset = mockPresets.find(
        (x) => x.id === Number(payload.preset_id),
      );
      if (!preset) return fail("Preset 不存在");
      const ids = [...new Set((payload.dataset_ids as number[]) ?? [])];
      for (const id of ids) {
        const checked = mockProcessedCurve(id, preset.pipeline);
        if (typeof checked === "string") return fail(`数据集 ${id} 无法应用预设，${checked}`);
      }
      for (const id of ids) saveMockPipeline(id, preset.pipeline);
      return ok({ applied: ids.length });
    }
    case "meta.rename": {
      const name = String(payload.name ?? "").trim();
      if (!name) return fail("名称不能为空");
      mockRenamed.set(mockKey(String(payload.table), Number(payload.id)), name);
      return ok({ id: payload.id, name });
    }
    case "meta.file_path": {
      const table = String(payload.table);
      if (table !== "datasets" && table !== "ec_cells") {
        return fail("只有数据集和电池有文件位置");
      }
      // 浏览器 dev 没有真实库,给个可复制的演示路径,走通 UI 流程即可
      const kind = payload.kind === "stored" ? "stored" : "source";
      const name = table === "datasets" ? "scan-01.xy" : "cell.xlsx";
      return ok({
        path: kind === "stored" ? `D:\\XRD Studio\\XRDStudio\\library\\${table === "datasets" ? "projects\\1-示例项目" : "data"}\\demo\\${name}` : `D:\\demo\\${name}`,
        kind,
      } satisfies MetaFilePathResult);
    }
    case "meta.paths":
      // 浏览器 dev 没有真实数据目录,给演示路径走通 UI 流程
      return ok({
        dataRoot: "D:\\XRD Studio\\XRDStudio\\library",
        logFile: "D:\\XRD Studio\\XRDStudio\\logs\\engine.log",
        logExists: true,
      });
    case "cex.open": {
      const filePath = String(payload.path ?? "D:\\demo\\NCM811-Bare_001_1.cex");
      const filename = filePath.split(/[\\/]/).pop() || "NCM811-Bare_001_1.cex";
      const stem = filename.replace(/\.cex$/i, "");
      const id = `mock-cex:${stem}`;
      const existing = mockCexDocs.get(id);
      if (existing) return ok(existing);
      const idx = mockCexDocs.size;
      const doc = {
        id,
        sha256: `mock-sha-${idx + 1}`,
        filename,
        path: filePath,
        name: stem,
        cellId: null,
        sampleId: null,
        counts: { cycles: 100, steps: 300, records: 12000 },
        channel: `001_${idx + 1}`,
        barcode: `CELL-${idx + 1}`,
        batch: "2026-04",
        note: "",
        massMg: idx === 2 ? null : Number((1.85 + idx * 0.15).toFixed(2)),
        startTime: "2026-04-01 10:00:00",
        endTime: "2026-04-12 18:30:00",
        programs: [{ name: "0.1C活化3圈 + 1C长循环", startTime: "2026-04-01 10:00:00" }],
      };
      mockCexDocs.set(id, doc);
      return ok(doc);
    }
    case "cex.close": {
      mockCexDocs.delete(String(payload.id ?? ""));
      return ok({});
    }
    case "cex.set_mass": {
      const id = String(payload.id ?? "");
      const doc = mockCexDocs.get(id);
      if (!doc) return fail("文件未打开");
      const next = { ...doc, massMg: payload.massMg == null ? null : Number(payload.massMg) };
      mockCexDocs.set(id, next);
      return ok(next);
    }
    case "cex.locate": {
      const id = String(payload.id);
      const number = Number(payload.number);
      const step = mockStep(id, Math.ceil(number / 50));
      return ok({ cycle: step.cycle, step, record: mockRecordAt(id, number) });
    }
    case "cex.page": {
      const level = String(payload.level ?? "cycles");
      const start = Number(payload.start ?? 0);
      const count = Number(payload.count ?? 50);
      const id = String(payload.id ?? "");
      const doc = mockCexDocs.get(id);
      const total = level === "cycles" ? (doc?.counts.cycles ?? 100) : level === "steps" ? (doc?.counts.steps ?? 400) : (doc?.counts.records ?? 20000);
      const end = Math.min(total, start + count);
      const rows = Array.from({ length: Math.max(0, end - start) }, (_, offset) => {
        const num = start + offset + 1;
        if (level === "steps") return mockStep(id, num);
        if (level === "records") return mockRecordAt(id, num);
        const row = mockCycle(id, num);
        const { charge: qChg, discharge: qDis } = row;
        return {
          number: num,
          firstStep: (num - 1) * 4,
          stepCount: 4,
          firstRecord: (num - 1) * 200,
          recordCount: 200,
          qCharge: qChg,
          qDischarge: qDis,
          sqCharge: row.specificCharge,
          sqDischarge: row.specificDischarge,
          efficiency: row.efficiency,
          retention: row.retention,
          eCharge: Number((qChg * (3.86 + (num - 1) * 0.0005)).toFixed(4)),
          eDischarge: Number((qDis * (3.76 - (num - 1) * 0.0006)).toFixed(4)),
          chargeTime: 3600,
          dischargeTime: 3550,
          chargeEndV: 4.3,
          dischargeEndV: 2.8,
        };
      });
      return ok({ start, total, rows });
    }
    case "cex.plot": {
      const id = String(payload.id ?? "");
      const kind = String(payload.kind ?? "time");
      const doc = mockCexDocs.get(id);
      const total = doc?.counts.cycles ?? 100;
      const mass = doc?.massMg ?? 1.85;
      if (kind === "voltageCapacity") {
        const expr = String(payload.cycles ?? "1").trim() || "1";
        const parsed = expr
          .replace(/，/g, ",")
          .split(",")
          .map((tok) => tok.trim())
          .flatMap((tok) => {
            const m = /^(r?\d+)(?:-(\d+))?(?:s(\d+))?$/i.exec(tok);
            if (!m) return [1];
            const toNum = (s: string) => (s.toLowerCase().startsWith("r") ? Math.max(1, total - Number(s.slice(1)) + 1) : Number(s));
            const a = toNum(m[1]);
            const b = m[2] ? toNum(m[2]) : a;
            const st = m[3] ? Math.max(1, Number(m[3])) : 1;
            const arr: number[] = [];
            for (let c = a; c <= b && arr.length < 30; c += st) arr.push(Math.max(1, Math.min(total, c)));
            return arr;
          });
        const cycles = [...new Set(parsed.length ? parsed : [1])];
        const dir = String(payload.direction ?? "both");
        const series: unknown[] = [];
        const cycleRows: unknown[] = [];
        for (const cyc of cycles) {
          const decay = 1 - (cyc - 1) * 0.0014;
          const cap = 206 * decay;
          const polShift = (cyc - 1) * 0.0008;
          const chgPts = Array.from({ length: 61 }, (_, i) => {
            const f = i / 60;
            const q = Number((cap * f).toFixed(3));
            const v = Number((3.45 + 0.72 * f + 0.09 * Math.tanh((f - 0.18) * 6) + 0.05 * Math.tanh((f - 0.78) * 8) + polShift).toFixed(4));
            return [q, v, cyc * 1000 + i];
          });
          const disPts = Array.from({ length: 61 }, (_, i) => {
            const f = i / 60;
            const q = Number((cap * 0.992 * f).toFixed(3));
            const v = Number((4.25 - 0.85 * f - 0.08 * Math.tanh((f - 0.22) * 7) - polShift).toFixed(4));
            return [q, v, cyc * 1000 + 200 + i];
          });
          const title = `第 ${cyc} 圈`;
          if (dir === "both" || dir === "charge") {
            series.push({ id: `${cyc - 1}:${title} · 充电`, name: `${title} · 充电`, points: chgPts, axis: 0, dashed: false, group: title, direction: "charge", cycle: cyc });
          }
          if (dir === "both" || dir === "discharge") {
            series.push({ id: `${cyc - 1}:${title} · 放电`, name: `${title} · 放电`, points: disPts, axis: 0, dashed: false, group: title, direction: "discharge", cycle: cyc });
          }
          const qChg = cap * mass / 1000;
          const qDis = cap * 0.992 * mass / 1000;
          cycleRows.push({
            number: cyc,
            firstStep: (cyc - 1) * 3 + 1,
            stepCount: 3,
            firstRecord: (cyc - 1) * 120 + 1,
            recordCount: 120,
            qCharge: qChg,
            qDischarge: qDis,
            sqCharge: Number(cap.toFixed(2)),
            sqDischarge: Number((cap * 0.992).toFixed(2)),
            efficiency: 99.2,
            retention: Number((decay * 100).toFixed(2)),
            eCharge: qChg * (3.86 + polShift),
            eDischarge: qDis * (3.76 - polShift),
            chargeTime: 3600,
            dischargeTime: 3560,
            chargeEndV: 4.3,
            dischargeEndV: 2.8,
          });
        }
        return ok({
          series,
          cycleRows,
          overlay: { cycles, totalInRange: cycles.length, sampled: false, custom: true },
        });
      }
      const first = Number(payload.first ?? 1);
      const last = Number(payload.last ?? total);
      if (kind === "cycles" || kind === "specificCycles") {
        const baseCycle = Number(payload.baseCycle ?? 4);
        if (!Number.isInteger(baseCycle) || baseCycle < 1 || baseCycle > total) return fail("基准圈超出范围");
        const specific = kind === "specificCycles";
        const rows = Array.from({ length: last - first + 1 }, (_, i) => mockCycle(id, first + i, baseCycle));
        const keys = [specific ? "specificCharge" : "charge", specific ? "specificDischarge" : "discharge", "efficiency", "retention"] as const;
        const names = ["充电", "放电", "库仑效率", "容量保持率"];
        return ok({ series: keys.map((key, i) => ({ id: key, name: names[i], axis: i < 2 ? 0 : 1, dashed: false,
          points: rows.map((row, j) => [first + j, row[key], null]) })),
          retention: { baseCycle, autoBaseCycle: 4, reason: `基准第 ${baseCycle} 圈`, value: rows[rows.length - 1]?.retention } });
      }
      if (kind === "steps") {
        const rows = Array.from({ length: (last - first + 1) * 4 }, (_, i) => mockStep(id, (first - 1) * 4 + i + 1));
        return ok({ series: (["capacity", "energy"] as const).map((key, axis) => ({
          id: key, name: axis ? "工步能量" : "工步容量", axis, dashed: false,
          points: rows.map((row) => [row.number, row[key], null]),
        })) });
      }
      const start = Number(payload.recordStart ?? (first - 1) * 200);
      const end = Number(payload.recordEnd ?? last * 200);
      const stride = Math.max(1, Math.ceil((end - start) / 4000));
      const rows = Array.from({ length: Math.ceil((end - start) / stride) }, (_, i) => mockRecordAt(id, start + i * stride + 1));
      return ok({ series: (["voltage", "current"] as const).map((key, axis) => ({
        id: key, name: axis ? "电流" : "电压", axis, dashed: false,
        points: rows.map((row) => [row.time, row[key], row.number]),
      })) });
    }
    case "cex.dqdv": {
      const id = String(payload.id ?? "");
      const doc = mockCexDocs.get(id);
      const settings = (payload.settings as { gridMv?: number; smoothingMv?: number } | undefined) ?? { gridMv: 2, smoothingMv: 10 };
      const gridMv = Number(settings.gridMv ?? 2);
      const smoothingMv = Number(settings.smoothingMv ?? 10);
      const rawExpr = String(payload.cycles ?? "").trim();
      const cycles = rawExpr
        ? rawExpr.split(",").map((s) => Math.max(1, Number(s.trim()) || 1)).slice(0, 6)
        : [1];
      const startBin = Math.round(3200 / gridMv);
      const count = Math.round(1150 / gridMv);
      const smoothFactor = 1 / (1 + smoothingMv * 0.015);
      const results = cycles.map((cyc) => {
        const shift = (cyc - 1) * 0.0007;
        const chgVals: number[] = [];
        const chgRaw: number[] = [];
        const disVals: number[] = [];
        const disRaw: number[] = [];
        const recs: number[] = [];
        for (let i = 0; i < count; i++) {
          const v = ((startBin + i + 0.5) * gridMv) / 1000;
          const p1 = 0.65 * Math.exp(-0.5 * ((v - (3.71 + shift)) / 0.032) ** 2);
          const p2 = 0.42 * Math.exp(-0.5 * ((v - (4.01 + shift)) / 0.028) ** 2);
          const p3 = 0.85 * Math.exp(-0.5 * ((v - (4.19 + shift)) / 0.024) ** 2);
          const d1 = 0.58 * Math.exp(-0.5 * ((v - (3.64 - shift)) / 0.035) ** 2);
          const d2 = 0.36 * Math.exp(-0.5 * ((v - (3.95 - shift)) / 0.030) ** 2);
          const d3 = 0.72 * Math.exp(-0.5 * ((v - (4.13 - shift)) / 0.026) ** 2);
          const jitter = Math.sin(i * 1.9) * 0.02;
          const cRaw = 0.08 + p1 + p2 + p3 + jitter;
          const dRaw = -(0.08 + d1 + d2 + d3 + jitter);
          chgRaw.push(Number(cRaw.toFixed(5)));
          chgVals.push(Number((0.08 + (p1 + p2 + p3) * smoothFactor).toFixed(5)));
          disRaw.push(Number(dRaw.toFixed(5)));
          disVals.push(Number(-(0.08 + (d1 + d2 + d3) * smoothFactor).toFixed(5)));
          recs.push(cyc * 1000 + i + 1);
        }
        return {
          cycle: cyc,
          paired: true,
          cvCapacityMah: 0.032,
          issues: [],
          curves: [
            {
              direction: "charge",
              step: cyc * 3 - 2,
              part: 1,
              startBin,
              values: chgVals,
              rawValues: smoothingMv > 0 ? chgRaw : null,
              records: recs,
              firstRecord: recs[0],
              lastRecord: recs[recs.length - 1],
              count,
              currentMa: 0.35,
              capacityMah: 0.38,
              capacitySource: "cex",
              sampleMv: 1.8,
              warnings: [],
            },
            {
              direction: "discharge",
              step: cyc * 3,
              part: 1,
              startBin,
              values: disVals,
              rawValues: smoothingMv > 0 ? disRaw : null,
              records: recs,
              firstRecord: recs[0],
              lastRecord: recs[recs.length - 1],
              count,
              currentMa: -0.35,
              capacityMah: 0.376,
              capacitySource: "cex",
              sampleMv: 1.8,
              warnings: [],
            },
          ],
        };
      });
      return ok({
        algorithm: "cex-ica-1",
        sha256: doc?.sha256 ?? "mock-sha",
        total: cycles.length,
        results,
      });
    }
    case "cex.dqdv_peaks":
      return ok({ peaks: [] });
    case "cex.dqdv_export_origin":
    case "cex.export_vq_origin":
    case "cex.compare_export_origin":
    case "cex.export_rate_origin":
      return ok({ path: String(payload.path || "origin.csv"), rows: 100 });
    case "cex.rate_profile": {
      const rawSources = (payload.sources as { id: string; label?: string }[] | undefined) ?? [];
      const metric = String(payload.metric ?? "specificDischarge");
      const disconnect = payload.disconnect !== false;
      const stagesTemplate = [
        { label: "0.2C", rateC: 0.2, start: 1, end: 5, factor: 1.0, visit: 1 },
        { label: "0.5C", rateC: 0.5, start: 6, end: 10, factor: 0.94, visit: 1 },
        { label: "1C", rateC: 1, start: 11, end: 15, factor: 0.88, visit: 1 },
        { label: "2C", rateC: 2, start: 16, end: 20, factor: 0.81, visit: 1 },
        { label: "5C", rateC: 5, start: 21, end: 25, factor: 0.71, visit: 1 },
        { label: "0.2C", rateC: 0.2, start: 26, end: 30, factor: 0.97, visit: 2 },
      ];
      const stageBands = stagesTemplate.map((st, idx) => ({
        stageIndex: idx,
        stageKey: `${st.label}#${st.visit}`,
        label: st.label,
        rateC: st.rateC,
        cycleStart: st.start,
        cycleEnd: st.end,
        midCycle: (st.start + st.end) / 2,
      }));
      const sources: unknown[] = [];
      const series: unknown[] = [];
      rawSources.forEach((src, sIdx) => {
        const doc = mockCexDocs.get(src.id);
        const label = src.label || doc?.name || `Cell ${sIdx + 1}`;
        const hasMass = doc ? doc.massMg != null : true;
        const mass = doc?.massMg ?? 1.95;
        const baseQ = 208 + sIdx * 5.5;
        const stages = stagesTemplate.map((st, idx) => {
          const cycles = Array.from({ length: st.end - st.start + 1 }, (_, k) => {
            const c = st.start + k;
            const sq = Number((baseQ * (st.factor + sIdx * 0.015) * (1 - k * 0.003)).toFixed(2));
            const q = Number(((sq * mass) / 1000).toFixed(4));
            return {
              cycle: c,
              rateC: st.rateC,
              qDischarge: q,
              sqDischarge: hasMass ? sq : null,
              efficiency: 99.4,
            };
          });
          const sqVals = cycles.map((c) => c.sqDischarge).filter((v): v is number => v != null);
          const qVals = cycles.map((c) => c.qDischarge);
          return {
            stageIndex: idx,
            stageKey: `${st.label}#${st.visit}`,
            rateC: st.rateC,
            label: st.label,
            visit: st.visit,
            cycleStart: st.start,
            cycleEnd: st.end,
            cycleCount: cycles.length,
            midCycle: (st.start + st.end) / 2,
            cycles,
            meanSqDischarge: sqVals.length ? sqVals.reduce((a, b) => a + b, 0) / sqVals.length : null,
            meanQDischarge: qVals.reduce((a, b) => a + b, 0) / qVals.length,
            lastSqDischarge: sqVals.length ? sqVals[sqVals.length - 1] : null,
            lastQDischarge: qVals[qVals.length - 1],
          };
        });
        sources.push({
          id: src.id,
          name: label,
          filename: doc?.filename ?? `${label}.cex`,
          channel: doc?.channel ?? `CH0${sIdx + 1}`,
          massMg: doc?.massMg ?? mass,
          hasMass,
          hasRateProfile: true,
          reason: "识别到 6 段连续原生倍率阶梯（5 个倍率档）",
          stages,
        });
        const baseVal = stages[0].meanSqDischarge ?? stages[0].meanQDischarge ?? 200;
        const pts: [number, number | null, number | null][] = [];
        stages.forEach((st, idx) => {
          if (disconnect && idx > 0 && pts.length) {
            pts.push([(pts[pts.length - 1][0] + st.cycles[0].cycle) / 2, null, null]);
          }
          for (const cyc of st.cycles) {
            const v = metric === "specificDischarge"
              ? cyc.sqDischarge
              : metric === "discharge"
                ? cyc.qDischarge
                : cyc.sqDischarge != null
                  ? Number(((cyc.sqDischarge / baseVal) * 100).toFixed(2))
                  : null;
            pts.push([cyc.cycle, v, null]);
          }
        });
        if (pts.some((p) => p[1] != null)) {
          series.push({
            id: `${src.id}:rate`,
            group: src.id,
            name: label,
            axis: 0,
            dashed: false,
            points: pts,
          });
        }
      });
      return ok({
        metric,
        metricLabel: metric === "specificDischarge" ? "放电比容量" : metric === "discharge" ? "放电容量" : "相对首档保持率",
        metricUnit: metric === "specificDischarge" ? "mAh/g" : metric === "discharge" ? "mAh" : "%",
        disconnect,
        hasAnyRate: sources.length > 0,
        stageBands,
        sources,
        series,
      });
    }
    case "cex.dll_info":
      return ok({
        configuredPath: "",
        resolvedPath: "D:\\LAND\\LANDCex_x64.dll",
        source: "auto",
        available: true,
        verified: true,
      });
    case "cex.dll_set":
      return ok({
        configuredPath: String(payload.path ?? ""),
        resolvedPath: String(payload.path || "D:\\LAND\\LANDCex_x64.dll"),
        source: payload.path ? "config" : "auto",
        available: true,
        verified: true,
      });
    case "cex.gitt_detect": {
      const defaults = {
        geometryMode: "area",
        materialPreset: "ncm90",
        molarMass: 97.6,
        molarVolume: 20.5,
        diameterMm: 13,
        areaCm2: Math.PI * 0.65 * 0.65,
        particleRadiusUm: 5,
        diffusionLengthUm: 10,
        method: "sqrt_fit",
        fitSkipSec: 10,
        fitEndPct: 100,
        twoPointSkipFirst: false,
        minR2: 0.9,
        minPulseRatio: 0.8,
        minRestRatio: 0.5,
        minPulseSec: 5,
        maxPulseSec: 3600,
        minPulsesPerSegment: 3,
      };
      return ok({
        algorithm: "cex-gitt-1",
        sha256: "mock-gitt-sha256",
        massMg: 1.2,
        canSave: false,
        saved: null,
        presets: {
          ncm90: { label: "高镍 NCM90+ / N91", molarMass: 97.6, molarVolume: 20.5, density: 4.76 },
          ncm811: { label: "NCM811", molarMass: 97.28, molarVolume: 20.4, density: 4.77 },
          ncm622: { label: "NCM622", molarMass: 96.93, molarVolume: 20.4, density: 4.75 },
          lco: { label: "LiCoO2 (LCO)", molarMass: 97.87, molarVolume: 19.38, density: 5.05 },
          lfp: { label: "LiFePO4 (LFP)", molarMass: 157.76, molarVolume: 43.82, density: 3.6 },
        },
        defaults,
        detected: true,
        protocolStyle: "rest_first",
        protocolLabel: "先静置后脉冲（边界完整静置）",
        preConditioningCycles: 3,
        preConditioningCycleNumbers: [1, 2, 3],
        preConditioningCcSteps: 6,
        firstPulseStep: 14,
        firstPulseCycle: 4,
        pulseQuality: "normal",
        pulseWarnings: [],
        segmentCount: 2,
        chargeSegments: 1,
        dischargeSegments: 1,
        segments: [
          {
            id: "seg-1",
            index: 1,
            direction: "charge",
            label: "GITT 充电 #1",
            cycleSpan: [4, 4],
            stepSpan: [13, 62],
            pulseSteps: Array.from({ length: 24 }, (_, i) => 14 + i * 2),
            pulseCount: 24,
            pairedCount: 24,
            nominalPulseSec: 600,
            nominalRestSec: 3600,
            meanCurrentMa: 0.024,
            totalCapacityMah: 0.21,
            totalSpecificCapacity: 175,
            voltageRange: [3.55, 4.3],
            complete: true,
            warnings: [],
          },
          {
            id: "seg-2",
            index: 2,
            direction: "discharge",
            label: "GITT 放电 #2",
            cycleSpan: [4, 4],
            stepSpan: [63, 112],
            pulseSteps: Array.from({ length: 24 }, (_, i) => 64 + i * 2),
            pulseCount: 24,
            pairedCount: 24,
            nominalPulseSec: 600,
            nominalRestSec: 3600,
            meanCurrentMa: 0.024,
            totalCapacityMah: 0.2,
            totalSpecificCapacity: 168,
            voltageRange: [2.8, 4.22],
            complete: true,
            warnings: [],
          },
        ],
      });
    }
    case "cex.gitt_fit": {
      const settings = (payload.settings as Record<string, unknown> | undefined) ?? {};
      const selected = (payload.segments as string[] | undefined) ?? ["seg-1", "seg-2"];
      const makePulses = (direction: "charge" | "discharge", baseStep: number) =>
        Array.from({ length: 24 }, (_, i) => {
          const frac = (i + 1) / 24;
          const v = direction === "charge" ? 3.55 + 0.68 * frac : 4.2 - 0.68 * frac;
          const dip = Math.exp(-(((v - 3.74) / 0.08) ** 2)) * 0.8 + Math.exp(-(((v - 4.16) / 0.06) ** 2)) * 0.6;
          const logD = (direction === "charge" ? -10.8 : -11.0) - dip;
          const dLi = 10 ** logD;
          return {
            step: baseStep + i * 2,
            cycle: 4,
            direction,
            pulseIndex: i + 1,
            tauSec: 600,
            preRestSec: 3600,
            postRestSec: 3600,
            sampleDtSec: 2,
            currentMa: direction === "charge" ? 0.024 : -0.024,
            capacityMah: 0.0085,
            cumCapacityMah: 0.0085 * (i + 1),
            cumSpecificCapacity: 7.1 * (i + 1),
            socPct: direction === "charge" ? frac * 100 : (1 - frac) * 100,
            e0V: v - (direction === "charge" ? 0.025 : -0.025),
            eStartV: v + (direction === "charge" ? 0.05 : -0.05),
            eEndV: v + (direction === "charge" ? 0.1 : -0.1),
            ePostStartV: v + (direction === "charge" ? 0.04 : -0.04),
            eOcvV: v,
            dEsMv: direction === "charge" ? 25 : -25,
            dEtMv: direction === "charge" ? 55 : -55,
            dEtFitMv: direction === "charge" ? 55 : -55,
            dEtTwoPointMv: direction === "charge" ? 58 : -58,
            slopeVPerSqrtS: (direction === "charge" ? 1 : -1) * 0.0022,
            interceptV: v + (direction === "charge" ? 0.05 : -0.05),
            fitWindowSec: [10, 600] as [number, number],
            r2: 0.996,
            irOnMv: direction === "charge" ? 65 : -65,
            irOffMv: direction === "charge" ? 60 : -60,
            rIrOhm: 2500,
            rIrOnOhm: 2700,
            rIrOffOhm: 2500,
            overpotentialMv: 95,
            tailDriftMvH: direction === "charge" ? -4.5 : 4.2,
            dLi,
            log10D: logD,
            dLiTwoPoint: dLi * 0.9,
            valid: true,
            issues: [],
            issueTexts: [],
            firstRecord: 1000 + i * 2000,
            lastRecord: 1300 + i * 2000,
          };
        });
      const allSegs = [
        { id: "seg-1", index: 1, direction: "charge" as const, label: "GITT 充电 #1", baseStep: 14 },
        { id: "seg-2", index: 2, direction: "discharge" as const, label: "GITT 放电 #2", baseStep: 64 },
      ].filter((s) => selected.includes(s.id));
      return ok({
        algorithm: "cex-gitt-1",
        sha256: "mock-gitt-sha256",
        protocolStyle: "rest_first",
        protocolLabel: "先静置后脉冲（边界完整静置）",
        massMg: 1.2,
        massSource: "cex",
        lCharCm: 1.9e-4,
        lCharUm: 1.9,
        lCharFormula: "mB*VM/(MB*S)",
        saved: false,
        canSave: false,
        settings,
        segments: allSegs.map((s) => {
          const pulses = makePulses(s.direction, s.baseStep);
          return {
            id: s.id,
            index: s.index,
            direction: s.direction,
            label: s.label,
            cycleSpan: [4, 4],
            stepSpan: [s.baseStep - 1, s.baseStep + 48],
            nominalPulseSec: 600,
            nominalRestSec: 3600,
            meanCurrentMa: 0.024,
            warnings: [],
            summary: {
              totalPulses: pulses.length,
              validPulses: pulses.length,
              excludedPulses: 0,
              medianD: s.direction === "charge" ? 1.1e-11 : 7.5e-12,
              geoMeanD: s.direction === "charge" ? 1.0e-11 : 7.1e-12,
              minD: 1.5e-12,
              maxD: 1.6e-11,
              medianR2: 0.996,
              medianRIrOhm: 2500,
              medianOverpotentialMv: 95,
              totalCapacityMah: 0.204,
              totalSpecificCapacity: 170,
            },
            pulses,
          };
        }),
      });
    }
    case "cex.gitt_pulse": {
      const step = Number(payload.step ?? 14);
      const pulse = Array.from({ length: 61 }, (_, i) => {
        const t = i * 10;
        return [t, 3.72 + 0.0022 * Math.sqrt(t)];
      });
      const sqrtMeasured = pulse.map(([t, v]) => [Math.sqrt(t), v]);
      return ok({
        metrics: {
          step,
          cycle: 4,
          direction: "charge",
          tauSec: 600,
          preRestSec: 3600,
          postRestSec: 3600,
          sampleDtSec: 10,
          currentMa: 0.024,
          capacityMah: 0.0085,
          e0V: 3.66,
          eStartV: 3.72,
          eEndV: 3.774,
          ePostStartV: 3.715,
          eOcvV: 3.685,
          dEsMv: 25,
          dEtMv: 53.9,
          dEtFitMv: 53.9,
          dEtTwoPointMv: 54,
          slopeVPerSqrtS: 0.0022,
          interceptV: 3.72,
          fitWindowSec: [10, 600],
          r2: 0.9985,
          irOnMv: 60,
          irOffMv: 59,
          rIrOhm: 2458,
          rIrOnOhm: 2500,
          rIrOffOhm: 2458,
          overpotentialMv: 89,
          tailDriftMvH: -3.2,
          dLi: 1.1e-11,
          log10D: -10.96,
          dLiTwoPoint: 1.09e-11,
          valid: true,
          issues: [],
          issueTexts: [],
          firstRecord: 1000,
          lastRecord: 1060,
        },
        waveform: {
          preRest: [[-300, 3.662], [-150, 3.6605], [0, 3.66]],
          pulse,
          postRest: [[600, 3.715], [900, 3.698], [1800, 3.689], [4200, 3.685]],
        },
        sqrtPlot: {
          measured: sqrtMeasured,
          fitLine: [[Math.sqrt(10), 3.72 + 0.0022 * Math.sqrt(10)], [Math.sqrt(600), 3.72 + 0.0022 * Math.sqrt(600)]],
          fitRangeSqrtS: [Math.sqrt(10), Math.sqrt(600)],
        },
      });
    }
    case "cex.gitt_export":
      return ok({ path: String(payload.path || "cex_gitt.csv"), rows: 48 });
    case "cex.compare": {
      const sources = (payload.sources as { id: string; cycles?: string; baseCycle?: number }[] | undefined) ?? [];
      if (payload.mode === "cycling") {
        const names = { specificCharge: "充电比容量", specificDischarge: "放电比容量", charge: "充电容量",
          discharge: "放电容量", efficiency: "库仑效率", retention: "容量保持率" };
        type Metric = keyof typeof names;
        const metric = (payload.metric ?? "specificDischarge") as Metric;
        const unit = (key: Metric) => key === "efficiency" || key === "retention" ? "%" : key.startsWith("specific") ? "mAh/g" : "mAh";
        const alignFromBase = Boolean(payload.alignFromBase);
        const hideActivation = Boolean(payload.hideActivation) && !alignFromBase;
        const showCharge = Boolean(payload.showCharge) && (metric === "specificDischarge" || metric === "discharge");
        const showEfficiency = Boolean(payload.showEfficiency) && unit(metric) !== "%";
        const showRetention = Boolean(payload.showRetention) && unit(metric) !== "%";
        const keys = [metric];
        if (showCharge) keys.push(metric === "specificDischarge" ? "specificCharge" : "charge");
        if (showEfficiency) keys.push("efficiency");
        if (showRetention) keys.push("retention");
        const series = [];
        const summaryRows = [];
        for (const src of sources) {
          const doc = mockCexDocs.get(src.id);
          if (!doc) return fail("文件未打开");
          const baseCycle = src.baseCycle ?? 4;
          const total = doc.counts.cycles;
          if (!Number.isInteger(baseCycle) || baseCycle < 1 || baseCycle > total) return fail("基准圈超出范围");
          const cycles = new Set<number>();
          const expr = src.cycles || String(payload.cycles || `1-${total}`);
          for (const token of expr.split(/[,，+]/)) {
            const m = /^(r?\d+)(?:-(r?\d+))?(?:s(\d+))?$/.exec(token.trim());
            if (!m) return fail("圈段格式有误");
            const numberOf = (v: string) => v.startsWith("r") ? total + 1 - Number(v.slice(1)) : Number(v);
            const first = numberOf(m[1]);
            const last = numberOf(m[2] ?? m[1]);
            const step = Number(m[3] ?? 1);
            if (first < 1 || last > total || last < first || !step) return fail("圈段超出范围");
            for (let n = first; n <= last; n += step) cycles.add(n);
          }
          const rows = [...cycles].filter((n) => !(alignFromBase || hideActivation) || n >= baseCycle)
            .map((n) => ({ n, ...mockCycle(src.id, n, baseCycle) }));
          for (const key of keys) {
            if (!rows.some((row) => row[key] != null)) continue;
            const axis = key !== metric && unit(key) === "%" ? 1 : 0;
            const ce = axis === 1 && key === "efficiency";
            series.push({ id: `${src.id}:${ce ? "ce" : key}`, name: doc.name, group: src.id, axis, dashed: ce,
              metric: key, metricLabel: names[key], metricUnit: unit(key),
              points: rows.map((row) => [alignFromBase ? row.n - baseCycle + 1 : row.n, row[key], null]) });
          }
          const baseRow = mockCycle(src.id, baseCycle);
          const end = rows[rows.length - 1];
          summaryRows.push({ id: doc.id, filename: doc.filename, name: doc.name, channel: doc.channel,
            totalCycles: total, massMg: doc.massMg, baseCycle, autoBaseCycle: 4, baseReason: `基准第 ${baseCycle} 圈`,
            ice: mockCycle(doc.id, 1).efficiency, baseSqDischarge: baseRow.specificDischarge, baseQDischarge: baseRow.discharge,
            endCycle: end?.n ?? null, endSqDischarge: end?.specificDischarge ?? null, endQDischarge: end?.discharge ?? null,
            retention: end?.retention ?? null, meanEfficiency: end && end.n >= baseCycle ? 99.4 : null });
        }
        return ok({ mode: "cycling", metric, metricLabel: names[metric], metricUnit: unit(metric),
          showCharge, showEfficiency, showRetention, alignFromBase, hideActivation, series, summaryRows });
      }
      const dir = String(payload.direction ?? "both");
      const vqSeries: unknown[] = [];
      const vqRows: unknown[] = [];
      sources.forEach((src, idx) => {
        const doc = mockCexDocs.get(src.id);
        const name = doc?.name ?? `Mock-${idx + 1}`;
        const cyc = src.cycles === "base" ? 4 : Math.max(1, Number(src.cycles) || 1);
        const cap = 204 - idx * 9;
        const mass = doc?.massMg ?? 1.85;
        const chgPts = Array.from({ length: 45 }, (_, i) => {
          const f = i / 44;
          return [Number((cap * f).toFixed(3)), Number((3.48 + 0.78 * f + idx * 0.015).toFixed(4)), i + 1];
        });
        const disPts = Array.from({ length: 45 }, (_, i) => {
          const f = i / 44;
          return [Number((cap * 0.99 * f).toFixed(3)), Number((4.24 - 0.86 * f - idx * 0.018).toFixed(4)), i + 100];
        });
        const title = `${name} · 第 ${cyc} 圈`;
        if (dir === "both" || dir === "charge") {
          vqSeries.push({ id: `${src.id}:${cyc - 1}:${title} · 充电`, name: `${title} · 充电`, points: chgPts, axis: 0, dashed: false, group: title, direction: "charge", cycle: cyc });
        }
        if (dir === "both" || dir === "discharge") {
          vqSeries.push({ id: `${src.id}:${cyc - 1}:${title} · 放电`, name: `${title} · 放电`, points: disPts, axis: 0, dashed: false, group: title, direction: "discharge", cycle: cyc });
        }
        const qChg = cap * mass / 1000;
        const qDis = cap * 0.99 * mass / 1000;
        vqRows.push({
          id: src.id,
          filename: doc?.filename ?? `${name}.cex`,
          channel: doc?.channel ?? `001_${idx + 1}`,
          barcode: "",
          startTime: "2026-04-01 10:00:00",
          number: cyc,
          firstStep: 1,
          stepCount: 3,
          firstRecord: 1,
          recordCount: 90,
          qCharge: qChg,
          qDischarge: qDis,
          sqCharge: cap,
          sqDischarge: cap * 0.99,
          efficiency: 99.0,
          retention: 100,
          eCharge: qChg * (3.86 + idx * 0.015),
          eDischarge: qDis * (3.76 - idx * 0.018),
          chargeTime: 3600,
          dischargeTime: 3560,
          chargeEndV: 4.3,
          dischargeEndV: 2.8,
        });
      });
      return ok({ mode: "voltageCapacity", series: vqSeries, rows: vqRows });
    }
    case "meta.soft_delete": {
      const table = String(payload.table) as TrashItem["kind"];
      const id = Number(payload.id);
      // 与引擎 ALLOWED_TABLES 一致:projects/samples/batches/datasets/ec_cells
      if (!["projects", "samples", "batches", "datasets", "ec_cells"].includes(table)) {
        return fail("不支持删除的对象");
      }
      if (mockTrash.some((x) => x.kind === table && x.id === id)) {
        return fail("该对象已在回收站中");
      }
      if (table === "ec_cells") {
        mockTrash.unshift({
          kind: "ec_cells",
          id,
          name: mockRenamed.get(`ec_cells:${id}`) ?? "蓝电 CEX",
          deletedAt: new Date().toISOString().slice(0, 19).replace("T", " "),
          projectName: "LFP Study",
          sampleName: mockRenamed.get("samples:1") ?? SAMPLES[0],
          childCount: 0,
        });
        return ok({ id, kind: table, cascadedDatasets: 0 } satisfies SoftDeleteResult);
      }
      const projectName = mockRenamed.get("projects:1") ?? "LFP Study";
      const sampleName =
        mockRenamed.get(`samples:${id}`) ?? SAMPLES[id - 1] ?? "LFP-500C";
      const name =
        table === "projects"
          ? (mockRenamed.get(`projects:${id}`) ?? projectName)
          : table === "samples"
            ? sampleName
            : (mockRenamed.get(`datasets:${id}`) ?? "scan-01.xy");
      mockTrash.unshift({
        kind: table,
        id,
        name,
        deletedAt: new Date().toISOString().slice(0, 19).replace("T", " "),
        projectName: table === "projects" ? null : projectName,
        sampleName: table === "datasets" ? sampleName : null,
        childCount: table === "projects" ? SAMPLES.length : table === "samples" ? 1 : 0,
      });
      return ok({
        id,
        kind: table,
        cascadedDatasets: table === "projects" ? SAMPLES.length : table === "samples" ? 1 : 0,
      } satisfies SoftDeleteResult);
    }
    case "trash.list":
      return ok({ items: [...mockTrash], total: mockTrash.length } satisfies TrashListResult);
    case "meta.restore": {
      const table = String(payload.table) as TrashItem["kind"];
      const id = Number(payload.id);
      const i = mockTrash.findIndex((x) => x.kind === table && x.id === id);
      if (i < 0) return fail("该对象不在回收站中");
      mockTrash.splice(i, 1);
      return ok({ id, kind: table, restoredAncestors: [] } satisfies RestoreResult);
    }
    case "meta.purge": {
      if (payload.all) {
        const n = mockTrash.length;
        mockTrash.length = 0;
        return ok({ purged: n, removedFiles: n });
      }
      const table = String(payload.table) as TrashItem["kind"];
      const id = Number(payload.id);
      const i = mockTrash.findIndex((x) => x.kind === table && x.id === id);
      if (i < 0) return fail("只能彻底删除回收站中的对象");
      mockTrash.splice(i, 1);
      return ok({ id, kind: table, removedFiles: 1 });
    }
    case "samples.create": {
      // 与引擎同口径:名称必填、波长可校验。此前 mock 缺这条,
      // 浏览器开发模式「新建实验」必失败(CLAUDE.md §2:加了引擎命令必须同步 mock)
      const name = String(payload.name ?? "").trim();
      if (!name) return fail("实验名称不能为空");
      if (payload.wavelength != null) {
        const lam = Number(payload.wavelength);
        if (!Number.isFinite(lam) || lam < 0.3 || lam > 3.0) {
          return fail("波长超出合理范围(0.3–3.0 Å)");
        }
      }
      mockSampleSeq += 1;
      return ok({ sampleId: mockSampleSeq });
    }
    case "samples.update": {
      // 与引擎同口径:只更新给出的字段;波长校验 0.3–3.0。
      const id = Number(payload.id ?? 0);
      if (payload.wavelength != null) {
        const lam = Number(payload.wavelength);
        if (!Number.isFinite(lam) || lam < 0.3 || lam > 3.0) {
          return fail("波长超出合理范围(0.3–3.0 Å)");
        }
      }
      if (payload.name != null && !String(payload.name).trim()) {
        return fail("实验名称不能为空");
      }
      return ok({ updated: 1, id });
    }
    case "peaks.list": {
      if (!mockCurveCache) mockCurveCache = fakeLfpCurve();
      const stored = mockAnnotations.get(Number(payload.dataset_id ?? 1));
      const peaks = mergeMockLabels(fakePeaks(mockCurveCache, "medium"), stored);
      return ok({ peaks });
    }
    case "peaks.update_bounds": {
      const left = Number(payload.left ?? 0);
      const right = Number(payload.right ?? 0);
      if (!(right > left)) return fail("积分边界不合法:右边界必须大于左边界");
      return ok({
        peak: {
          index: 0, position: (left + right) / 2, intensity: 0,
          fwhm: null, area: Math.abs(right - left) * 100,
          left_bound: left, right_bound: right, manual_override: true,
          prominence: null,
        } satisfies PeakResult,
      });
    }
    case "ec.items":
      return ok({ items: [], historyCount: 0 });
    case "chi.legacy":
      return ok({ items: [] });
    case "transfer.export_start":
      return ok({ taskId: "mock-export-1" });
    case "transfer.import_start":
      return ok({ taskId: "mock-import-1" });
    case "transfer.status":
      return ok({
        taskId: String(payload.taskId ?? "mock-task"),
        kind: String(payload.taskId ?? "").includes("import") ? "import" : "export",
        status: "done",
        phase: "完成",
        done: 1,
        total: 1,
        bytesProcessed: 1024,
        error: "",
        detail: "",
        result: { path: "mock_backup.xrdpkg", projects: 1, samples: 1, datasets: 1, ec_cells: 0, chi_datasets: 0 },
      });
    case "transfer.cancel":
      return ok({ taskId: String(payload.taskId ?? ""), status: "cancelled" });
    case "transfer.inspect":
      return ok({
        path: String(payload.path ?? "mock_backup.xrdpkg"),
        manifest: {
          formatVersion: 1,
          appVersion: "0.8.1",
          scope: "library",
          exportedAt: new Date().toISOString(),
          includeTrash: false,
          counts: { projects: 1, samples: 1, datasets: 2, ec_cells: 1, chi_datasets: 0 },
          blobBytes: 204800,
        },
        projects: [{ uuid: "mock-proj-1", name: "LFP Study" }],
        conflicts: { projects: [], duplicateXrd: 0, duplicateCex: 0, duplicateChi: 0 },
      });
    case "sync.config_get":
      return ok(mockSyncConfig);
    case "sync.config_set": {
      mockSyncConfig = {
        ...mockSyncConfig,
        protocol: (payload.protocol as SyncConfig["protocol"]) ?? mockSyncConfig.protocol,
        endpoint: String(payload.endpoint ?? mockSyncConfig.endpoint),
        bucket: String(payload.bucket ?? mockSyncConfig.bucket),
        prefix: String(payload.prefix ?? mockSyncConfig.prefix),
        username: String(payload.username ?? mockSyncConfig.username),
        hasPassword: payload.clearPassword ? false : (Boolean(payload.password) || mockSyncConfig.hasPassword),
        region: String(payload.region ?? mockSyncConfig.region),
        pathStyle: payload.pathStyle !== undefined ? Boolean(payload.pathStyle) : mockSyncConfig.pathStyle,
        verifyTls: payload.verifyTls !== undefined ? Boolean(payload.verifyTls) : mockSyncConfig.verifyTls,
        autoSync: (payload.autoSync as SyncConfig["autoSync"]) ?? mockSyncConfig.autoSync,
        selectedProjectUuids: (payload.selectedProjectUuids as string[]) ?? mockSyncConfig.selectedProjectUuids,
      };
      return ok(mockSyncConfig);
    }
    case "sync.test":
      return ok({ ok: true, protocol: mockSyncConfig.protocol, repoInitialized: true, remoteOps: 0 });
    case "sync.state":
      return ok({
        configured: mockSyncConfig.protocol !== "none" && Boolean(mockSyncConfig.endpoint),
        protocol: mockSyncConfig.protocol,
        autoSync: mockSyncConfig.autoSync,
        dirtyCount: 0,
        openConflicts: mockSyncConflicts.length,
        lastSyncAt: mockSyncConfig.lastSyncAt,
        lastRemoteSeq: mockSyncConfig.lastRemoteSeq,
        runningTask: null,
      } satisfies SyncState);
    case "sync.start":
      return ok({ taskId: "mock-sync-1" });
    case "sync.status":
      return ok({
        taskId: String(payload.taskId ?? "mock-sync-1"),
        status: "done",
        phase: "完成",
        done: 1,
        total: 1,
        bytesTransferred: 0,
        error: "",
        detail: "",
        result: {
          pulled: { ops: 0, datasets: 0, ec_cells: 0, chi_datasets: 0, updated: 0, deleted: 0, conflicts: 0 },
          pushed: { blobs: 0, opSeq: null },
          lastSyncAt: new Date().toISOString(),
          dirtyCount: 0,
        },
      });
    case "sync.cancel":
      return ok({ taskId: String(payload.taskId ?? ""), status: "cancelled" });
    case "sync.conflicts_list":
      return ok({ conflicts: mockSyncConflicts });
    case "sync.conflict_resolve": {
      const id = Number(payload.id);
      const idx = mockSyncConflicts.findIndex((c) => c.id === id);
      if (idx >= 0) mockSyncConflicts.splice(idx, 1);
      return ok({ id, choice: String(payload.choice ?? "local") });
    }
    default:
      return fail(`mock: 未实现命令 ${cmd}`);
  }
}

let mockSyncConfig: SyncConfig = {
  protocol: "none",
  endpoint: "",
  bucket: "",
  prefix: "xrd-studio",
  username: "",
  hasPassword: false,
  region: "us-east-1",
  pathStyle: true,
  verifyTls: true,
  autoSync: "manual",
  selectedProjectUuids: [],
  deviceId: "mock-device-1",
  lastSyncAt: null,
  lastRemoteSeq: 0,
};
const mockSyncConflicts: SyncConflictItem[] = [];

function ok<T>(data: T): EngineResponse<T> {
  return { ok: true, data };
}
function fail(error: string): EngineResponse<never> {
  return { ok: false, error, detail: "" };
}

// ============================================================
// 右键"在资源管理器中显示"
// ============================================================

/** 取文件路径并在资源管理器里定位(explorer /select)。
 *
 *  - Tauri:走 tauri-plugin-opener 的 revealItemInDir;
 *  - 浏览器 dev:没有系统 shell,降级为复制路径 + 让调用方 toast 路径 ——
 *    静默失败最糟,用户点了没反应会以为功能坏了。
 *
 *  路径取不到(原文件与库内副本都不在)时返回 ok:false + 引擎的人话错误。
 */
/** 把任意磁盘路径在资源管理器中显示(Settings 数据页/文件定位共用)。 */
export async function locateHub(target: import("../types/hub").LocationTarget, locationKey: string, mode: "folder" | "reveal") {
  if (!isTauri) return "browser";
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<"opened" | "revealed" | "parentOnly" | "unavailable">("hub_locate", { target, locationKey, mode });
}

export async function revealPath(
  path: string,
): Promise<
  | { ok: true; path: string; mode: "reveal" | "degraded" }
  | { ok: false; error: string }
> {
  if (!isTauri) {
    // 尽力复制;失败也把路径 toast 出来,信息本身才是关键
    try {
      await navigator.clipboard.writeText(path);
    } catch {
      /* 剪贴板不可用(权限/非安全上下文)→ 只展示路径 */
    }
    return { ok: true, path, mode: "degraded" };
  }
  try {
    const { revealItemInDir } = await import("@tauri-apps/plugin-opener");
    await revealItemInDir(path);
    return { ok: true, path, mode: "reveal" };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

export async function revealInExplorer(
  table: TrashKind,
  id: number,
  kind: "stored" | "source",
): Promise<
  | { ok: true; path: string; mode: "reveal" | "degraded" }
  | { ok: false; error: string }
> {
  const r = await engineCommand<MetaFilePathResult>("meta.file_path", {
    table,
    id,
    kind,
  });
  if (!r.ok) return { ok: false, error: r.error };
  return revealPath(r.data.path);
}

// ---------- 电化学文件夹性能总览 IPC ----------

export async function ecOverviewFolders(rootId: number): Promise<EngineResponse<OverviewFoldersResponse>> {
  return engineCommand<OverviewFoldersResponse>("ec.overview_folders", { rootId });
}

export async function ecOverviewList(params: {
  rootId: number;
  key?: string;
  scopeKeys?: string[];
  directKeys?: string[];
  version?: number;
  changeFilter?: "new" | "updated" | "new_or_updated";
  cursor?: number;
  limit?: number;
}): Promise<EngineResponse<OverviewListResponse>> {
  return engineCommand<OverviewListResponse>("ec.overview_list", params);
}

export async function ecOverviewBatch(params: {
  rootId: number;
  version: number;
  ids: number[];
  options?: Partial<OverviewOptions>;
}): Promise<EngineResponse<OverviewBatchResponse>> {
  return engineCommand<OverviewBatchResponse>("ec.overview_batch", params);
}

export async function ecOverviewExport(params: {
  format: "xlsx" | "csv";
  path?: string;
  overwrite?: boolean;
  columns: string[];
  rows: CellScalar[][];
}): Promise<EngineResponse<OverviewExportResult>> {
  return engineCommand<OverviewExportResult>("ec.overview_export", params);
}

/** 后台预热目录/文件摘要缓存；mock 或旧引擎不支持时静默忽略，绝不弹窗报错。 */
export async function ecOverviewPrewarm(params: {
  rootPath?: string;
  folder?: string;
  paths?: string[];
  cancel?: boolean;
}): Promise<OverviewPrewarmResponse | null> {
  try {
    const res = await engineCommand<OverviewPrewarmResponse>("ec.overview_prewarm", params);
    return res.ok ? res.data : null;
  } catch {
    return null;
  }
}

// ---------- Item 15 平行电池统计 IPC ----------

export async function ecReplicateMetaLoad(params: {
  rootId?: number | null;
  scopeKey?: string;
  scopeKeys?: string[];
  directKeys?: string[];
}): Promise<EngineResponse<ReplicateMetaPayload>> {
  return engineCommand<ReplicateMetaPayload>("ec.replicate_meta_load", params);
}

export async function ecReplicateAnnotate(params: {
  rootId?: number | null;
  items: ReplicateAnnotateItemInput[];
}): Promise<EngineResponse<{ updated: CellAnnotation[] }>> {
  return engineCommand<{ updated: CellAnnotation[] }>("ec.replicate_annotate", params);
}

export async function ecReplicateGroupSave(params: {
  id?: number | null;
  rootId?: number | null;
  name?: string;
  color?: string | null;
  note?: string;
  members?: { digest: string; relativePath?: string }[];
}): Promise<EngineResponse<{ group: CustomReplicateGroup; evictedFromGroups: number[] }>> {
  return engineCommand<{ group: CustomReplicateGroup; evictedFromGroups: number[] }>(
    "ec.replicate_group_save",
    params,
  );
}

export async function ecReplicateGroupDelete(params: {
  id: number;
  mode: "revert" | "merge";
  targetGroupId?: number | null;
}): Promise<EngineResponse<{ deletedId: number; movedCount: number; targetGroupId: number | null }>> {
  return engineCommand<{ deletedId: number; movedCount: number; targetGroupId: number | null }>(
    "ec.replicate_group_delete",
    params,
  );
}

export async function ecReplicateGroupAssign(params: {
  rootId?: number | null;
  groupId: number | null;
  members?: { digest: string; relativePath?: string }[];
  resetAll?: boolean;
  pruneEmptyGroups?: boolean;
}): Promise<EngineResponse<{ affectedDigests: string[]; prunedGroupIds: number[] }>> {
  return engineCommand<{ affectedDigests: string[]; prunedGroupIds: number[] }>(
    "ec.replicate_group_assign",
    params,
  );
}

export async function ecReplicateGroupRep(params: {
  groupKey: string;
  repDigest: string | null;
  note?: string;
}): Promise<EngineResponse<{ pref: GroupPref }>> {
  return engineCommand<{ pref: GroupPref }>("ec.replicate_group_rep", params);
}

export async function ecReplicateExport(params: {
  format: "xlsx" | "csv";
  path?: string;
  overwrite?: boolean;
  summarySheet: ReplicateExportSheet;
  detailSheet: ReplicateExportSheet;
  metaSheet?: ReplicateExportSheet;
}): Promise<EngineResponse<ReplicateExportResult>> {
  return engineCommand<ReplicateExportResult>("ec.replicate_export", params);
}
