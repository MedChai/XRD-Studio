/** 总样品库模块中文文案薄转发层（唯一来源已收口至 app/src/i18n/zh.ts；含「仅看新加入」等全部文案）。 */

import { t } from "../../i18n/zh";
import type { HubEcRole } from "../../types/hub";

export const HUB_COPY = t.hubCopy;
export const hubText = t.hubText;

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

export type HubEcGroup = Exclude<HubEcRole, "auto">;
export const EC_GROUP_ORDER: readonly HubEcGroup[] = [
  "cycling",
  "rate_test",
  "gitt",
  "activation",
  "cv",
  "eis",
  "other",
];

export function roleFromSummary(programType?: string, kind?: string): HubEcGroup {
  if (kind === "CV") return "cv";
  if (kind === "EIS") return "eis";
  if (programType === "cycling") return "cycling";
  if (programType === "rate_test") return "rate_test";
  if (programType === "gitt") return "gitt";
  if (programType === "standalone_activation" || programType === "special_activation") return "activation";
  return "other";
}

export function effectiveEcRole(role: HubEcRole, programType?: string, kind?: string): HubEcGroup {
  return role === "auto" ? roleFromSummary(programType, kind) : role;
}
