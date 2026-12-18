/** Settings Dialog(§69):General / Appearance / Data / Plot / About。
 * Milestone 1 先做 Appearance 与 About 骨架。 */

import * as Dialog from "@radix-ui/react-dialog";
import { useEffect, useState } from "react";
import { Segmented } from "../../components/controls";
import { useAppStore, useUiStore, type SettingsTabId } from "../../stores";
import { engineCommand, revealPath } from "../../services/engine";
import type { ThemeMode } from "../../types/engine";
import { cn } from "../../components/cn";
import { t } from "../../i18n";
import { SyncSettingsTab } from "../sync/SyncSettingsTab";

/** tab 的标识用英文常量(与主题值等内部值一致),显示名走 t.settings.tab*。
 * 注意:改这里的标识必须同步改下面的比较与初始值。 */
const TABS: readonly { id: SettingsTabId; label: string }[] = [
  { id: "General", label: t.settings.tabGeneral },
  { id: "Appearance", label: t.settings.tabAppearance },
  { id: "Data", label: t.settings.tabData },
  { id: "Sync", label: t.settings.tabSync },
  { id: "Plot", label: t.settings.tabPlot },
  { id: "About", label: t.settings.tabAbout },
] as const;

interface LandDllInfo {
  configuredPath: string;
  resolvedPath: string | null;
  source: string;
  available: boolean;
  verified: boolean;
}

