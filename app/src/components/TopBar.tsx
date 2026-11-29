/** 顶栏提供工作区切换及当前数据类型的导入入口。 */

import { Plus, Search, Settings, TrendingUp } from "lucide-react";
import { Button, IconButton, Segmented } from "../components/controls";
import { ProjectSwitcher } from "./ProjectSwitcher";
import { useSelectionStore, useUiStore } from "../stores";
import { t } from "../i18n";
import { chooseEcFiles, showEcWorkspace, showXrdWorkspace } from "../features/echem/open";

export function TopBar() {
  const { setImportOpen, setPaletteOpen, setSettingsOpen, setTrendOpen } =
    useUiStore();
  const ecActive = useSelectionStore((s) => s.cexActive);

  return (
    <header
      className="blur-surface flex items-center gap-2 border-b border-[var(--divider)] bg-[var(--bg-sidebar)] px-3"
      style={{ height: "var(--topbar-h)" }}
    >
      <span className="text-[13px] font-semibold text-[var(--text-primary)]">
        {t.app.name}
      </span>
      <ProjectSwitcher />
      {/* 工作区切换:XRD 谱图与电化学数据是两块独立的区域,不靠页面里的返回键 */}
      <div className="flex flex-1 justify-center">
        <Segmented
          value={ecActive ? "ec" : "xrd"}
          onChange={(v) => (v === "ec" ? showEcWorkspace() : showXrdWorkspace())}
          options={[
            { value: "xrd", label: t.workspace.xrd },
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
