/** 局部悬浮胶囊锚点容器：外层点击穿透，内层可交互，并按需上报高度避免遮挡末行内容。 */

import { useEffect, useRef, type HTMLAttributes, type ReactNode } from "react";
import { cn } from "./cn";

export type FloatingDockPosition = "top" | "bottom";
export type FloatingDockAlign = "center" | "between" | "left" | "right";

const ALIGN_CLASS: Record<FloatingDockAlign, string> = {
  center: "justify-center",
  between: "justify-between",
  left: "justify-start",
  right: "justify-end",
};

export interface FloatingCapsuleDockProps
  extends Omit<HTMLAttributes<HTMLDivElement>, "children"> {
  position?: FloatingDockPosition;
  align?: FloatingDockAlign;
  offsetPx?: number;
  zIndex?: number;
  open?: boolean;
  safeInsetClassName?: string;
  innerClassName?: string;
  /** 仅通过 ResizeObserver 上报岛体整数高度；宿主不得据此反向改变岛体宽度，防止死循环。 */
  onMeasureHeight?: (height: number) => void;
  children: ReactNode;
}

export function FloatingCapsuleDock({
  position = "bottom",
  align = "center",
  offsetPx = 12,
  zIndex = 30,
  open = true,
  safeInsetClassName = "px-3",
  innerClassName,
  onMeasureHeight,
  className,
  style,
  children,
  ...rest
}: FloatingCapsuleDockProps) {
  const innerRef = useRef<HTMLDivElement | null>(null);
  const lastHeightRef = useRef<number>(-1);
  const onMeasureRef = useRef(onMeasureHeight);
  onMeasureRef.current = onMeasureHeight;

  useEffect(() => {
    const notify = (nextHeight: number) => {
      if (lastHeightRef.current === nextHeight) return;
      lastHeightRef.current = nextHeight;
      onMeasureRef.current?.(nextHeight);
    };

    if (!open) {
      notify(0);
      return;
    }

    const el = innerRef.current;
    if (!el || !onMeasureRef.current) return;

    const readHeight = (entry?: ResizeObserverEntry) => {
      const boxHeight =
        entry?.borderBoxSize && entry.borderBoxSize.length > 0
          ? entry.borderBoxSize[0].blockSize
          : el.getBoundingClientRect().height;
      return Math.max(0, Math.ceil(boxHeight));
    };

    notify(readHeight());

    if (typeof ResizeObserver === "undefined") {
      return () => notify(0);
    }

    const observer = new ResizeObserver((entries) => {
      notify(readHeight(entries[0]));
    });
    observer.observe(el);

    return () => {
      observer.disconnect();
      notify(0);
    };
  }, [open]);

  if (!open) return null;

  return (
    <div
      data-floating-dock={position}
      data-floating-dock-align={align}
      className={cn(
        "pointer-events-none absolute inset-x-0 flex items-center",
        position === "top" ? "top-0" : "bottom-0",
        ALIGN_CLASS[align],
        safeInsetClassName,
        className,
      )}
      style={{
        ...(position === "top" ? { top: offsetPx } : { bottom: offsetPx }),
        zIndex,
        ...style,
      }}
      {...rest}
    >
      <div
        ref={innerRef}
        data-floating-dock-inner="true"
        className={cn(
          "pointer-events-auto max-w-full",
          position === "top" ? "capsule-dock-enter-top" : "capsule-dock-enter-bottom",
          innerClassName,
        )}
      >
        {children}
      </div>
    </div>
  );
}
