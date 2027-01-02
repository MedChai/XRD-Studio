/** 唯一统一导出入口（L1 主顶栏右上角 `导出 ▾` 液态玻璃下拉菜单）。
 *
 *  将原先散落各处的 5 个导出入口收口为四组清晰路径：
 *  1. 快速存当前图（PNG / SVG）；
 *  2. 导出 Origin 3 行表头宽表 CSV；
 *  3. 打开出版级排版工作台（300/600 dpi PublicationDialog）；
 *  4. 导出完整溯源 CSV / 原始多级数据表。
 */

import * as Popover from "@radix-ui/react-popover";
import {
  ChevronDown,
  Database,
  Download,
  FileImage,
  FileSpreadsheet,
  FileText,
  Printer,
} from "lucide-react";
import { cn } from "../../components/cn";

export interface EcExportCapabilities {
  canQuickImage?: boolean;
  onQuickPng?: () => void;
  onQuickSvg?: () => void;
  canOriginCsv?: boolean;
  originLabel?: string;
  onOriginCsv?: () => void;
  canPublication?: boolean;
  onPublication?: () => void;
  canTraceCsv?: boolean;
  traceLabel?: string;
  onTraceCsv?: () => void;
  canExtraTable?: boolean;
  extraTableLabel?: string;
  onExtraTable?: () => void;
  canRawExport?: boolean;
  rawLabel?: string;
  onRawExport?: () => void;
}

export function EcUnifiedExportMenu({
  capabilities,
  disabled = false,
}: {
  capabilities: EcExportCapabilities;
  disabled?: boolean;
}) {
  const itemCls =
    "tr flex w-full items-center gap-2 rounded-[var(--radius-input)] px-2.5 py-1.5 text-left text-[12px] text-[var(--text-primary)] hover:bg-[var(--hover)] disabled:cursor-not-allowed disabled:opacity-40";
  const secCls = "px-2.5 pb-0.5 pt-1.5 text-[11px] font-medium text-[var(--text-tertiary)]";

  return (
    <Popover.Root>
      <Popover.Trigger asChild>
        <button
          type="button"
          disabled={disabled}
          aria-label="统一导出菜单"
          className={cn(
            "tr inline-flex h-7 shrink-0 items-center gap-1 rounded-[var(--radius-button)] bg-[var(--accent)] px-2.5 text-[12px] font-medium text-white hover:opacity-90 disabled:opacity-45",
          )}
        >
          <Download size={13} />
          <span>导出</span>
          <ChevronDown size={12} />
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          align="end"
          sideOffset={6}
          collisionPadding={10}
          className="capsule-popover z-50 w-64 p-1.5"
        >
          <div className={secCls}>快速存图（当前视口）</div>
          <Popover.Close asChild>
            <button
              type="button"
              disabled={!capabilities.canQuickImage || !capabilities.onQuickPng}
              onClick={() => capabilities.onQuickPng?.()}
              className={itemCls}
            >
              <FileImage size={13} className="shrink-0 text-[var(--text-secondary)]" />
              <span className="flex-1">保存高清 PNG</span>
              <span className="text-[11px] text-[var(--text-tertiary)]">300 dpi</span>
            </button>
          </Popover.Close>
          <Popover.Close asChild>
            <button
              type="button"
              disabled={!capabilities.canQuickImage || !capabilities.onQuickSvg}
              onClick={() => capabilities.onQuickSvg?.()}
              className={itemCls}
            >
              <FileImage size={13} className="shrink-0 text-[var(--text-secondary)]" />
              <span className="flex-1">保存矢量 SVG</span>
              <span className="text-[11px] text-[var(--text-tertiary)]">可入 AI</span>
            </button>
          </Popover.Close>

          <div className="my-1 h-px bg-[var(--divider)]" />
          <div className={secCls}>科研绘图与出版</div>
          <Popover.Close asChild>
            <button
              type="button"
              disabled={!capabilities.canOriginCsv || !capabilities.onOriginCsv}
              onClick={() => capabilities.onOriginCsv?.()}
              className={itemCls}
            >
              <FileSpreadsheet size={13} className="shrink-0 text-[var(--accent)]" />
              <span className="flex-1">{capabilities.originLabel || "导出 Origin 宽表 CSV"}</span>
              <span className="text-[11px] text-[var(--text-tertiary)]">3 行表头</span>
            </button>
          </Popover.Close>
          <Popover.Close asChild>
            <button
              type="button"
              disabled={!capabilities.canPublication || !capabilities.onPublication}
              onClick={() => capabilities.onPublication?.()}
              className={itemCls}
            >
              <Printer size={13} className="shrink-0 text-[var(--accent)]" />
              <span className="flex-1">出版级排版工作台…</span>
              <span className="text-[11px] text-[var(--text-tertiary)]">300/600</span>
            </button>
          </Popover.Close>

          {(capabilities.onTraceCsv || capabilities.onExtraTable || capabilities.onRawExport) && (
            <>
              <div className="my-1 h-px bg-[var(--divider)]" />
              <div className={secCls}>完整溯源与原始数据</div>
              {capabilities.onTraceCsv && (
                <Popover.Close asChild>
                  <button
                    type="button"
                    disabled={!capabilities.canTraceCsv}
                    onClick={() => capabilities.onTraceCsv?.()}
                    className={itemCls}
                  >
                    <FileText size={13} className="shrink-0 text-[var(--text-secondary)]" />
                    <span className="flex-1">{capabilities.traceLabel || "导出完整溯源 CSV"}</span>
                  </button>
                </Popover.Close>
              )}
              {capabilities.onExtraTable && (
                <Popover.Close asChild>
                  <button
                    type="button"
                    disabled={!capabilities.canExtraTable}
                    onClick={() => capabilities.onExtraTable?.()}
                    className={itemCls}
                  >
                    <FileText size={13} className="shrink-0 text-[var(--text-secondary)]" />
                    <span className="flex-1">{capabilities.extraTableLabel || "导出峰表 / 明细 CSV"}</span>
                  </button>
                </Popover.Close>
              )}
              {capabilities.onRawExport && (
                <Popover.Close asChild>
                  <button
                    type="button"
                    disabled={!capabilities.canRawExport}
                    onClick={() => capabilities.onRawExport?.()}
                    className={itemCls}
                  >
                    <Database size={13} className="shrink-0 text-[var(--text-secondary)]" />
                    <span className="flex-1">{capabilities.rawLabel || "导出蓝电原始多级表…"}</span>
                    <span className="text-[11px] text-[var(--text-tertiary)]">.xlsx/csv</span>
                  </button>
                </Popover.Close>
              )}
            </>
          )}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
