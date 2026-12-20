/** 控件库:全部走设计 token,禁止硬编码色值(§6)。 */

import * as ToggleGroup from "@radix-ui/react-toggle-group";
import { forwardRef, useState, type ButtonHTMLAttributes, type ReactNode } from "react";
import { cn } from "./cn";

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  kind?: "primary" | "secondary" | "ghost" | "danger";
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { children, kind = "secondary", className, type = "button", ...rest },
  ref,
) {
  const base =
    "tr inline-flex h-7 items-center gap-1.5 rounded-[var(--radius-button)] px-3 text-[13px] font-medium disabled:opacity-40";
  const kinds = {
    primary: "bg-[var(--accent)] text-white hover:opacity-90",
    secondary:
      "bg-[var(--bg-elevated)] text-[var(--text-primary)] border border-[var(--divider)] hover:bg-[var(--hover)]",
    ghost: "text-[var(--text-secondary)] hover:bg-[var(--hover)] hover:text-[var(--text-primary)]",
    danger: "bg-[var(--danger)] text-white hover:opacity-90",
  };
  return (
    <button ref={ref} type={type} className={cn(base, kinds[kind], className)} {...rest}>
      {children}
    </button>
  );
});

export interface IconButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  active?: boolean;
}

export const IconButton = forwardRef<HTMLButtonElement, IconButtonProps>(function IconButton(
  { children, active, className, type = "button", ...rest },
  ref,
) {
  return (
    <button
      ref={ref}
      type={type}
      className={cn(
        "tr flex h-7 w-7 items-center justify-center rounded-[var(--radius-control)] text-[var(--text-secondary)] hover:bg-[var(--hover)] hover:text-[var(--text-primary)]",
        active && "bg-[var(--selected)] text-[var(--accent)]",
        className,
      )}
      {...rest}
    >
      {children}
    </button>
  );
});

/** Section 标题:14/600(§6.2) */
export function SectionHeader({
  children,
  right,
}: {
  children: ReactNode;
  right?: ReactNode;
}) {
  return (
    <div className="flex h-8 items-center justify-between px-3">
      <span className="text-[11px] font-semibold uppercase tracking-wide text-[var(--text-tertiary)]">
        {children}
      </span>
      {right}
    </div>
  );
}

export function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex h-8 items-center justify-between px-3">
      <span className="text-[13px] text-[var(--text-secondary)]">{label}</span>
      {children}
    </div>
  );
}

/** 开关行:标题右侧带 ● 指示(§29 UI 草图) */
export function SwitchRow({
  label,
  checked,
  onChange,
}: {
  label: string;
  checked: boolean;
  onChange: (v: boolean) => void;
}) {
  return (
    <button
      className="tr flex h-9 w-full items-center justify-between px-3 text-[13px] font-medium text-[var(--text-primary)] hover:bg-[var(--hover)]"
      onClick={() => onChange(!checked)}
    >
      {label}
      <span
        className={cn(
          "relative h-4.5 w-8 rounded-full transition-colors duration-150",
          checked ? "bg-[var(--accent)]" : "bg-[var(--divider)]",
        )}
      >
        <span
          className={cn(
            "absolute top-0.5 h-3.5 w-3.5 rounded-full bg-white shadow transition-transform duration-150",
            checked ? "translate-x-4" : "translate-x-0.5",
          )}
        />
      </span>
    </button>
  );
}

export function Segmented<T extends string>({
  options,
  value,
  onChange,
}: {
  options: { value: T; label: string }[];
  value: T;
  onChange: (v: T) => void;
}) {
  return (
    <ToggleGroup.Root
      type="single"
      value={value}
      onValueChange={(v) => v && onChange(v as T)}
      className="inline-flex shrink-0 rounded-[var(--radius-control)] border border-[var(--divider)] bg-[var(--bg-elevated)] p-0.5"
    >
      {options.map((o) => (
        <ToggleGroup.Item
          key={o.value}
          value={o.value}
          className={cn(
            "tr shrink-0 whitespace-nowrap rounded-[4px] px-2.5 py-0.5 text-[12px] text-[var(--text-secondary)] data-[state=on]:bg-[var(--bg-panel)] data-[state=on]:text-[var(--text-primary)] data-[state=on]:shadow-sm",
          )}
        >
          {o.label}
        </ToggleGroup.Item>
      ))}
    </ToggleGroup.Root>
  );
}

export function NumberField({
  value,
  onChange,
  suffix,
  width = 64,
  min,
  max,
}: {
  value: number;
  onChange: (v: number) => void;
  suffix?: string;
  width?: number;
  min?: number;
  max?: number;
}) {
  // 草稿态:受控 value 直接绑数字时,清空输入会被 Number("")===0 立刻
  // 打回 0,用户没法删掉旧值重输(症状是"输入框改不动")
  const [draft, setDraft] = useState<string | null>(null);
  const commit = (raw: string) => {
    const v = Number(raw);
    if (raw.trim() !== "" && Number.isFinite(v)) {
      let out = v;
      if (min != null && out < min) out = min;
      if (max != null && out > max) out = max;
      onChange(out);
    }
    setDraft(null);
  };
  return (
    <span className="inline-flex items-center gap-1">
      <input
        type="number"
        value={draft ?? String(value)}
        min={min}
        max={max}
        onChange={(e) => {
          setDraft(e.target.value);
          const v = Number(e.target.value);
          if (e.target.value !== "" && Number.isFinite(v)) onChange(v);
        }}
        onBlur={(e) => commit(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") commit((e.target as HTMLInputElement).value);
        }}
        className="tabular rounded-[var(--radius-input)] border border-[var(--divider)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-right text-[12px] focus:border-[var(--accent)] focus:outline-none"
        style={{ width }}
      />
      {suffix && <span className="text-[11px] text-[var(--text-tertiary)]">{suffix}</span>}
    </span>
  );
}
