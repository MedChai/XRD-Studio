import { getVersion } from "@tauri-apps/api/app";
import { invoke } from "@tauri-apps/api/core";
import { relaunch } from "@tauri-apps/plugin-process";
import { check, Update, type DownloadEvent } from "@tauri-apps/plugin-updater";
import { create } from "zustand";
import { version } from "../../../package.json";
import { t } from "../../i18n";
import { useAnalysisStore, useSyncStore, useUiStore } from "../../stores";
import {
  buildEndpointUrls, normalizeMirrorPrefix, readUpdatePrefs, RELEASES_URL, saveUpdatePrefs,
  shouldPromptUpdate, shouldRunAutoCheck, type UpdatePrefs,
} from "./updatePolicy";

type Status = "idle" | "checking" | "available" | "up-to-date" | "downloading" | "installing" | "error";
interface UpdateState {
  status: Status;
  currentVersion: string;
  available: { version: string; date?: string; body?: string } | null;
  progress: { downloaded: number; total?: number } | null;
  error: string | null;
  dialogOpen: boolean;
  prefs: UpdatePrefs;
  startScheduler: () => () => void;
  checkForUpdates: (options?: { silent?: boolean; trigger?: "manual" | "startup" | "periodic" }) => Promise<void>;
  downloadAndInstall: () => Promise<void>;
  skipCurrentAvailable: () => void;
  setFrequency: (frequency: UpdatePrefs["frequency"]) => void;
  setMirrorPrefix: (raw: string) => void;
  setDialogOpen: (open: boolean) => void;
  openManualDownload: () => Promise<void>;
}

const desktop = "__TAURI_INTERNALS__" in window;
const busy = (s: Status) => s === "downloading" || s === "installing";
const officialCheck = () => check({ timeout: 20_000 });
let active: Update | null = null;
let mirrored = false;

function replaceUpdate(next: Update | null, mirror = false) {
  void active?.close().catch(() => {});
  active = next;
  mirrored = mirror;
}

async function findUpdate(prefix: string) {
  const endpoints = buildEndpointUrls(prefix);
  if (endpoints.length > 1) {
    const metadata = await invoke<ConstructorParameters<typeof Update>[0] | null>(
      "check_update_mirror", { endpoint: endpoints[0] },
    ).catch(() => null);
    if (metadata) return { update: new Update(metadata), mirror: true };
  }
  return { update: await officialCheck(), mirror: false };
}

export const useUpdateStore = create<UpdateState>((set, get) => {
  function save(patch: Partial<UpdatePrefs>) {
    const prefs = { ...get().prefs, ...patch };
    saveUpdatePrefs(prefs);
    set({ prefs });
  }

  return {
    status: "idle", currentVersion: version, available: null, progress: null,
    error: null, dialogOpen: false, prefs: readUpdatePrefs(),
    startScheduler() {
      if (!desktop) return () => {};
      void getVersion().then((currentVersion) => set({ currentVersion })).catch(() => {});
      const run = (trigger: "startup" | "periodic") => void get().checkForUpdates({ trigger, silent: true });
      const timer = window.setTimeout(() => run("startup"), 8_000);
      const interval = window.setInterval(() => run("periodic"), 3_600_000);
      return () => {
        window.clearTimeout(timer);
        window.clearInterval(interval);
      };
    },
    async checkForUpdates({ silent = false, trigger = "manual" } = {}) {
      const { prefs, status, dialogOpen } = get();
      if (trigger !== "manual" && !shouldRunAutoCheck(prefs, Date.now(), import.meta.env.DEV, trigger)) return;
      if (busy(status) || (silent && dialogOpen)) return;
      if (status === "checking") {
        if (!silent) set({ dialogOpen: true });
        return;
      }
      if (!desktop) {
        if (!silent) {
          set({ status: "error", error: t.update.desktop, dialogOpen: true });
          useUiStore.getState().showToast("error", t.update.desktop);
        }
        return;
      }
      set({ status: "checking", dialogOpen: !silent, error: null, progress: null });
      try {
        const { update, mirror } = await findUpdate(prefs.mirrorPrefix);
        replaceUpdate(update, mirror);
        const available = update ? { version: update.version, date: update.date, body: update.body } : null;
        set({
          available, status: available ? "available" : "up-to-date",
          dialogOpen: get().dialogOpen || (silent && !!available && shouldPromptUpdate(available.version, get().prefs.skippedVersion)),
        });
      } catch (error) {
        set({ status: "error", error: String(error) });
      } finally {
        save({ lastCheckedAt: Date.now() });
      }
    },
    async downloadAndInstall() {
      if (!active || busy(get().status) || get().status === "checking") return;
      if (useSyncStore.getState().syncing) {
        useUiStore.getState().showToast("error", t.update.syncing);
        return;
      }
      set({ status: "downloading", progress: { downloaded: 0 }, error: null, dialogOpen: true });
      let shutdownRequested = false;
      async function download(update: Update) {
        let downloaded = 0;
        let total: number | undefined;
        set({ progress: { downloaded } });
        await update.download((event: DownloadEvent) => {
          if (event.event === "Started") total = event.data.contentLength;
          if (event.event === "Progress") downloaded += event.data.chunkLength;
          if (event.event === "Finished") total = downloaded;
          set({ progress: { downloaded, total } });
        }, { timeout: 600_000 });
      }
      try {
        try {
          await download(active);
        } catch (error) {
          if (!mirrored) throw error;
          const official = await officialCheck();
          if (!official || official.version !== active.version) {
            await official?.close();
            throw new Error(t.update.changed);
          }
          replaceUpdate(official);
          await download(official);
        }
        // Finished 仅代表传输结束。download() 成功返回后才通过签名校验。
        set({ status: "installing" });
        if (!await useAnalysisStore.getState().flushEdits()) throw new Error(t.update.saveFailed);
        if (useSyncStore.getState().syncing) throw new Error(t.update.syncing);
        shutdownRequested = true;
        await invoke("shutdown_engine");
        await active.install({ restartAfterInstall: true });
        await relaunch();
      } catch (error) {
        if (shutdownRequested) await invoke("resume_engine").catch(() => {});
        set({ status: "error", error: String(error), progress: null });
      }
    },
    skipCurrentAvailable() {
      if (!active || busy(get().status)) return;
      save({ skippedVersion: active.version });
      set({ dialogOpen: false });
    },
    setFrequency: (frequency) => save({ frequency }),
    setMirrorPrefix(raw) {
      const mirrorPrefix = normalizeMirrorPrefix(raw);
      if (mirrorPrefix === get().prefs.mirrorPrefix || busy(get().status) || get().status === "checking") return;
      save({ mirrorPrefix });
      replaceUpdate(null);
      set({ available: null, status: "idle", error: null });
    },
    setDialogOpen(dialogOpen) {
      if (dialogOpen || !busy(get().status)) set({ dialogOpen });
    },
    async openManualDownload() {
      if (desktop) {
        try {
          const { openUrl } = await import("@tauri-apps/plugin-opener");
          return await openUrl(RELEASES_URL);
        } catch { /* Try the browser below. */ }
      }
      window.open(RELEASES_URL, "_blank", "noopener,noreferrer");
    },
  };
});
