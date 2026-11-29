import * as Dialog from "@radix-ui/react-dialog";
import { useState, type ReactNode } from "react";
import { X } from "lucide-react";
import { Button } from "../../../components/controls";
import { useUiStore } from "../../../stores";
import {
  CEX_COLUMNS, CEX_LEVELS, cexCommand, errorText,
  type CexDocument, type CexFormat, type CexLevel,
} from "./model";

export function CexDialog({
  title, description, onClose, children, busy,
}: {
  title: string; description: string; onClose: () => void; children: ReactNode; busy?: boolean;
}) {
  return (
    <Dialog.Root open onOpenChange={(open) => { if (!open && !busy) onClose(); }}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-black/25 backdrop-blur-[2px]" />
        <Dialog.Content
          className="fixed left-1/2 top-1/2 z-50 max-h-[85vh] w-[min(94vw,34rem)] -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-[var(--radius-dialog)] border border-[var(--divider)] bg-[var(--bg-elevated)] p-5 shadow-[var(--shadow-dialog)]"
        >
          <div className="flex items-start justify-between gap-4">
            <div>
              <Dialog.Title className="text-[16px] font-semibold text-[var(--text-primary)]">{title}</Dialog.Title>
              <Dialog.Description className="mt-1 break-all text-[12px] text-[var(--text-secondary)]">{description}</Dialog.Description>
            </div>
            <Dialog.Close
              disabled={busy} aria-label="关闭"
              className="rounded-[var(--radius-control)] p-1 text-[var(--text-secondary)] hover:bg-[var(--hover)]"
            >
              <X size={16} />
            </Dialog.Close>
          </div>
          {children}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

export function CexExportDialog({ doc, cycles: initialCycles, onClose }: {
  doc: CexDocument; cycles: string; onClose: () => void;
}) {
  const [level, setLevel] = useState<CexLevel>(doc.counts.cycles ? "cycles" : "records");
  const [format, setFormat] = useState<CexFormat>("xlsx");
  const [cycles, setCycles] = useState(initialCycles);
  const [excluded, setExcluded] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const fields = CEX_COLUMNS[level];
  const columns = fields.map((field) => field.key).filter((key) => !excluded.has(key));

  async function submit() {
    setBusy(true);
    setError("");
    try {
      const { save } = await import("@tauri-apps/plugin-dialog");
      const path = await save({
        title: "导出蓝电" + CEX_LEVELS[level] + "数据",
        defaultPath: doc.filename.replace(/\.cex$/i, "") + "-" + CEX_LEVELS[level] + "." + format,
        filters: [{ name: format.toUpperCase(), extensions: [format] }],
      });
      if (!path) return;
      const result = await cexCommand<{ rows: number; path: string }>("export", {
        id: doc.id, level, cycles, columns, format, path,
      });
      useUiStore.getState().showToast("success", "已导出 " + result.rows.toLocaleString() + " 行：" + result.path);
      onClose();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <CexDialog title="导出蓝电数据" description={doc.filename} {...{ onClose, busy }}>
      <div className="my-4 grid grid-cols-2 gap-3">
        <label className="flex flex-col gap-1 text-[12px]">
          数据层级
          <select
            className="cex-input" value={level} disabled={busy}
            onChange={(event) => {
              setLevel(event.target.value as CexLevel);
              setExcluded(new Set());
            }}
          >
            {Object.entries(CEX_LEVELS).map(([key, name]) => <option key={key} value={key}>{name}</option>)}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-[12px]">
          文件格式
          <select
            className="cex-input" value={format} disabled={busy}
            onChange={(event) => setFormat(event.target.value as CexFormat)}
          >
            <option value="xlsx">Excel (.xlsx)</option>
            <option value="csv">CSV</option>
            <option value="txt">TXT（制表符分隔）</option>
          </select>
        </label>
        {doc.counts.cycles > 0 && (
          <label className="col-span-2 flex flex-col gap-1 text-[12px]">
            循环范围
            <input
              className="cex-input" placeholder="留空为全部，可输入 1-20s5 或 r2"
              value={cycles} disabled={busy} onChange={(event) => setCycles(event.target.value)}
            />
          </label>
        )}
      </div>
      <fieldset className="grid grid-cols-2 gap-2 rounded-[var(--radius-panel)] border border-[var(--divider)] p-3 text-[12px]" disabled={busy}>
        <legend className="px-1">导出列</legend>
        {fields.map((field) => (
          <label key={field.key} className="flex items-center gap-2">
            <input type="checkbox" checked={!excluded.has(field.key)} onChange={(event) => {
              const next = new Set(excluded);
              if (event.target.checked) next.delete(field.key);
              else next.add(field.key);
              setExcluded(next);
            }} />
            {field.label}
          </label>
        ))}
      </fieldset>
      {error && <p role="alert" className="mt-3 text-[12px] text-[var(--danger)]">{error}</p>}
      <div className="mt-4 flex justify-end gap-2">
        <Button kind="ghost" disabled={busy} onClick={onClose}>取消</Button>
        <Button kind="primary" disabled={busy || !columns.length || !doc.counts[level]}
          onClick={() => void submit()}>{busy ? "正在导出…" : "保存文件"}</Button>
      </div>
    </CexDialog>
  );
}

export function CexInfoDialog({ doc, onClose }: { doc: CexDocument; onClose: () => void }) {
  const info = [
    ["通道", doc.channel], ["电池条码", doc.barcode], ["电池批号", doc.batch],
    ["活性物质", doc.massMg == null ? "—" : Number(doc.massMg.toFixed(4)) + " mg"],
    ["启动时间", doc.startTime], ["结束时间", doc.endTime], ["通道备注", doc.note],
  ];
  return (
    <CexDialog title="工作信息" description={doc.filename} onClose={onClose}>
      <dl className="my-4 grid grid-cols-[auto_1fr] gap-x-5 gap-y-2 text-[12px]">
        {info.map(([label, value]) => (
          <div key={label} className="contents">
            <dt className="text-[var(--text-secondary)]">{label}</dt>
            <dd className="whitespace-pre-wrap break-all">{value || "—"}</dd>
          </div>
        ))}
      </dl>
      <h3 className="text-[12px] font-semibold">测试工艺</h3>
      {doc.programs.length ? (
        <ol className="mt-2 space-y-1 text-[12px]">
          {doc.programs.map((program, index) => (
            <li key={index} className="flex flex-wrap justify-between gap-1 rounded-[var(--radius-input)] bg-[var(--bg-panel)] px-3 py-2">
              <span>{program.name || "工艺 " + (index + 1)}</span>
              <span className="text-[var(--text-secondary)]">{program.startTime}</span>
            </li>
          ))}
        </ol>
      ) : <div className="mt-2 text-[12px] text-[var(--text-secondary)]">—</div>}
    </CexDialog>
  );
}
