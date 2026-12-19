export const RELEASES_URL = "https://github.com/MedChai/XRD-Studio/releases/latest";
const KEY = "xrd-update-prefs";
const DAY = 24 * 60 * 60 * 1000;

export interface UpdatePrefs {
  frequency: "daily" | "startup" | "manual";
  skippedVersion: string | null;
  lastCheckedAt: number | null;
  mirrorPrefix: string;
}

export function normalizeMirrorPrefix(raw: string): string {
  const value = raw.trim();
  if (!/^https?:\/\/[^/]/i.test(value) || /[\s?#\\]/.test(value)) return "";
  try {
    const url = new URL(value);
    if (url.username || url.password) return "";
    return `${url.href.replace(/\/+$/, "")}/`;
  } catch {
    return "";
  }
}

export function buildEndpointUrls(mirrorPrefix: string): string[] {
  const official = `${RELEASES_URL}/download/latest.json`;
  const prefix = normalizeMirrorPrefix(mirrorPrefix);
  return prefix ? [prefix + official, official] : [official];
}

export function readUpdatePrefs(): UpdatePrefs {
  let saved: Partial<UpdatePrefs> = {};
  try {
    saved = JSON.parse(localStorage.getItem(KEY) ?? "{}") ?? {};
  } catch { /* Storage can be blocked or contain invalid JSON. */ }
  return {
    frequency: saved.frequency === "startup" || saved.frequency === "manual" ? saved.frequency : "daily",
    skippedVersion: typeof saved.skippedVersion === "string" ? saved.skippedVersion : null,
    lastCheckedAt: typeof saved.lastCheckedAt === "number" && Number.isFinite(saved.lastCheckedAt) && saved.lastCheckedAt >= 0
      ? saved.lastCheckedAt : null,
    mirrorPrefix: typeof saved.mirrorPrefix === "string" ? normalizeMirrorPrefix(saved.mirrorPrefix) : "",
  };
}

export function saveUpdatePrefs(prefs: UpdatePrefs): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(prefs));
  } catch { /* Keep the in-memory preferences for this session. */ }
}

export function shouldRunAutoCheck(
  prefs: UpdatePrefs, nowMs: number, isDev: boolean, trigger: "startup" | "periodic",
): boolean {
  if (isDev || prefs.frequency === "manual") return false;
  if (prefs.frequency === "startup" || prefs.lastCheckedAt == null) return trigger === "startup";
  return nowMs - prefs.lastCheckedAt >= DAY;
}

export function shouldPromptUpdate(version: string, skippedVersion: string | null): boolean {
  return version !== skippedVersion;
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 1) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  const i = Math.min(units.length - 1, Math.floor(Math.log2(bytes) / 10));
  return `${(bytes / 1024 ** i).toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
}
