/** 通用毛玻璃胶囊组件底座：供收件箱全浮空工具岛、底部样品灵动岛、性能总览/XRD 多选岛复用。 */

import { forwardRef, type ButtonHTMLAttributes, type HTMLAttributes } from "react";
import { cn } from "./cn";

export type CapsuleTone = "glass" | "dark" | "success";
export type CapsuleSize = "sm" | "md";

const TONE_SURFACE: Record<CapsuleTone, string> = {
  glass: "capsule-glass text-[var(--text-primary)]",
  dark: "capsule-glass-dark",
  success: "capsule-glass-success",
};

const TONE_FOCUS: Record<CapsuleTone, string> = {
  glass:
    "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]",
  dark:
    "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/85",
  success:
    "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#a7f3d0]",
};

const ISLAND_SIZE: Record<CapsuleSize, string> = {
  sm: "min-h-[30px] gap-1 px-1.5 py-0.5 text-[12px]",
  md: "min-h-[38px] gap-1.5 px-2.5 py-1 text-[12.5px]",
};

export interface CapsuleIslandProps extends HTMLAttributes<HTMLDivElement> {
  tone?: CapsuleTone;
  size?: CapsuleSize;
  interactive?: boolean;
}

export const CapsuleIsland = forwardRef<HTMLDivElement, CapsuleIslandProps>(function CapsuleIsland(
  { tone = "glass", size = "md", interactive = false, className, ...rest },
  ref,
) {
  return (
    <div
      ref={ref}
      data-capsule-tone={tone}
      data-capsule-size={size}
      className={cn(
        "capsule-transition inline-flex max-w-full items-center rounded-full",
        TONE_SURFACE[tone],
        ISLAND_SIZE[size],
        interactive && "cursor-pointer select-none",
        interactive &&
          (tone === "glass"
            ? "hover:brightness-[0.985] active:scale-[0.99]"
            : "hover:brightness-[1.06] active:scale-[0.99]"),
        interactive && TONE_FOCUS[tone],
        className,
      )}
      {...rest}
    />
  );
});

export interface CapsuleDividerProps extends HTMLAttributes<HTMLSpanElement> {
  tone?: CapsuleTone;
}

export function CapsuleDivider({ tone = "glass", className, ...rest }: CapsuleDividerProps) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        "h-4 w-px shrink-0",
        tone === "glass" ? "bg-[var(--divider)]" : "bg-white/20",
        className,
      )}
      {...rest}
    />
  );
}

export interface CapsuleSegmentProps extends HTMLAttributes<HTMLDivElement> {
  tone?: CapsuleTone;
}

export const CapsuleSegment = forwardRef<HTMLDivElement, CapsuleSegmentProps>(
  function CapsuleSegment({ tone = "glass", className, ...rest }, ref) {
    return (
      <div
        ref={ref}
        data-capsule-segment={tone}
        className={cn(
          "inline-flex shrink-0 items-center gap-0.5 rounded-full p-0.5",
          tone === "glass" ? "bg-[var(--hover)]" : "bg-white/12",
          className,
        )}
        {...rest}
      />
    );
  },
);

export interface CapsuleButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  tone?: CapsuleTone;
  size?: CapsuleSize;
  active?: boolean;
  accent?: boolean;
  primary?: boolean;
  circle?: boolean;
}

export const CapsuleButton = forwardRef<HTMLButtonElement, CapsuleButtonProps>(
  function CapsuleButton(
    {
      tone = "glass",
      size = "sm",
      active,
      accent = false,
      primary = false,
      circle = false,
      type = "button",
      className,
      ...rest
    },
    ref,
  ) {
    const ariaPressed = active !== undefined ? active : rest["aria-pressed"];

    const sizeClass = circle
      ? size === "md"
        ? "h-8 w-8 justify-center p-0"
        : "h-7 w-7 justify-center p-0"
      : size === "md"
        ? "h-8 gap-1.5 px-3 text-[12.5px]"
        : "h-7 gap-1 px-2.5 text-[12px]";

    let variantClass: string;
    if (tone === "dark") {
      if (primary) {
        variantClass = "bg-white text-[#141519] hover:bg-white/92 font-medium shadow-xs";
      } else if (accent) {
        variantClass = "bg-[#0a84ff]/30 text-[#93c5fd] hover:bg-[#0a84ff]/42 font-medium";
      } else if (active) {
        variantClass = "bg-white/22 text-white font-medium";
      } else {
        variantClass = "text-white/82 hover:bg-white/14 hover:text-white";
      }
    } else if (tone === "success") {
      if (primary) {
        variantClass = "bg-white text-[#064e3b] hover:bg-white/92 font-medium shadow-xs";
      } else if (accent) {
        variantClass = "bg-emerald-300/24 text-[#ecfdf5] hover:bg-emerald-300/34 font-medium";
      } else if (active) {
        variantClass = "bg-white/22 text-[#ecfdf5] font-medium";
      } else {
        variantClass = "text-[#ecfdf5]/85 hover:bg-white/14 hover:text-white";
      }
    } else {
      if (primary) {
        variantClass = "bg-[var(--accent)] text-white hover:opacity-92 font-medium shadow-xs";
      } else if (accent) {
        variantClass =
          "bg-[var(--selected)] text-[var(--accent)] hover:bg-[color-mix(in_srgb,var(--accent)_18%,transparent)] font-medium";
      } else if (active) {
        variantClass =
          "bg-[var(--bg-panel)] text-[var(--text-primary)] shadow-[0_1px_2px_rgba(0,0,0,0.08)] font-medium";
      } else {
        variantClass =
          "text-[var(--text-secondary)] hover:bg-[var(--hover)] hover:text-[var(--text-primary)]";
      }
    }

    return (
      <button
        ref={ref}
        type={type}
        aria-pressed={ariaPressed}
        data-capsule-btn-tone={tone}
        data-active={active ? "true" : undefined}
        className={cn(
          "capsule-transition inline-flex shrink-0 items-center whitespace-nowrap rounded-full select-none disabled:pointer-events-none disabled:opacity-45",
          sizeClass,
          variantClass,
          TONE_FOCUS[tone],
          className,
        )}
        {...rest}
      />
    );
  },
);
