import type { SliderPoint } from "../../plot/RangeSlider";
import type { CexCycle, CexLevel, CexOverlayInfo, CexPlotKind, CexRetentionInfo, CexRows, CexSeries } from "./model";

/** 键包含文档 id。单独记录归属，避免按字符串前缀清理时误删其他文档。 */
export class DocumentCache<T> {
  private readonly entries = new Map<string, { id: string; value: T }>();
  private readonly pending = new Map<string, { id: string; promise: Promise<T> }>();
  private readonly limit: number;

  constructor(limit: number) {
    this.limit = limit;
  }

  get(key: string): T | undefined {
    const entry = this.entries.get(key);
    if (!entry) return;
    this.entries.delete(key);
    this.entries.set(key, entry);
    return entry.value;
  }

  set(id: string, key: string, value: T) {
    this.entries.delete(key);
    this.entries.set(key, { id, value });
    if (this.entries.size > this.limit) {
      const oldest = this.entries.keys().next().value;
      if (oldest !== undefined) this.entries.delete(oldest);
    }
  }

  // 同一请求在快速重挂载时只发一次。关闭或刷新后的迟到响应不能重新填充缓存。
  load(id: string, key: string, fetch: () => Promise<T>): Promise<T> {
    const cached = this.get(key);
    if (cached !== undefined) return Promise.resolve(cached);
    const existing = this.pending.get(key);
    if (existing) return existing.promise;
    const promise = fetch().then((value) => {
      if (this.pending.get(key)?.promise === promise) this.set(id, key, value);
      return value;
    }).finally(() => {
      if (this.pending.get(key)?.promise === promise) this.pending.delete(key);
    });
    this.pending.set(key, { id, promise });
    return promise;
  }

  invalidateDoc(id: string) {
    for (const [key, entry] of this.entries) if (entry.id === id) this.entries.delete(key);
    for (const [key, entry] of this.pending) if (entry.id === id) this.pending.delete(key);
  }
}

export interface PlotResult {
  key: string;
  kind: CexPlotKind;
  series: CexSeries[];
  retention?: CexRetentionInfo;
  overlay?: CexOverlayInfo;
  cycleRows?: CexCycle[];
  error?: string;
}

export const plotCache = new DocumentCache<PlotResult>(64);
export const overviewCache = new DocumentCache<SliderPoint[]>(32);
export const pageCache = new DocumentCache<CexRows[CexLevel][]>(128);

export function invalidateCexCache(docId: string) {
  plotCache.invalidateDoc(docId);
  overviewCache.invalidateDoc(docId);
  pageCache.invalidateDoc(docId);
}
