# XRD Studio 更新日志

## 0.6.0 - 2026-12-20

- 新增电化学文件夹性能总览面板：统一汇总本地蓝电 `.cex` 与辰华 CV/EIS 文件，支持上表下图可拖拽分栏 60fps 联动、多级菜单与动态倍率对齐、按文件夹分组、列分组预设、多维时间/变动（`first_seen_at`）/程序类型/状态筛选与胶囊管理、流式 xlsx/csv 导出（防公式注入），以及勾选直达多文件对比
- 新增蓝电 Format 55 原始程序设定核对与统一识别：在「工作信息」弹窗中通过 `LANDCex_x64.dll` 展示计划程序、折叠执行摘要、测试事件与分析结论；抽离 `cex_protocol.py` 统一活化圈、倍率阶段、常规循环与 GITT 边界/脉冲质量识别（共享给总览、单文件保持率与 GITT）
- 新增辰华 CV/EIS 多文件叠图对比视图（`ChiCompareView`）：支持 Nyquist / Bode 与等比例显示，可从性能总览勾选集合直达并保留勾选返回
- 新增本机独立双表持久化磁盘缓存（`ec_cache.db`：`ec_file_index` + 按内容 SHA-256 键控的 `ec_tier1_cache`）与多进程只读冷解析池（`cex_pool.py` + `ec.overview_prewarm` 后台预热），数据库升级至 `SCHEMA_VERSION = 16`（`ec_watch_files.first_seen_at`）
- 新增全站顶部居中醒目加载 Toast（`LoadingToast`，150ms 防闪烁、多任务并发安全、独立于底部成败提示），重构主导航为简洁的 `XRD | 电化学数据` 双工作区并新增 XRD 子导航栏（`XrdSubNav`：「单谱分析 | 叠加对比」）
- 统一同步全仓库版本号（`app/package.json`、`package-lock.json`、`tauri.conf.json`、`Cargo.toml`、`Cargo.lock`、`engine/pyproject.toml`、`ENGINE_VERSION` 与 mock `appVersion`）至 `0.6.0`，并同步更新本地与 GitHub 文档

## 0.5.3 - 2026-12-19

- 优化电化学多标签切换体验：支持最多 8 个 CEX/CHI 标签及 XRD ↔ 电化学工作区内存保活，切标签与切主题保留缩放、圈段及每标签独立视图（普通曲线 / dQ/dV / GITT）
- 新增前后端电化学数据内存 LRU 缓存（曲线、圈数概览、表格分页），切换旧标签零重复读取，侧栏点击已开文件直接定位不乱序
- 新增应用内自动更新系统（基于 Tauri v2 签名校验）：支持定时/手动检查更新、下载进度条、优雅关闭分析引擎后自动安装重启及可选 HTTPS 镜像加速
- 新增本地一键签名发布脚本（release.bat）与版本同步流程，修复同步完成态与结果读库的竞态

## 0.5.2

- 新增 XRD 叠加对比工作区，支持出版图图例改名、GITT 扩散拟合与自定义电位范围。
