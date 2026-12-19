export const MAX_MOUNTED_EC_TABS = 8;
export type CexTool = "browse" | "dqdv" | "gitt";

export interface TabMemory {
  mounted: string[];
  views: Record<string, CexTool>;
}

interface DocumentInfo { id: string; path: string }

export function samePath(left: string, right: string) {
  const normalize = (path: string) => path.replace(/\\/g, "/").toLowerCase();
  return normalize(left) === normalize(right);
}

/** 同一个快照或同一路径的新快照均留在原位。只有旧 id 才需要关闭。 */
export function rememberDocument<T extends DocumentInfo>(documents: T[], active: string | null, doc: T) {
  const index = documents.findIndex((item) => item.id === doc.id || samePath(item.path, doc.path));
  const old = documents[index];
  const replacedId = old && old.id !== doc.id ? old.id : undefined;
  const next = documents.slice();
  next[index < 0 ? next.length : index] = doc;
  return { documents: next, active: active === replacedId ? doc.id : active, replacedId };
}

export function keepOpen<T>(values: Record<string, T>, open: ReadonlySet<string>): Record<string, T> {
  if (Object.keys(values).every((id) => open.has(id))) return values;
  return Object.fromEntries(Object.entries(values).filter(([id]) => open.has(id)));
}

/** 计算结果只保留仍打开的源文件，名称、质量等元数据以当前会话为准。 */
export function refreshSources<D extends DocumentInfo, S extends { doc: D }>(sources: S[], docs: ReadonlyMap<string, D>): S[] {
  if (sources.every((item) => item.doc === docs.get(item.doc.id))) return sources;
  return sources.flatMap((item) => {
    const doc = docs.get(item.doc.id);
    return doc ? [{ ...item, doc }] : [];
  });
}

/** 仅淘汰组件，保留打开文档的工具选择。关闭时两者一起清除。 */
export function syncTabs(memory: TabMemory, open: ReadonlySet<string>, active: string | null): TabMemory {
  if (active && !open.has(active)) active = null;
  const views = keepOpen(memory.views, open);
  const { mounted } = memory;
  if ((!active || active === mounted[mounted.length - 1]) && mounted.every((id) => open.has(id)) && views === memory.views) {
    return memory;
  }
  const next = mounted.filter((id) => id !== active && open.has(id));
  if (active) next.push(active);
  return { mounted: next.slice(-MAX_MOUNTED_EC_TABS), views };
}
