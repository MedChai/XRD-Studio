/** 通用科研选圈器的纯逻辑：论文预设、跳圈步长器、表达式解析与步进、中英文序数格式化。 */

export type CyclePresetId = "first" | "initial3" | "longCycle" | "firstBaseLast" | "every50";

export const MAX_STRIDE_COUNT = 20;
export const DEFAULT_STRIDE_COUNT = 6;
export const STRIDE_STEP_OPTIONS = [1, 5, 10, 20, 50] as const;

const LONG_CYCLE_TARGETS = [1, 2, 10, 50, 100, 200] as const;
const TERM_RE = /^(r?\d+)(?:\s*-\s*(r?\d+))?(?:\s*s(\d+))?$/i;

function resolveCycleToken(token: string, total: number): number | null {
  const lower = token.toLowerCase();
  const isRev = lower.startsWith("r");
  const num = Number(isRev ? lower.slice(1) : lower);
  if (!Number.isInteger(num) || num < 1 || num > total) return null;
  return isRev ? total - num + 1 : num;
}

/** 将选圈表达式（支持 1,2,10、1-20、1-50s5、1-5+10-20、r1）解析为去重的 1-based 圈号数组。 */
export function parseCycleExpression(expr: string, total: number): {
  cycles: number[];
  valid: boolean;
} {
  if (total <= 0) return { cycles: [], valid: true };
  const cleaned = expr.trim().replace(/，/g, ",").replace(/\+/g, ",");
  if (!cleaned || cleaned === "全部") return { cycles: [], valid: true };
  const parts = cleaned.split(",").map((s) => s.trim()).filter(Boolean);
  if (!parts.length) return { cycles: [], valid: false };
  const seen = new Set<number>();
  const out: number[] = [];
  for (const part of parts) {
    const m = TERM_RE.exec(part);
    if (!m) return { cycles: [], valid: false };
    const start = resolveCycleToken(m[1], total);
    const end = resolveCycleToken(m[2] ?? m[1], total);
    const step = m[3] ? Number(m[3]) : 1;
    if (start == null || end == null || !Number.isInteger(step) || step < 1) {
      return { cycles: [], valid: false };
    }
    const dir = start <= end ? 1 : -1;
    for (let c = start; dir > 0 ? c <= end : c >= end; c += step * dir) {
      if (!seen.has(c)) {
        seen.add(c);
        out.push(c);
      }
      if (out.length >= 60) break;
    }
  }
  return { cycles: out, valid: true };
}

export function formatCycleExpression(cycles: readonly number[]): string {
  const unique: number[] = [];
  const seen = new Set<number>();
  for (const c of cycles) {
    if (Number.isInteger(c) && c >= 1 && !seen.has(c)) {
      seen.add(c);
      unique.push(c);
    }
  }
  return unique.join(",");
}

/** 论文常用圈一键预设，自动裁剪越界圈号并在长循环预设中补入末圈。 */
export function buildPresetCycles(
  preset: CyclePresetId,
  total: number,
  baseCycle?: number | null,
): { cycles: number[]; expression: string; clampedLast: boolean } {
  if (total <= 0) return { cycles: [], expression: "", clampedLast: false };
  let raw: number[] = [];
  let clampedLast = false;
  switch (preset) {
    case "first":
      raw = [1];
      break;
    case "initial3":
      raw = [1, 2, 3].filter((c) => c <= total);
      break;
    case "longCycle": {
      raw = LONG_CYCLE_TARGETS.filter((c) => c <= total);
      if (LONG_CYCLE_TARGETS.some((c) => c > total) && !raw.includes(total)) {
        raw.push(total);
        clampedLast = true;
      }
      break;
    }
    case "firstBaseLast": {
      const cand = [1];
      if (baseCycle != null && baseCycle >= 1 && baseCycle <= total && !cand.includes(baseCycle)) {
        cand.push(baseCycle);
      }
      if (!cand.includes(total)) cand.push(total);
      raw = cand;
      break;
    }
    case "every50": {
      raw = [1];
      for (let c = 50; c <= total && raw.length < MAX_STRIDE_COUNT; c += 50) {
        if (!raw.includes(c)) raw.push(c);
      }
      if (raw.length < MAX_STRIDE_COUNT && total > 1 && !raw.includes(total) && total % 50 !== 0) {
        // 仅当总圈数不足 50 时补末圈，保证至少有首末 2 圈对比
        if (raw.length === 1) raw.push(total);
      }
      break;
    }
  }
  const unique = [...new Set(raw)].filter((c) => c >= 1 && c <= total);
  return { cycles: unique, expression: formatCycleExpression(unique), clampedLast };
}

/** 步长跳圈器：起始圈 + 步长 + 最多条数（上限 20）。 */
export function buildStrideCycles(
  start: number,
  step: number,
  count: number,
  total: number,
): number[] {
  if (total <= 0) return [];
  const safeStart = Math.max(1, Math.min(total, Math.floor(Number.isFinite(start) ? start : 1)));
  const safeStep = Math.max(1, Math.floor(Number.isFinite(step) ? step : 1));
  const safeCount = Math.max(1, Math.min(MAX_STRIDE_COUNT, Math.floor(Number.isFinite(count) ? count : DEFAULT_STRIDE_COUNT)));
  const out: number[] = [];
  for (let i = 0; i < safeCount; i++) {
    const c = safeStart + i * safeStep;
    if (c > total) break;
    out.push(c);
  }
  return out;
}

/** 逐圈步进（< 上一圈 / 下一圈 >）：单圈增减 1，多圈整体平移并防越界。 */
export function stepSelectedCycles(
  current: readonly number[],
  delta: -1 | 1,
  total: number,
): number[] {
  if (total <= 0) return [];
  if (!current.length) {
    return [delta > 0 ? Math.min(total, 2) : 1];
  }
  if (current.length === 1) {
    const next = Math.max(1, Math.min(total, current[0] + delta));
    return [next];
  }
  const minVal = Math.min(...current);
  const maxVal = Math.max(...current);
  if ((delta < 0 && minVal <= 1) || (delta > 0 && maxVal >= total)) {
    return [...current];
  }
  return current.map((c) => Math.max(1, Math.min(total, c + delta)));
}

/** 学术图例圈号格式化：中文「第1圈」，英文「1st / 2nd / 3rd / 50th」。 */
export function formatOrdinalCycle(cycle: number, language: "zh" | "en"): string {
  if (language === "zh") return `第${cycle}圈`;
  const mod100 = cycle % 100;
  if (mod100 >= 11 && mod100 <= 13) return `${cycle}th`;
  switch (cycle % 10) {
    case 1: return `${cycle}st`;
    case 2: return `${cycle}nd`;
    case 3: return `${cycle}rd`;
    default: return `${cycle}th`;
  }
}

/** 估算一组文件表达式的总圈数，供 dQ/dV 决定是否自动防抖重算。 */
export function estimateSelectedCycleCount(
  items: readonly { total: number; expression: string }[],
): number {
  let sum = 0;
  for (const { total, expression } of items) {
    if (total <= 0) continue;
    if (!expression.trim()) {
      sum += 1;
      continue;
    }
    const parsed = parseCycleExpression(expression, total);
    sum += parsed.valid ? (parsed.cycles.length || 1) : total;
  }
  return sum;
}
