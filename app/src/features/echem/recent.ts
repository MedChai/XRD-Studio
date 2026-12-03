/** 记住电化学对话框最近使用的位置。左栏的跟踪目标由引擎单独保存。 */

const KEY = "xrd-ec-dir";
const COPY_KEY = "xrd-ec-copy-dir";

/** 上次选择的目录;从未选过返回 null。 */
export function lastEcDir(): string | null {
  try {
    return localStorage.getItem(KEY) || null;
  } catch {
    // 隐私模式下 localStorage 可能不可用 —— 只是少一个记住的默认值
    return null;
  }
}

/** 记住一个目录(去掉尾部斜杠,避免同一路径出现两种写法)。 */
export function rememberEcDir(dir: string) {
  const normalized = dir.replace(/[\\/]+$/, "");
  if (!normalized) return;
  try {
    localStorage.setItem(KEY, normalized);
  } catch {
    // 存不进去不影响本次使用
  }
}

/** 上次「复制到选定文件夹」的目标目录。 */
export function lastEcCopyDir(): string | null {
  try {
    return localStorage.getItem(COPY_KEY) || null;
  } catch {
    return null;
  }
}

/** 记住「复制到选定文件夹」的目标目录。 */
export function rememberEcCopyDir(dir: string) {
  const normalized = dir.replace(/[\\/]+$/, "");
  if (!normalized) return;
  try {
    localStorage.setItem(COPY_KEY, normalized);
  } catch {
    // 存不进去不影响本次使用
  }
}

/** 从打开的文件路径推出所在目录并记住。 */
export function rememberEcFiles(paths: string[]) {
  const match = paths[0]?.match(/^(.*)[\\/][^\\/]+$/);
  if (match?.[1]) rememberEcDir(match[1]);
}
