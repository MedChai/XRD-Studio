/** 顶栏提供工作区切换及当前数据类型的导入入口。 */

import { Plus, RefreshCw, Search, Settings, TrendingUp } from "lucide-react";
import { Button, IconButton, Segmented } from "../components/controls";
import { ProjectSwitcher } from "./ProjectSwitcher";
import { useSelectionStore, useSyncStore, useUiStore } from "../stores";
import { useUpdateStore } from "../features/update/updateStore";
import { t } from "../i18n";
import { chooseEcFiles, showEcWorkspace, showXrdCompareWorkspace, showXrdWorkspace } from "../features/echem/open";

export function TopBar() {
  const { setImportOpen, setPaletteOpen, setSettingsOpen, setSyncModalOpen, setTrendOpen } =
    useUiStore();
  const ecActive = useSelectionStore((s) => s.cexActive);
  const xrdCompareActive = useSelectionStore((s) => s.xrdCompareActive);
  const showUpdate = useUpdateStore((s) => !!s.available && s.available.version !== s.prefs.skippedVersion);
  const syncing = useSyncStore((s) => s.syncing);
  const syncConfigured = useSyncStore((s) => s.syncState?.configured ?? false);
  const dirtyCount = useSyncStore((s) => s.syncState?.dirtyCount ?? 0);
  const openConflicts = useSyncStore((s) => s.syncState?.openConflicts ?? 0);

  return (
    <header
      className="blur-surface flex items-center gap-2 border-b border-[var(--divider)] bg-[var(--bg-sidebar)] px-3"
      style={{ height: "var(--topbar-h)" }}
    >
      <span className="text-[13px] font-semibold text-[var(--text-primary)]">
        {t.app.name}
      </span>
      <ProjectSwitcher />
      {/* 工作区切换:XRD 单谱、XRD 叠加对比 与 电化学数据 各自独立 */}
      <div className="flex flex-1 justify-center">
        <Segmented
          value={ecActive ? "ec" : xrdCompareActive ? "xrd-compare" : "xrd"}
          onChange={(v) =>
            v === "ec"
              ? showEcWorkspace()
              : v === "xrd-compare"
                ? showXrdCompareWorkspace()
                : showXrdWorkspace()
          }
          options={[
            { value: "xrd", label: t.workspace.xrd },
            { value: "xrd-compare", label: t.workspace.xrdCompare },
            { value: "ec", label: t.workspace.ec },
          ]}
        />
      </div>
      <IconButton title={t.topbar.trend} onClick={() => setTrendOpen(true)}>
        <TrendingUp size={16} />
      </IconButton>
      <IconButton title={t.topbar.search} onClick={() => setPaletteOpen(true)}>
        <Search size={16} />
      </IconButton>
      <IconButton
        title={t.topbar.sync}
        onClick={() => setSyncModalOpen(true)}
      >
        <span className="relative inline-flex items-center justify-center">
          <RefreshCw
            size={15}
            className={syncing ? "animate-spin text-[var(--accent)]" : undefined}
          />
          {openConflicts > 0 ? (
            <span className="absolute -right-1 -top-1 h-2 w-2 rounded-full bg-[var(--danger)]" />
          ) : syncConfigured && dirtyCount > 0 ? (
            <span className="absolute -right-1 -top-1 h-2 w-2 rounded-full bg-[var(--accent)]" />
          ) : null}
        </span>
      </IconButton>
      {showUpdate && (
        <button
          className="rounded-full bg-[var(--selected)] px-2 py-1 text-[12px] font-medium text-[var(--accent)] hover:underline"
          onClick={() => useUpdateStore.getState().setDialogOpen(true)}
        >
          {t.update.badge}
        </button>
      )}
      <IconButton title={t.topbar.settings} onClick={() => setSettingsOpen(true)}>
        <Settings size={16} />
      </IconButton>
      <Button
        kind="primary"
        onClick={() => {
          if (ecActive) void chooseEcFiles(useSelectionStore.getState().sampleId ?? undefined);
          else setImportOpen(true);
        }}
      >
        <Plus size={14} /> {t.topbar.import}
      </Button>
    </header>
  );
}