export function SettingsDialog() {
  const open = useUiStore((s) => s.settingsOpen);
  const tab = useUiStore((s) => s.settingsTab);
  const setOpen = useUiStore((s) => s.setSettingsOpen);
  const setTransferDialog = useUiStore((s) => s.setTransferDialog);
  const { theme, setTheme, figureFont, setFigureFont } = useAppStore();
  const showToast = useUiStore((s) => s.showToast);
  const [dataPaths, setDataPaths] = useState<{
    dataRoot: string;
    logFile: string;
    logExists: boolean;
  } | null>(null);
  const [landDll, setLandDll] = useState<LandDllInfo | null>(null);
  const [landBusy, setLandBusy] = useState(false);

  // 打开 Data 页时取路径与蓝电组件检测结果
  useEffect(() => {
    if (!open || tab !== "Data") return;
    if (dataPaths == null) {
      void engineCommand<{ dataRoot: string; logFile: string; logExists: boolean }>(
        "meta.paths",
      ).then((r) => {
        if (r.ok) setDataPaths(r.data);
      });
    }
    void engineCommand<LandDllInfo>("cex.dll_info").then((r) => {
      if (r.ok) setLandDll(r.data);
    });
  }, [open, tab, dataPaths]);

  async function reveal(path: string) {
    const r = await revealPath(path);
    if (!r.ok) showToast("error", t.settings.revealFailed(r.error));
  }

  async function chooseLandDll() {
    if (!("__TAURI_INTERNALS__" in window)) {
      showToast("error", "请在 Windows 桌面版中选择 LANDCex_x64.dll");
      return;
    }
    try {
      const { open: openDialog } = await import("@tauri-apps/plugin-dialog");
      const picked = await openDialog({
        multiple: false,
        directory: false,
        title: "选择蓝电 64 位组件 LANDCex_x64.dll",
        filters: [{ name: "蓝电 64 位组件 (LANDCex_x64.dll)", extensions: ["dll"] }],
      });
      if (!picked || typeof picked !== "string") return;
      setLandBusy(true);
      const r = await engineCommand<LandDllInfo>("cex.dll_set", { path: picked });
      setLandBusy(false);
      if (!r.ok) {
        showToast("error", r.error);
        return;
      }
      setLandDll(r.data);
      showToast("success", t.settings.landDllSaved);
    } catch (err) {
      setLandBusy(false);
      showToast("error", String(err));
    }
  }

  async function resetLandDllAuto() {
    setLandBusy(true);
    const r = await engineCommand<LandDllInfo>("cex.dll_set", { path: "" });
    setLandBusy(false);
    if (!r.ok) {
      showToast("error", r.error);
      return;
    }
    setLandDll(r.data);
    showToast(
      r.data.available ? "success" : "error",
      r.data.available ? t.settings.landDllResetOk : t.settings.landDllResetMissing,
    );
  }

  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-black/25 backdrop-blur-[2px]" />
        <Dialog.Content className="fixed left-1/2 top-1/2 z-50 flex h-[480px] w-[620px] -translate-x-1/2 -translate-y-1/2 overflow-hidden rounded-[var(--radius-dialog)] bg-[var(--bg-panel)] shadow-[var(--shadow-dialog)]">
          <Dialog.Title className="sr-only">{t.topbar.settings}</Dialog.Title>
          <nav className="flex w-40 shrink-0 flex-col gap-0.5 border-r border-[var(--divider)] bg-[var(--bg-sidebar)] p-2">
            {TABS.map((item) => (
              <button
                key={item.id}
                className={cn(
                  "tr rounded-[var(--radius-control)] px-3 py-1.5 text-left text-[13px]",
                  tab === item.id
                    ? "bg-[var(--selected)] font-medium text-[var(--accent)]"
                    : "text-[var(--text-secondary)] hover:bg-[var(--hover)]",
                )}
                onClick={() => setOpen(true, item.id)}
              >
                {item.label}
              </button>
            ))}
          </nav>
          <div className="flex-1 p-5">
            {tab === "Appearance" && (
              <div className="flex flex-col gap-4">
                <h3 className="text-[17px] font-semibold">{t.settings.appearance}</h3>
                <label className="flex items-center justify-between text-[13px]">
                  {t.settings.theme}
                  <Segmented
                    options={[
                      { value: "system", label: t.settings.themeSystem },
                      { value: "light", label: t.settings.themeLight },
                      { value: "dark", label: t.settings.themeDark },
                    ]}
                    value={theme}
                    onChange={(v) => setTheme(v as ThemeMode)}
                  />
                </label>
                <div className="text-[12px] text-[var(--text-tertiary)]">
                  {t.settings.accent}
                </div>
              </div>
            )}
            {tab === "Plot" && (
              <div className="flex flex-col gap-4">
                <h3 className="text-[17px] font-semibold">{t.settings.plotTitle}</h3>
                <label className="flex items-center justify-between gap-3 text-[13px]">
                  {t.settings.figureFont}
                  <Segmented
                    options={[
                      { value: "times", label: t.settings.fontTimes },
                      { value: "arial", label: t.settings.fontArial },
                      { value: "system", label: t.settings.fontSystem },
                    ]}
                    value={figureFont}
                    onChange={(v) => setFigureFont(v as typeof figureFont)}
                  />
                </label>
                <div className="text-[12px] leading-5 text-[var(--text-tertiary)]">
                  {t.settings.figureFontHint}
                </div>
              </div>
            )}
            {tab === "About" && (
              <div className="flex flex-col gap-2">
                <h3 className="text-[17px] font-semibold">{t.app.name}</h3>
                <div className="text-[13px] text-[var(--text-secondary)]">
                  {t.settings.version}
                </div>
                <div className="mt-4 text-[11px] leading-5 text-[var(--text-tertiary)]">
                  {t.settings.techStack}
                  <br />
                  {t.settings.nonDestructive}
                </div>
              </div>
            )}
            {tab === "Data" && (
              <div className="flex h-full flex-col gap-3 overflow-y-auto pr-1">
                <h3 className="text-[17px] font-semibold">{t.settings.dataTitle}</h3>
                <div className="text-[12px] text-[var(--text-secondary)]">
                  {t.settings.dataRootHint}
                </div>
                {dataPaths && (
                  <div className="rounded-[var(--radius-control)] bg-[var(--bg-elevated)] px-3 py-2">
                    <div className="mb-1 text-[11px] text-[var(--text-tertiary)]">
                      {t.settings.dataRootLabel}
                    </div>
                    <div className="font-mono text-[11px] break-all text-[var(--text-primary)]">
                      {dataPaths.dataRoot}
                    </div>
                  </div>
                )}
                <div className="flex gap-2">
                  <button
                    className="tr rounded-[var(--radius-control)] border border-[var(--divider)] px-3 py-1.5 text-[12px] hover:bg-[var(--hover)]"
                    onClick={() => dataPaths && void reveal(dataPaths.dataRoot)}
                  >
                    {t.settings.openDataDir}
                  </button>
                  <button
                    className="tr rounded-[var(--radius-control)] border border-[var(--divider)] px-3 py-1.5 text-[12px] hover:bg-[var(--hover)] disabled:opacity-50"
                    disabled={!dataPaths?.logExists}
                    title={dataPaths && !dataPaths.logExists ? t.settings.openLogMissing : undefined}
                    onClick={() => dataPaths?.logExists && void reveal(dataPaths.logFile)}
                  >
                    {t.settings.openLog}
                  </button>
                </div>
                <div className="mt-1 border-t border-[var(--divider)] pt-3">
                  <div className="mb-1 text-[12px] font-medium text-[var(--text-primary)]">
                    {t.settings.landDllTitle}
                  </div>
                  <div className="mb-2 text-[11px] text-[var(--text-tertiary)]">
                    {t.settings.landDllHint}
                  </div>
                  <div className="mb-2 rounded-[var(--radius-control)] bg-[var(--bg-elevated)] px-3 py-2 text-[11px]">
                    {landDll?.available && landDll.resolvedPath ? (
                      <>
                        <div className="mb-0.5 text-[var(--text-tertiary)]">
                          状态：已就绪（{t.settings.landDllSource(landDll.source)}）
                        </div>
                        <div className="font-mono break-all text-[var(--text-primary)]">
                          {landDll.resolvedPath}
                        </div>
                      </>
                    ) : (
                      <div className="text-[var(--danger)]">{t.settings.landDllMissing}</div>
                    )}
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <button
                      className="tr rounded-[var(--radius-control)] border border-[var(--divider)] px-3 py-1.5 text-[12px] hover:bg-[var(--hover)] disabled:opacity-50"
                      disabled={landBusy}
                      onClick={() => void chooseLandDll()}
                    >
                      {t.settings.landDllChoose}
                    </button>
                    <button
                      className="tr rounded-[var(--radius-control)] border border-[var(--divider)] px-3 py-1.5 text-[12px] hover:bg-[var(--hover)] disabled:opacity-50"
                      disabled={landBusy}
                      onClick={() => void resetLandDllAuto()}
                    >
                      {t.settings.landDllAutoDetect}
                    </button>
                  </div>
                </div>
                <div className="mt-1 border-t border-[var(--divider)] pt-3">
                  <div className="mb-2 text-[12px] font-medium text-[var(--text-primary)]">
                    整库归档迁移（含 XRD 与电化学）
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <button
                      className="tr rounded-[var(--radius-control)] border border-[var(--divider)] px-3 py-1.5 text-[12px] hover:bg-[var(--hover)]"
                      onClick={() => {
                        setOpen(false);
                        setTransferDialog({ mode: "export", scope: "library" });
                      }}
                    >
                      {t.settings.exportLibraryPackage}
                    </button>
                    <button
                      className="tr rounded-[var(--radius-control)] border border-[var(--divider)] px-3 py-1.5 text-[12px] hover:bg-[var(--hover)]"
                      onClick={() => {
                        setOpen(false);
                        setTransferDialog({ mode: "import" });
                      }}
                    >
                      {t.settings.importLibraryPackage}
                    </button>
                  </div>
                </div>
              </div>
            )}
            {tab === "Sync" && <SyncSettingsTab />}
            {tab !== "Appearance" && tab !== "About" && tab !== "Data" && tab !== "Sync" && tab !== "Plot" && (
              <div className="flex h-full items-center justify-center text-[12px] text-[var(--text-tertiary)]">
                {t.settings.pending(
                  TABS.find((x) => x.id === tab)?.label ?? tab,
                )}
              </div>
            )}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
