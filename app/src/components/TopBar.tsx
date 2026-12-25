/** 顶栏提供工作区切换及当前数据类型的导入入口。 */

import { Plus, RefreshCw, Search, Settings, TrendingUp } from "lucide-react";
import { Button, IconButton, Segmented } from "../components/controls";
import { ProjectSwitcher } from "./ProjectSwitcher";
import { useSelectionStore, useSyncStore, useUiStore } from "../stores";
import { useUpdateStore } from "../features/update/updateStore";
import { t } from "../i18n";
import { chooseEcFiles, jumpToHubInbox, showEcWorkspace, showHubWorkspace, showXrdWorkspace } from "../features/echem/open";
import { HUB_COPY } from "../features/hub/copy";
import { useHubStore } from "../features/hub/store";

export function TopBar() {
  const { setImportOpen, setPaletteOpen, setSettingsOpen, setSyncModalOpen, setTrendOpen } =
    useUiStore();
  const activeWorkspace = useSelectionStore((s) => s.activeWorkspace);
  const showUpdate = useUpdateStore((s) => !!s.available && s.available.version !== s.prefs.skippedVersion);
  const syncing = useSyncStore((s) => s.syncing);
  const syncConfigured = useSyncStore((s) => s.syncState?.configured ?? false);
  const dirtyCount = useSyncStore((s) => s.syncState?.dirtyCount ?? 0);
  const openConflicts = useSyncStore((s) => s.syncState?.openConflicts ?? 0);
  const pendingEc = useHubStore((s) => s.unlinkedCount.validPendingEcCount ?? 0);
  const totalPendingEc = useHubStore((s) => s.unlinkedCount.totalPendingEcCount ?? pendingEc);
  const pendingXrd = useHubStore((s) => s.unlinkedCount.pendingXrdCount ?? 0);
  const totalPending = pendingEc + pendingXrd;
  const pendingTitle = totalPendingEc > pendingEc
    ? `待归类有效主版 ${pendingEc} 份 · XRD ${pendingXrd} 条（收件箱含异常/旧版共 ${totalPendingEc} 份电化学文件）`
    : `总样品库待归类：电化学有效 ${pendingEc} 份，XRD ${pendingXrd} 条`;

  const hubActive = activeWorkspace === "hub";
  const ecActive = activeWorkspace === "ec";

  return (
    <header
      className="blur-surface flex items-center gap-2 border-b border-[var(--divider)] bg-[var(--bg-sidebar)] px-3"
      style={{ height: "var(--topbar-h)" }}
    >
      <span className="text-[13px] font-semibold text-[var(--text-primary)]">
        {t.app.name}
      </span>
      <ProjectSwitcher />
      {/* 工作区切换:总样品库 / XRD / 电化学数据 三区独立 */}
      <div className="flex flex-1 items-center justify-center gap-1.5">
        <Segmented
          value={activeWorkspace}
          onChange={(v) => {
            if (v === "hub") showHubWorkspace();
            else if (v === "ec") showEcWorkspace();
            else showXrdWorkspace();
          }}
          options={[
            { value: "hub", label: HUB_COPY.title },
            { value: "xrd", label: t.workspace.xrd },
            { value: "ec", label: t.workspace.ec },
          ]}
        />
        {totalPending > 0 && (
          <button
            type="button"
            onClick={() => jumpToHubInbox(pendingEc > 0 ? "ec" : "xrd")}
            title={pendingTitle}
            aria-label={`待归类 ${totalPending}`}
            className="inline-flex h-5 shrink-0 items-center gap-1 rounded-full bg-[color-mix(in_srgb,var(--accent)_14%,transparent)] px-2 text-[11px] font-medium tabular-nums text-[var(--accent)] hover:bg-[color-mix(in_srgb,var(--accent)_22%,transparent)]"
          >
            <span className="h-1.5 w-1.5 rounded-full bg-[var(--accent)]" />
            待归类 {totalPending}
          </button>
        )}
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
      {!hubActive && (
        <Button
          kind="primary"
          onClick={() => {
            if (ecActive) void chooseEcFiles(useSelectionStore.getState().sampleId ?? undefined);
            else setImportOpen(true);
          }}
        >
          <Plus size={14} /> {t.topbar.import}
        </Button>
      )}
    </header>
  );
}
