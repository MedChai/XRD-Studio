/** 性能总览多选子文件夹范围的本地持久化工具（按监控根目录 rootId 独立记忆）。 */

import { isWholeRootScope, normalizeMultiScope, type MultiScopeSelection } from "./scopeTree";

export const SCOPE_PREFS_STORAGE_KEY = "xrd-ec-overview-custom-scopes:v1";

interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

function getDefaultStorage(): StorageLike | null {
  try {
    return typeof localStorage !== "undefined" ? localStorage : null;
  } catch {
    return null;
  }
}

function readAll(storage: StorageLike | null): Record<string, MultiScopeSelection> {
  if (!storage) return {};
  try {
    const raw = storage.getItem(SCOPE_PREFS_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: Record<string, MultiScopeSelection> = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (!v || typeof v !== "object" || Array.isArray(v)) continue;
      const obj = v as { scopeKeys?: unknown; directKeys?: unknown };
      const sk = Array.isArray(obj.scopeKeys) ? obj.scopeKeys.filter((x): x is string => typeof x === "string") : [];
      const dk = Array.isArray(obj.directKeys) ? obj.directKeys.filter((x): x is string => typeof x === "string") : [];
      if (sk.length > 0 || dk.length > 0) {
        out[k] = normalizeMultiScope(sk, dk);
      }
    }
    return out;
  } catch {
    return {};
  }
}

function writeAll(storage: StorageLike | null, map: Record<string, MultiScopeSelection>): void {
  if (!storage) return;
  try {
    storage.setItem(SCOPE_PREFS_STORAGE_KEY, JSON.stringify(map));
  } catch {
    /* ignore storage quota or privacy-mode failures */
  }
}

export function readSavedCustomScope(
  rootId: number | null | undefined,
  storage: StorageLike | null = getDefaultStorage(),
): MultiScopeSelection | null {
  if (rootId == null) return null;
  const all = readAll(storage);
  const key = String(rootId);
  if (!Object.prototype.hasOwnProperty.call(all, key)) return null;
  const saved = all[key];
  if (!saved || isWholeRootScope(saved.scopeKeys, saved.directKeys)) return null;
  return saved;
}

export function saveCustomScope(
  rootId: number,
  selection: MultiScopeSelection,
  storage: StorageLike | null = getDefaultStorage(),
): void {
  const norm = normalizeMultiScope(selection.scopeKeys, selection.directKeys);
  const all = readAll(storage);
  const key = String(rootId);
  if (isWholeRootScope(norm.scopeKeys, norm.directKeys)) {
    delete all[key];
  } else {
    all[key] = norm;
  }
  writeAll(storage, all);
}

export function clearSavedCustomScope(
  rootId: number,
  storage: StorageLike | null = getDefaultStorage(),
): void {
  const all = readAll(storage);
  const key = String(rootId);
  if (!Object.prototype.hasOwnProperty.call(all, key)) return;
  delete all[key];
  writeAll(storage, all);
}
