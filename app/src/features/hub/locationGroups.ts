import type { HubLocation } from "../../types/hub";

export function groupLocations(rows: HubLocation[]) {
  const groups = new Map<string, HubLocation[]>();
  const seen = new Set<string>();
  const paths = new Set<string>();
  for (const r of rows) {
    if (r.excluded || r.status !== "available" || r.origin === "stored" || r.origin === "last") continue;
    const path = r.folderKey + "/" + r.displayPath.split(/[\\/]/).pop();
    if (seen.has(r.identity) || paths.has(path)) continue;
    seen.add(r.identity);
    paths.add(path);
    const group = groups.get(r.folderKey) ?? [];
    group.push(r);
    groups.set(r.folderKey, group);
  }
  const folders = [...groups.values()].map(items => ({ items, first: items[0], parts: items[0].parent.split(/[\\/]/).filter(Boolean) }));
  const suffix = (parts: string[], depth: number) => parts.slice(-depth).join(" / ");
  return folders.map(({ items, first, parts }) => {
    let depth = 1;
    while (depth < parts.length && folders.some(f => f.first !== first &&
      suffix(f.parts, depth).toLowerCase() === suffix(parts, depth).toLowerCase())) depth++;
    const counts = new Map<string, number>();
    for (const row of items) {
      const role = row.role !== "auto" ? row.role : row.kind.toLowerCase();
      counts.set(role, (counts.get(role) ?? 0) + 1);
    }
    return { first, name: parts.length <= 1 ? first.parent : suffix(parts, depth), counts, count: items.length };
  }).sort((a, b) => b.count - a.count || a.first.folderKey.localeCompare(b.first.folderKey));
}
