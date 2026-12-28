/** 出版图坐标轴与图例标签映射：
 *  - 英文模式（SCI 论文）：转换标准学术轴名与序数（1st/2nd/50th），并保留用户样品别名（不再抹为 Sample 1）。
 *  - 中文模式（中文论文/汇报）：完整保留中文轴名与样品名。
 */

import type { DqdvUnitStyle, PlotLanguage } from "../echem/plotStyle";

const AXES: Readonly<Record<string, string>> = {
  测试时间: "Time",
  电压: "Voltage",
  电位: "Potential",
  电流: "Current",
  容量: "Capacity",
  比容量: "Specific Capacity",
  库仑效率: "Coulombic Efficiency",
  "效率 / 保持率": "Efficiency / Retention",
  容量保持率: "Capacity Retention",
  循环序号: "Cycle Number",
  正式循环序号: "Formal Cycle Number",
  放电比容量: "Discharge Specific Capacity",
  充电比容量: "Charge Specific Capacity",
  放电容量: "Discharge Capacity",
  充电容量: "Charge Capacity",
  工步序号: "Step Number",
  能量: "Energy",
  窗口积分: "Window Integral",
  峰位: "Peak Potential",
  频率: "Frequency",
  残差: "Residual",
  相位: "Phase",
  "圈 · 工步": "Cycle · Step",
  平衡电位: "Equilibrium Potential",
  扩散系数: "D_Li+",
  对数扩散系数: "log10(D_Li+)",
  瞬时内阻: "IR Resistance",
  总过电位: "Overpotential",
  弛豫漂移: "Relaxation Drift",
  相对时间: "Relative Time",
  时间平方根: "t^0.5",
  荷电状态: "SOC",
  "dQ/dV": "dQ/dV",
};
const SERIES: Readonly<Record<string, string>> = {
  电压: "Voltage",
  电流: "Current",
  工步容量: "Step Capacity",
  工步能量: "Step Energy",
  充电: "Charge",
  放电: "Discharge",
  库仑效率: "Coulombic Efficiency",
  容量保持率: "Capacity Retention",
  本文件: "Current File",
  未平滑: "Unsmoothed",
  原始点: "Measured",
  拟合频段外: "Outside Fit Range",
  拟合曲线: "Fit",
  "实部残差 ΔZ′": "Real Residual ΔZ′",
  "虚部残差 ΔZ″": "Imaginary Residual ΔZ″",
  前静置: "Pre-rest",
  脉冲: "Pulse",
  后静置: "Post-rest",
  线性拟合: "Linear Fit",
  实测点: "Measured",
  已过滤点: "Filtered",
  "平衡电位 QOCV": "QOCV",
  瞬时内阻: "IR Resistance",
  总过电位: "Overpotential",
};
const HAS_HAN = /\p{Script=Han}/u;

function lookup(labels: Readonly<Record<string, string>>, key: string): string | undefined {
  return Object.prototype.hasOwnProperty.call(labels, key) ? labels[key] : undefined;
}

function toEnglishOrdinal(num: number): string {
  const mod100 = num % 100;
  if (mod100 >= 11 && mod100 <= 13) return `${num}th`;
  switch (num % 10) {
    case 1: return `${num}st`;
    case 2: return `${num}nd`;
    case 3: return `${num}rd`;
    default: return `${num}th`;
  }
}

export function normalizeDqdvUnit(text: string, dqdvUnitStyle: DqdvUnitStyle = "slash"): string {
  const normalized = text.replace(/mAh\/\(g[·.]V\)/g, "mAh/g/V");
  if (dqdvUnitStyle === "superscript") {
    return normalized.replace(/mAh\/g\/V/g, "mAh g⁻¹ V⁻¹");
  }
  return normalized;
}

export function ecPublicationAxis(
  name: string,
  language: PlotLanguage = "en",
  dqdvUnitStyle: DqdvUnitStyle = "slash",
): string {
  const unitFixed = normalizeDqdvUnit(name, language === "en" ? dqdvUnitStyle : "slash");
  if (language === "zh") return unitFixed;
  const [quantity, ...units] = unitFixed.split(" (");
  const label = lookup(AXES, quantity) ?? (HAS_HAN.test(quantity) ? "Value" : quantity);
  return [label, ...units].join(" (");
}

export function xrdPublicationName(name: string, fallback: string): string {
  return !name.trim() || HAS_HAN.test(name) ? fallback : name;
}

export function ecPublicationNames(names: string[], language: PlotLanguage = "en"): string[] {
  if (language === "zh") {
    return names.map((name) => name.trim() || "曲线");
  }
  return names.map((name) => {
    const trimmed = name.trim();
    if (!trimmed) return "Curve";
    // 蓝电和 dQ/dV 的序列用 · 分隔样品名、圈号、方向、工步；保留用户样品别名，仅翻译学术关键字与圈号。
    const parts = trimmed.split(" · ").map((part, index, all) => {
      const duplicate = (index === all.length - 1 || all[index + 1] === "未平滑")
        ? part.match(/ \(\d+\)$/)?.[0] ?? "" : "";
      const text = duplicate ? part.slice(0, -duplicate.length) : part;
      const direct = lookup(SERIES, text);
      if (direct) return direct + duplicate;
      const cycleMatch = /^(?:第\s*)?(\d+)\s*圈$/.exec(text);
      if (cycleMatch) {
        return toEnglishOrdinal(Number(cycleMatch[1])) + duplicate;
      }
      const translated = text
        .replace(/\(第\s*(\d+)\s*圈\)/g, (_, n) => `(${toEnglishOrdinal(Number(n))})`)
        .replace(/^工步 (\d+(?:\/\d+)?)$/, "Step $1")
        .replace(/^第 (\d+) 段$/, "Segment $1")
        .replace(/^GITT 充电 #(\d+)$/, "GITT Charge #$1")
        .replace(/^GITT 放电 #(\d+)$/, "GITT Discharge #$1");
      return translated + duplicate;
    });
    return parts.join(" · ");
  });
}
