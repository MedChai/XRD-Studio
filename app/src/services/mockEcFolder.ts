import type { FolderChanges, FolderScanTask, FolderWatchState, TrackedFolder } from "../features/echem/folderWatch";
import type { EngineResponse } from "../types/engine";

interface DemoFile {
  key: string;
  kind: "cex" | "EIS";
  change: keyof FolderChanges;
  introduced: number;
}

const key = "xrd-mock-ec-watch";
const demo = [
  { key: "循环/A01.cex", kind: "cex", change: "updated", introduced: 1 },
  { key: "阻抗/B02.txt", kind: "EIS", change: "new", introduced: 2 },
] as const satisfies readonly DemoFile[];
const branches = ["循环", "阻抗"];
interface MockRoot {
  root: TrackedFolder;
  seen: string[];
}

function restore(): MockRoot[] {
  try { return JSON.parse(localStorage.getItem(key) ?? "[]") as MockRoot[]; }
  catch { return []; }
}

const roots = restore();
let active: MockRoot | undefined = roots[roots.length - 1];
let task: FolderScanTask | null = null;
let started = 0;

function store() {
  try { localStorage.setItem(key, JSON.stringify(roots)); }
  catch { /* Preview still works if storage is unavailable. */ }
}

function changes(scope: string): FolderChanges {
  const counts: FolderChanges = { new: 0, updated: 0 };
  if (!active || active.root.version < 2) return counts;
  demo.forEach((file) => {
    if (!active?.seen.includes(file.key) && (!scope || file.key === scope || file.key.startsWith(`${scope}/`))) {
      counts[file.change] += 1;
    }
  });
  return counts;
}

function state(): FolderWatchState {
  return { root: active ? { ...active.root, changes: changes("") } : null, task: task && { ...task } };
}

function start() {
  if (task?.status === "running") return;
  started = Date.now();
  const scan: FolderScanTask = { id: String(started), status: "running", checked: 0, bytesRead: 0, elapsedMs: 0 };
  task = scan;
  setTimeout(() => {
    if (!active || task !== scan || scan.status !== "running") return;
    scan.status = "complete";
    scan.checked = 2;
    scan.bytesRead = 4096;
    scan.elapsedMs = Date.now() - started;
    active.root.version += 1;
    active.root.scannedAt = new Date().toISOString();
    store();
  }, 550);
}

function listing(scope: string) {
  if (!active) return { entries: [] };
  const { path, version, seenRevision } = active.root;
  const entries = scope
    ? demo.filter((file) => file.key.startsWith(`${scope}/`) && file.introduced <= Math.max(1, version))
    : branches.map((branch) => ({ key: branch, kind: "folder" }));
  return { version, seenRevision, entries: entries.map((entry) => ({
    ...entry, path: `${path}\\${entry.key.replace(/\//g, "\\")}`, name: entry.key.split("/").pop(),
    changes: changes(entry.key),
  })) };
}

function ok(data: unknown): EngineResponse<unknown> { return { ok: true, data }; }
function fail(error: string): EngineResponse<unknown> { return { ok: false, error, detail: "" }; }

/** A small synthetic tree for the browser preview. Desktop always uses the Python engine. */
export function mockEcFolder(cmd: string, payload: Record<string, unknown>): EngineResponse<unknown> | undefined {
  switch (cmd) {
    case "ec.watch_state": return ok(state());
    case "ec.watch_select": {
      const path = String(payload.path ?? "");
      if (!path || /^[a-z]:[\\/]?$/i.test(path)) return fail("请选择存放电化学数据的子文件夹");
      const index = roots.findIndex((entry) => entry.root.path.toLowerCase() === path.toLowerCase());
      const next = index >= 0 ? roots.splice(index, 1)[0] : {
        root: { id: Math.max(0, ...roots.map((entry) => entry.root.id)) + 1, path, version: 0,
          seenRevision: 0, issueCount: 0, issues: [], scannedAt: null, removed: 0, changes: { new: 0, updated: 0 } },
        seen: [],
      };
      if (active !== next) task = null;
      active = next;
      roots.push(active);
      store();
      start();
      return ok(state());
    }
    case "ec.watch_start":
      if (active?.root.id !== payload.rootId) return fail("跟踪文件夹已切换，请重新选择");
      start();
      return ok(state().task);
    case "ec.watch_cancel":
    case "ec.watch_status":
      if (!task || task.id !== payload.taskId) {
        return ok({ id: payload.taskId, status: "superseded", elapsedMs: 0, checked: 0, bytesRead: 0 });
      }
      if (task.status === "running") {
        task.elapsedMs = Date.now() - started;
        if (cmd === "ec.watch_cancel") task.status = "cancelled";
      }
      return ok({ ...task });
    case "ec.watch_listing":
      if (!active || active.root.id !== payload.rootId) return fail("跟踪文件夹不存在");
      return ok(listing(String(payload.key ?? "")));
    case "ec.watch_seen": {
      if (!active || active.root.id !== payload.rootId) return fail("跟踪文件夹已切换，请重新选择");
      const scope = String(payload.key ?? "");
      const version = Number(payload.version);
      if (!Number.isInteger(version) || version < 1 || version > active.root.version) {
        return fail("检查结果已失效，请刷新文件夹");
      }
      if (version >= 2) {
        const seen = new Set(active.seen);
        demo.forEach((file) => {
          if (file.key === scope || (payload.subtree && (!scope || file.key.startsWith(`${scope}/`)))) seen.add(file.key);
        });
        active.seen = [...seen];
      }
      active.root.seenRevision += 1;
      store();
      return ok(state());
    }
  }
}
