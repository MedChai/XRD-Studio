import { useSyncExternalStore } from "react";

function subscribeTheme(listener: () => void) {
  const observer = new MutationObserver(listener);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
  return () => observer.disconnect();
}

function currentTheme() {
  return document.documentElement.dataset.theme;
}

/** 在 CSS 变量实际切换之后更新图表，也覆盖跟随系统模式。 */
export function useChartTheme() {
  return useSyncExternalStore(subscribeTheme, currentTheme);
}

/** 隐藏期间首次收到数据时容器不可测量，先建最小画布，显示时再按实际尺寸 resize。 */
export function chartInitOptions(node: HTMLElement) {
  return {
    renderer: "canvas" as const,
    ...(!node.clientWidth || !node.clientHeight ? { width: 1, height: 1 } : {}),
  };
}

/** 隐藏时保留上次有效尺寸。恢复到相同尺寸时不触发重绘或重置缩放。 */
export function chartResizeObserver(resize: (width: number, height: number) => void) {
  let previousWidth = 0;
  let previousHeight = 0;
  return new ResizeObserver(([entry]) => {
    const width = Math.round(entry.contentRect.width);
    const height = Math.round(entry.contentRect.height);
    if (width <= 0 || height <= 0 || (width === previousWidth && height === previousHeight)) return;
    previousWidth = width;
    previousHeight = height;
    resize(width, height);
  });
}
