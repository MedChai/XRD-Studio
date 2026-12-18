/** 顶栏同步状态与并发冲突解决弹窗。 */

import * as Dialog from "@radix-ui/react-dialog";
import { AlertTriangle, RefreshCw, Settings } from "lucide-react";
import { useEffect } from "react";
import { Button } from "../../components/controls";
import { t } from "../../i18n";
import { useSyncStore, useUiStore } from "../../stores";

export function SyncStatusDialog() {
  const open = useUiStore((s) => s.syncModalOpen);
  const setOpen = useUiStore((s) => s.setSyncModalOpen);
  const setSettingsOpen = useUiStore((s) => s.setSettingsOpen);

  const syncState = useSyncStore((s) => s.syncState);
  const task = useSyncStore((s) => s.task);
  const conflicts = useSyncStore((s) => s.conflicts);
  const syncing = useSyncStore((s) => s.syncing);
  const refreshState = useSyncStore((s) => s.refreshState);
  const refreshConflicts = useSyncStore((s) => s.refreshConflicts);
  const startSync = useSyncStore((s) => s.startSync);
  const cancelSync = useSyncStore((s) => s.cancelSync);
  const resolveConflict = useSyncStore((s) => s.resolveConflict);

  useEffect(() => {
    if (open) {
      void refreshState();
      void refreshConflicts();
    }
  }, [open, refreshState, refreshConflicts]);

  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-black/25 backdrop-blur-[2px]" />
        <Dialog.Content className="fixed left-1/2 top-1/2 z-50 flex max-h-[70vh] w-[480px] -translate-x-1/2 -translate-y-1/2 flex-col gap-3 rounded-[var(--radius-dialog)] bg-[var(--bg-panel)] p-5 shadow-[var(--shadow-dialog)]">
          <Dialog.Title className="flex items-center gap-2 text-[17px] font-semibold">
            <RefreshCw size={16} className={syncing ? "animate-spin text-[var(--accent)]" : ""} />
            {t.sync.title}
          </Dialog.Title>

          {!syncState?.configured ? (
            <div className="flex flex-col items-start gap-3 rounded-[var(--radius-control)] bg-[var(--bg-elevated)] p-4 text-[13px] text-[var(--text-secondary)]">
              <span>{t.sync.notConfigured}</span>
              <Button
                kind="primary"
                onClick={() => {
                  setOpen(false);
                  setSettingsOpen(true, "Sync");
                }}
              >
                <Settings size={13} /> {t.sync.goConfigure}
              </Button>
            </div>
          ) : (
            <>
              <div className="flex flex-col gap-1 rounded-[var(--radius-control)] bg-[var(--bg-elevated)] px-3 py-2.5 text-[12px] text-[var(--text-secondary)]">
                <div>
                  协议：{syncState.protocol.toUpperCase()} ·{" "}
                  {syncState.lastSyncAt ? t.sync.lastSync(syncState.lastSyncAt) : t.sync.neverSynced}
                </div>
                <div>{t.sync.dirtyCount(syncState.dirtyCount)}</div>
                {syncing && task && (
                  <div className="mt-1 flex items-center justify-between text-[11px] text-[var(--accent)]">
                    <span>{task.phase}</span>
                    {task.total > 0 && (
                      <span className="tabular">
                        {task.done}/{task.total}
                      </span>
                    )}
                  </div>
                )}
              </div>

              {conflicts.length > 0 && (
                <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto">
                  <div className="flex items-center gap-1.5 text-[12px] font-medium text-[var(--danger)]">
                    <AlertTriangle size={14} />
                    {t.sync.conflictCount(conflicts.length)}
                  </div>
                  {conflicts.map((c) => (
                    <div
                      key={c.id}
                      className="flex flex-col gap-2 rounded-[var(--radius-control)] border border-[var(--divider)] bg-[var(--bg-elevated)] p-2.5 text-[12px]"
                    >
                      <div className="font-medium text-[var(--text-primary)]">{c.title}</div>
                      <div className="text-[11px] text-[var(--text-tertiary)]">
                        本机修改：{c.localUpdatedAt ?? "—"} · 远端修改：{c.remoteUpdatedAt ?? "—"}
                      </div>
                      <div className="flex justify-end gap-2">
                        <Button onClick={() => void resolveConflict(c.id, "local")}>
                          {t.sync.keepLocal}
                        </Button>
                        <Button kind="primary" onClick={() => void resolveConflict(c.id, "remote")}>
                          {t.sync.useRemote}
                        </Button>
                      </div>
                    </div>
                  ))}
                </div>
              )}

              <div className="flex items-center justify-between pt-1">
                <Button
                  kind="ghost"
                  onClick={() => {
                    setOpen(false);
                    setSettingsOpen(true, "Sync");
                  }}
                >
                  <Settings size={13} /> 同步设置
                </Button>
                <div className="flex gap-2">
                  {syncing ? (
                    <Button kind="ghost" onClick={() => void cancelSync()}>
                      取消
                    </Button>
                  ) : (
                    <>
                      <Button kind="ghost" onClick={() => void startSync(false, { fullResync: true })}>
                        {t.sync.fullResync}
                      </Button>
                      <Button kind="primary" onClick={() => void startSync(false)}>
                        <RefreshCw size={13} /> {t.sync.syncNow}
                      </Button>
                    </>
                  )}
                </div>
              </div>
            </>
          )}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
