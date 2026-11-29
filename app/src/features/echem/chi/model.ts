import { engineCommand } from "../../../services/engine";

export type Technique = "CV" | "EIS";
export type FitModel = "cpe" | "cpe2" | "warburg";
export type Weighting = "modulus" | "uniform";
type ImpedancePoint = [frequency: number, real: number, imaginary: number];

export interface ChiFit {
  model: FitModel;
  circuit: string;
  weighting: Weighting;
  requestedRange: [number, number];
  range: [number, number];
  count: number;
  relativeRmse: number;
  rmse: number;
  parameters: { name: string; value: number; unit: string }[];
  warnings: string[];
  curve: ImpedancePoint[];
  matched: [index: number, real: number, imaginary: number][];
  /** chi.fit 返回:文档已归档时拟合结果写回了数据库 */
  saved?: boolean;
}

interface ChiMetadata {
  date: string;
  instrument?: string;
  initialPotential?: number;
  highPotential?: number;
  lowPotential?: number;
  scanRate?: number;
  sampleInterval?: number;
  plannedSegments?: number;
  amplitude?: number;
}

/** chi.open 返回的文档。id 是会话里的文档 id(字符串),chiId 是已归档的
 *  chi_datasets.id;从文件夹打开且未归档时 chiId 为 null。 */
interface ChiFileBase {
  id: string;
  kind: Technique;
  name: string;
  filename: string;
  path: string;
  chiId: number | null;
  sampleId: number | null;
  sampleName: string | null;
  projectName: string | null;
  /** 库中内容相同(SHA-256)的记录数。>1 只会出现在旧版重复导入的数据上 */
  archivedCount: number;
  pointCount: number;
  metadata: ChiMetadata;
  sha256: string;
  warnings: string[];
  models: Record<FitModel, string>;
}

export interface CvFile extends ChiFileBase {
  kind: "CV";
  points: [potential: number, current: number][];
  segments: { start: number; end: number; direction: -1 | 0 | 1 }[];
}

export interface EisFile extends ChiFileBase {
  kind: "EIS";
  points: [frequency: number, real: number, imaginary: number, magnitude: number, phase: number][];
  fit: ChiFit | null;
}

export type ChiFile = CvFile | EisFile;

/** 0.4.5 导入时未指定样品的旧数据(chi.legacy)。 */
export interface ChiLegacyItem {
  id: number;
  kind: Technique;
  name: string;
  path: string;
  pointCount: number;
  fitted: boolean;
}

export const isDesktop = "__TAURI_INTERNALS__" in window;

export async function chiCommand<T>(name: string, payload: Record<string, unknown> = {}): Promise<T> {
  const response = await engineCommand<T>(`chi.${name}`, payload);
  if (!response.ok) throw new Error(response.error || "操作失败");
  return response.data;
}

export function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function numberLabel(value: number, digits = 4): string {
  return Number(value.toPrecision(digits)).toString();
}
