import * as Dialog from "@radix-ui/react-dialog";
import { ArrowRight, Download, LoaderCircle } from "lucide-react";
import { Button } from "../../components/controls";
import { t } from "../../i18n";
import { useSyncStore } from "../../stores";
import { formatBytes } from "./updatePolicy";
import { useUpdateStore } from "./updateStore";

export function UpdateDialog() {
  const {
    dialogOpen, setDialogOpen, status, currentVersion, available, progress, error,
    checkForUpdates, downloadAndInstall, skipCurrentAvailable, openManualDownload,
  } = useUpdateStore();
  const syncing = useSyncStore((s) => s.syncing);
  const busy = status === "downloading" || status === "installing";
  const published = available?.date ? Date.parse(available.date) : NaN;
  const percent = progress?.total ? Math.min(100, (progress.downloaded / progress.total) * 100) : null;
  const u = t.update;
  return (
    <Dialog.Root open={dialogOpen} onOpenChange={setDialogOpen}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-[60] bg-black/25 backdrop-blur-[2px]" />
        <Dialog.Content
          className="fixed left-1/2 top-1/2 z-[61] flex max-h-[85vh] w-[min(500px,92vw)] -translate-x-1/2 -translate-y-1/2 flex-col gap-4 overflow-auto rounded-[var(--radius-dialog)] bg-[var(--bg-panel)] p-5 shadow-[var(--shadow-dialog)]"
          onEscapeKeyDown={(e) => { if (busy) e.preventDefault(); }}
          onInteractOutside={(e) => { if (busy) e.preventDefault(); }}
        >
          <div>
            <Dialog.Title className="text-[17px] font-semibold">{u.title}</Dialog.Title>
            <Dialog.Description aria-live="polite" className="mt-1 flex items-center gap-2 text-[13px] text-[var(--text-secondary)]">
              {(busy || status === "checking") && <LoaderCircle size={14} className="animate-spin" />}
              {u.status[status]}
            </Dialog.Description>
          </div>
          <div className="flex items-center gap-2 text-[14px] tabular-nums">
            V{currentVersion}
            {available && status !== "checking" && (
              <>
                <ArrowRight size={15} />
                <strong className="text-[var(--accent)]">V{available.version}</strong>
                {Number.isFinite(published) && (
                  <span className="ml-auto text-[12px] text-[var(--text-tertiary)]">
                    {u.published(new Date(published).toLocaleDateString())}
                  </span>
                )}
              </>
            )}
          </div>
          {available?.body && status !== "checking" && (
            <section className="max-h-[34vh] shrink-0 overflow-y-auto rounded-[var(--radius-control)] bg-[var(--bg-sidebar)] p-3 text-[13px] leading-6">
              <h4 className="font-medium">{u.notes}</h4>
              <div className="whitespace-pre-wrap break-words text-[var(--text-secondary)]">{available.body}</div>
            </section>
          )}
          {progress && busy && (
            <div className="text-[12px] tabular-nums">
              <progress aria-label={u.status.downloading} max={100} value={percent ?? undefined} className="h-2 w-full accent-[var(--accent)]" />
              <div className="mt-1 flex justify-between">
                <span>{formatBytes(progress.downloaded)}{progress.total ? ` / ${formatBytes(progress.total)}` : ""}</span>
                {percent != null && <span>{percent.toFixed(1)}%</span>}
              </div>
            </div>
          )}
          {error && <div role="alert" className="break-words rounded-[var(--radius-control)] border border-[var(--danger)] p-3 text-[13px] text-[var(--danger)]">{error}</div>}
          {syncing && status === "available" && <p role="status" className="text-[13px] text-[var(--danger)]">{u.syncing}</p>}
          {(busy || status === "available") && <p className="text-[12px] text-[var(--text-secondary)]">{u.restart}</p>}
          {!busy && (
            <div className="flex flex-wrap items-center justify-end gap-2">
              {status === "available" ? (
                <>
                  <Button kind="ghost" className="mr-auto" onClick={skipCurrentAvailable}>{u.skip}</Button>
                  <Button onClick={() => setDialogOpen(false)}>{u.later}</Button>
                  <Button kind="primary" onClick={downloadAndInstall}><Download size={14} />{u.install}</Button>
                </>
              ) : (
                <>
                  {status === "error" && <Button kind="ghost" className="mr-auto" onClick={openManualDownload}>{u.download}</Button>}
                  <Button onClick={() => setDialogOpen(false)}>{u.close}</Button>
                  {status === "error" && <Button kind="primary" onClick={() => void checkForUpdates()}>{u.retry}</Button>}
                </>
              )}
            </div>
          )}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
