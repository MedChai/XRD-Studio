/** 出版图(导出图)的字体选择。
 *
 *  与界面主题无关:界面用无衬线,出版图默认 Times New Roman(文献惯例)。
 *  字体栈必须写成具体字体名 —— ECharts 画布/SSR 不会解析 CSS 变量。
 *
 *  **不要给字体名加双引号**。ECharts 的 SVG 渲染器把 font-family 原样写进
 *  `style="..."`,引号不做转义,`font-family:"Times New Roman"` 会让整个
 *  SVG 变成非法 XML(浏览器直接报 "Unexpected token inside opening tag"),
 *  预览与 SVG 导出同时失效。不带引号的多词族名在 CSS 里同样合法。 */

export type FigureFont = "times" | "arial" | "system";

export const FIGURE_FONT_STACKS: Record<FigureFont, string> = {
  times: "Times New Roman, Nimbus Roman, Liberation Serif, serif",
  arial: "Arial, Helvetica, Liberation Sans, sans-serif",
  system:
    "-apple-system, BlinkMacSystemFont, Segoe UI, Roboto, Helvetica, Arial, sans-serif",
};

const KEY = "xrd-figure-font";

/** 读上次选的字体;非法值回落到 Times New Roman。 */
export function storedFigureFont(): FigureFont {
  try {
    const value = localStorage.getItem(KEY);
    if (value === "times" || value === "arial" || value === "system") return value;
  } catch {
    // 隐私模式下读不到 —— 用默认值即可
  }
  return "times";
}

export function persistFigureFont(font: FigureFont): void {
  try {
    localStorage.setItem(KEY, font);
  } catch {
    // 存不进去不影响本次使用
  }
}
