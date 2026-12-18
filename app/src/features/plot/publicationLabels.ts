/** 出版图固定使用英文学术用语。界面和数据文件仍保留原来的名称。 */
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

export function ecPublicationAxis(name: string): string {
  const [quantity, ...units] = name.split(" (");
  const label = lookup(AXES, quantity) ?? (HAS_HAN.test(quantity) ? "Value" : quantity);
  return [label, ...units].join(" (");
}

export function xrdPublicationName(name: string, fallback: string): string {
  return !name.trim() || HAS_HAN.test(name) ? fallback : name;
}

export function ecPublicationNames(names: string[]): string[] {
  const aliases = new Map<string, string>();
  const used = new Set<string>();
  return names.map((name) => {
    // 蓝电和 dQ/dV 的序列用 · 分隔文件名、圈号、方向、工步；同一文件复用同一别名。
    const parts = name.split(" · ").map((part, index, all) => {
      const duplicate = (index === all.length - 1 || all[index + 1] === "未平滑")
        ? part.match(/ \(\d+\)$/)?.[0] ?? "" : "";
      const text = duplicate ? part.slice(0, -duplicate.length) : part;
      let translated = lookup(SERIES, text)
        ?? text.replace(/^(?:第 )?(\d+) 圈$/, "Cycle $1")
          .replace(/^工步 (\d+(?:\/\d+)?)$/, "Step $1")
          .replace(/^第 (\d+) 段$/, "Segment $1")
          .replace(/^GITT 充电 #(\d+)$/, "GITT Charge #$1")
          .replace(/^GITT 放电 #(\d+)$/, "GITT Discharge #$1");
      if (!translated.trim() || HAS_HAN.test(translated)) {
        translated = aliases.get(text) ?? `Sample ${aliases.size + 1}`;
        aliases.set(text, translated);
      }
      return translated + duplicate;
    });
    const base = parts.join(" · ");
    let unique = base;
    for (let n = 2; used.has(unique); n += 1) unique = `${base} (${n})`;
    used.add(unique);
    return unique;
  });
}
