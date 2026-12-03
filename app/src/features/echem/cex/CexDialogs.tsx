import * as Dialog from "@radix-ui/react-dialog";
import { useState, type ReactNode } from "react";
import { X } from "lucide-react";
import { Button } from "../../../components/controls";
import { useUiStore } from "../../../stores";
import {
  CEX_COLUMNS, CEX_LEVELS, cexCommand, errorText,
  type CexDocument, type CexFormat, type CexLevel,
} from "./model";
import { useCexSession } from "./session";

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

export function CexInfoDialog({
  doc, onClose, onEditMass,
}: {
  doc: CexDocument; onClose: () => void; onEditMass?: () => void;
}) {
  const info: [string, string, boolean?][] = [
    ["通道", doc.channel], ["电池条码", doc.barcode], ["电池批号", doc.batch],
    ["活性物质", doc.massMg == null ? "—" : Number(doc.massMg.toFixed(4)) + " mg", true],
    ["启动时间", doc.startTime], ["结束时间", doc.endTime], ["通道备注", doc.note],
  ];
  return (
    <CexDialog title="工作信息" description={doc.filename} onClose={onClose}>
      <dl className="my-4 grid grid-cols-[auto_1fr] gap-x-5 gap-y-2 text-[12px]">
        {info.map(([label, value, editableMass]) => (
          <div key={label} className="contents">
            <dt className="text-[var(--text-secondary)]">{label}</dt>
            <dd className="flex flex-wrap items-center gap-2 whitespace-pre-wrap break-all">
              <span>{value || "—"}</span>
              {editableMass && onEditMass && (
                <button
                  type="button"
                  className="text-[var(--accent)] hover:underline"
                  onClick={onEditMass}
                >
                  修改
                </button>
              )}
            </dd>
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

export function CexMassDialog({ doc, onClose }: { doc: CexDocument; onClose: () => void }) {
  const [value, setValue] = useState(doc.massMg != null ? String(Number(doc.massMg.toFixed(6))) : "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const parsed = Number(value.trim());
  const valid = value.trim() !== "" && Number.isFinite(parsed) && parsed > 0;

  async function save(massMg: number | null) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const updated = await cexCommand<CexDocument>("set_mass", { id: doc.id, massMg });
      useCexSession.getState().update(updated);
      useUiStore.getState().showToast(
        "success",
        updated.massMg != null
          ? `已保存活性物质质量 ${Number(updated.massMg.toFixed(4))} mg 到 ${updated.filename}`
          : `已清除 ${updated.filename} 中的活性物质质量`,
      );
      onClose();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <CexDialog title="修改活性物质质量" description={doc.path} onClose={onClose} busy={busy}>
      <div className="mt-4 flex flex-col gap-1.5 text-[12px]">
        <label htmlFor="cex-mass-input" className="text-[var(--text-secondary)]">
          活性物质质量 (mg)
        </label>
        <div className="flex items-center gap-2">
          <input
            id="cex-mass-input"
            autoFocus
            type="number"
            min="0"
            step="any"
            placeholder="例如 1.8"
            className="cex-input min-w-0 flex-1 tabular-nums"
            value={value}
            disabled={busy}
            onChange={(event) => setValue(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.nativeEvent.isComposing && valid) {
                void save(parsed);
              }
            }}
          />
          <span aria-hidden="true" className="shrink-0 text-[var(--text-secondary)]">mg</span>
        </div>
        <p className="text-[11px] text-[var(--text-secondary)]">
          保存后将直接写入当前 .cex 文件头并刷新比容量曲线与数据表。
        </p>
        {error && <p role="alert" className="mt-1 break-all text-[var(--danger)]">{error}</p>}
      </div>
      <div className="mt-5 flex flex-wrap justify-end gap-2">
        <Button kind="ghost" disabled={busy} onClick={onClose}>取消</Button>
        {doc.massMg != null && (
          <Button kind="secondary" disabled={busy} onClick={() => void save(null)}>
            清空质量
          </Button>
        )}
        <Button kind="primary" disabled={busy || !valid} onClick={() => void save(parsed)}>
          {busy ? "正在保存…" : "保存到当前文件"}
        </Button>
      </div>
    </CexDialog>
  );
}
