//! XRD Studio Tauri Shell
//!
//! 职责(README §3/§11.2):
//!  - 监管 Python 分析引擎 sidecar(stdio + 长度前缀帧,退避重启)
//!  - engine_command:前端唯一引擎入口,请求按 id 路由
//!  - 在软件目录维护项目库，并向引擎提供旧版库的只读迁移来源

use std::collections::HashMap;
use std::io::{Read, Write};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::{self, Sender};
use std::sync::{Mutex, OnceLock};
use std::thread;
use std::time::{Duration, Instant};

use serde_json::Value;
use tauri::Manager;
use tauri_plugin_updater::UpdaterExt;

/// 一个请求的响应通道:{"id": n, ...engine 响应}
/// 一个响应 = JSON 头 + 可选二进制体(曲线信封,§9.1)。
/// 二进制体不进 JSON —— 那正是这个改动的目的。
type Frame = (Value, Vec<u8>);
type ResponseMap = HashMap<u64, Sender<Frame>>;

struct Engine {
    child: Mutex<Option<Child>>,
    stdin: Mutex<Option<Stdin>>,
    pending: Mutex<ResponseMap>,
    next_id: AtomicU64,
}

/// stdin 需要 WriteExt + 发送安全
type Stdin = Box<dyn Write + Send>;

static ENGINE: OnceLock<Engine> = OnceLock::new();

fn engine() -> &'static Engine {
    ENGINE.get_or_init(|| Engine {
        child: Mutex::new(None),
        stdin: Mutex::new(None),
        pending: Mutex::new(HashMap::new()),
        next_id: AtomicU64::new(1),
    })
}

/// 持锁串行化启动和退出。安装期间禁止后台请求重新拉起引擎。
static START_LOCK: Mutex<bool> = Mutex::new(false);

fn shutdown_engine_inner() -> Result<(), String> {
    let mut stopping = START_LOCK.lock().unwrap();
    *stopping = true;
    let eng = engine();
    *eng.stdin.lock().unwrap() = None;
    let mut slot = eng.child.lock().unwrap();
    let result = slot.as_mut().map(stop_child).transpose();
    eng.pending.lock().unwrap().clear();
    match result {
        Ok(_) => {
            *slot = None;
            Ok(())
        }
        Err(e) => Err(format!("无法关闭分析引擎：{e}")),
    }
}

fn stop_child(child: &mut Child) -> std::io::Result<()> {
    let deadline = Instant::now() + Duration::from_millis(1500);
    while Instant::now() < deadline {
        if child.try_wait()?.is_some() {
            return Ok(());
        }
        thread::sleep(Duration::from_millis(30));
    }
    child.kill()?;
    child.wait().map(|_| ())
}

#[tauri::command]
async fn shutdown_engine() -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(shutdown_engine_inner)
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
fn resume_engine() {
    // 安装失败后恢复按需启动。
    *START_LOCK.lock().unwrap() = false;
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;

    #[test]
    fn child_flushes_and_exits_on_stdin_eof() {
        let mut child = Command::new("cmd.exe")
            .args(["/D", "/C", "set /p input= & exit /b 42"])
            .stdin(Stdio::piped())
            .spawn()
            .unwrap();
        drop(child.stdin.take());
        stop_child(&mut child).unwrap();
        assert_eq!(child.wait().unwrap().code(), Some(42));
    }

    #[test]
    fn unresponsive_child_is_terminated_and_reaped() {
        let mut child = Command::new("powershell.exe")
            .args([
                "-NoProfile",
                "-NonInteractive",
                "-Command",
                "Start-Sleep -Seconds 30",
            ])
            .stdin(Stdio::null())
            .spawn()
            .unwrap();
        stop_child(&mut child).unwrap();
        assert!(!child.try_wait().unwrap().unwrap().success());
    }
}

// ------------------------------------------------------------------
// sidecar 定位:开发用 engine/.venv,生产用同目录 xrd-engine.exe(§11.1)
// ------------------------------------------------------------------

fn sidecar_command(data_root: &std::path::Path) -> Command {
    // XRD_ENGINE 环境变量可强制指定(打包决策实验用,§11.1)
    if let Ok(exe) = std::env::var("XRD_ENGINE") {
        let mut c = Command::new(exe);
        c.env("XRD_DATA_ROOT", data_root);
        return c;
    }

    if cfg!(debug_assertions) {
        // dev:app/../engine/.venv/Scripts/python.exe -m xrd_engine
        let venv_python = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .parent()
            .and_then(|app| app.parent())
            .map(|root| {
                root.join("engine")
                    .join(".venv")
                    .join("Scripts")
                    .join("python.exe")
            });
        if let Some(py) = venv_python {
            if py.exists() {
                // engine 根目录 = .../engine/.venv/Scripts/python.exe 上溯三级
                let engine_dir = py
                    .parent() // Scripts
                    .and_then(|p| p.parent()) // .venv
                    .and_then(|p| p.parent()) // engine
                    .map(|p| p.to_path_buf());
                let mut c = Command::new(&py);
                c.args(["-m", "xrd_engine"]);
                if let Some(dir) = engine_dir {
                    c.current_dir(dir);
                }
                c.env("XRD_DATA_ROOT", data_root);
                hide_console(&mut c);
                return c;
            }
        }
    }

    // 生产:与主程序同目录的 xrd-engine.exe(sidecar,§11.1 打包产物)
    let exe = std::env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(|d| d.join("xrd-engine.exe")))
        .unwrap_or_else(|| std::path::PathBuf::from("xrd-engine.exe"));
    let mut c = Command::new(exe);
    c.env("XRD_DATA_ROOT", data_root);
    hide_console(&mut c);
    c
}

#[cfg(windows)]
fn hide_console(c: &mut Command) {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    c.creation_flags(CREATE_NO_WINDOW);
}

#[cfg(not(windows))]
fn hide_console(_c: &mut Command) {}

// ------------------------------------------------------------------
// 帧协议:[u32 BE 长度][UTF-8 JSON](§11.2)
// ------------------------------------------------------------------

fn write_frame(w: &mut dyn Write, obj: &Value) -> std::io::Result<()> {
    let data = serde_json::to_vec(obj)?;
    w.write_all(&(data.len() as u32).to_be_bytes())?;
    w.write_all(&data)?;
    w.flush()
}

/// 递归查找响应里的 `__bin__.bytes`。
///
/// 不能只查 `data.__bin__` —— 信封可能嵌在更深一层(见 read_frame 的说明)。
fn find_bin_len(node: &Value) -> Option<usize> {
    match node {
        Value::Object(map) => {
            if let Some(meta) = map.get("__bin__") {
                if let Some(n) = meta.get("bytes").and_then(Value::as_u64) {
                    if n > 0 {
                        return Some(n as usize);
                    }
                }
            }
            map.values().find_map(find_bin_len)
        }
        Value::Array(items) => items.iter().find_map(find_bin_len),
        _ => None,
    }
}

fn read_frame(r: &mut dyn Read) -> std::io::Result<(Value, Vec<u8>)> {
    let mut header = [0u8; 4];
    r.read_exact(&mut header)?;
    let len = u32::from_be_bytes(header) as usize;
    if len > 64 * 1024 * 1024 {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidData,
            "帧过大",
        ));
    }
    let mut buf = vec![0u8; len];
    r.read_exact(&mut buf)?;
    let value: Value = serde_json::from_slice(&buf)?;

    // 曲线信封(§9.1):JSON 头之后可以跟一段二进制体,长度写在
    // __bin__.bytes 里。**长度前缀只覆盖 JSON 头** —— 所以旧读取方
    // (只读头)依然能正确解析所有无二进制的帧,这是刻意的向后兼容。
    //
    // **必须递归找 __bin__。** `datasets.curve` 把它放在 data 顶层,而
    // `analysis.preview` 放在 data.curve 里。只查顶层的话,preview 的
    // 二进制体会被当成"没有二进制"留在管道里,污染**后续每一帧** ——
    // 表现是切到某个数据集后整个软件开始乱套,而错误信息完全没有指向性。
    let bin_len = find_bin_len(&value).unwrap_or(0);
    let mut body = Vec::new();
    if bin_len > 0 {
        if bin_len > 256 * 1024 * 1024 {
            return Err(std::io::Error::new(
                std::io::ErrorKind::InvalidData,
                "二进制体过大",
            ));
        }
        body = vec![0u8; bin_len];
        r.read_exact(&mut body)?;
    }
    Ok((value, body))
}

// ------------------------------------------------------------------
// 启动 / 重启 / 读取循环
// ------------------------------------------------------------------

fn ensure_running(data_root: &std::path::Path, log_dir: &std::path::Path) -> Result<(), String> {
    let eng = engine();
    // 启动全程持锁:并发请求(如首屏 Promise.all)不能都穿过
    // "检查未运行 → spawn" 的间隙,否则 sidecar 被重复拉起。
    let stopping = START_LOCK.lock().unwrap();
    if *stopping {
        return Err("分析引擎正在关闭".into());
    }
    if eng.stdin.lock().unwrap().is_some() {
        return Ok(()); // 已在运行(判定:stdin 句柄存在)
    }

    if eng.child.lock().unwrap().is_some() {
        return Err("分析引擎正在关闭".into());
    }

    std::fs::create_dir_all(log_dir)
        .map_err(|e| format!("无法写入软件目录 {}：{e}", log_dir.display()))?;
    let mut command = sidecar_command(data_root);
    command.env("XRD_LOG_DIR", log_dir);
    if std::env::var_os("XRD_DATA_ROOT").is_none()
        && std::env::var_os("XRD_LEGACY_DATA_ROOT").is_none()
    {
        if let Some(base) = std::env::var_os("LOCALAPPDATA") {
            command.env(
                "XRD_LEGACY_DATA_ROOT",
                std::path::PathBuf::from(base).join("XRDStudio"),
            );
        }
    }
    let mut child = command
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("无法启动分析引擎:{e}"))?;

    let stdin = child
        .stdin
        .take()
        .ok_or_else(|| "引擎无 stdin".to_string())?;
    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| "引擎无 stdout".to_string())?;
    let stderr = child.stderr.take();

    // stderr → 日志文件(logs/engine.log)
    if let Some(mut se) = stderr {
        let log_dir = log_dir.to_path_buf();
        thread::spawn(move || {
            let _ = std::fs::create_dir_all(&log_dir);
            if let Ok(mut f) = std::fs::OpenOptions::new()
                .create(true)
                .append(true)
                .open(log_dir.join("engine.log"))
            {
                let mut buf = [0u8; 4096];
                loop {
                    match se.read(&mut buf) {
                        Ok(0) | Err(_) => break,
                        Ok(n) => {
                            let _ = f.write_all(&buf[..n]);
                            let _ = f.flush();
                        }
                    }
                }
            }
        });
    }

    // reader 线程:响应按 id 派发;EOF 时清 pending 并标记进程退出
    let pid = child.id();
    thread::spawn(move || {
        let mut stdout = stdout;
        loop {
            match read_frame(&mut stdout) {
                Ok((resp, body)) => {
                    let id = resp.get("id").and_then(Value::as_u64).unwrap_or(0);
                    let sender = {
                        let mut pending = eng_pending();
                        pending.remove(&id)
                    };
                    if let Some(s) = sender {
                        let _ = s.send((resp, body));
                    }
                }
                Err(_) => {
                    // 主动关闭由 shutdown_engine_inner 回收，旧 reader 不得清掉重启后的新进程。
                    let _guard = START_LOCK.lock().unwrap();
                    if engine().child.lock().unwrap().as_ref().map(Child::id) != Some(pid) {
                        break;
                    }
                    // 引擎退出:失败所有 pending,释放 stdin 使下次 ensure_running 重启
                    let leftover: Vec<Sender<Frame>> = {
                        let mut p = eng_pending();
                        p.drain().map(|(_, s)| s).collect()
                    };
                    for s in leftover {
                        let _ = s.send((
                            serde_json::json!({
                                "ok": false,
                                "error": "分析引擎意外退出,请重试上次操作",
                                "detail": "sidecar EOF",
                            }),
                            Vec::new(),
                        ));
                    }
                    let mut si = engine().stdin.lock().unwrap();
                    *si = None;
                    let mut ch = engine().child.lock().unwrap();
                    if let Some(mut c) = ch.take() {
                        let _ = c.kill();
                        let _ = c.wait();
                    }
                    break;
                }
            }
        }
    });

    let mut si = eng.stdin.lock().unwrap();
    *si = Some(Box::new(stdin) as Stdin);
    let mut ch = eng.child.lock().unwrap();
    *ch = Some(child);
    Ok(())
}

fn eng_pending() -> std::sync::MutexGuard<'static, ResponseMap> {
    engine().pending.lock().unwrap()
}

// ------------------------------------------------------------------
// Tauri command
// ------------------------------------------------------------------

/// 响应打包约定(前端 engine.ts 按同一约定拆):
///
/// `[u32 BE jsonLen][json header][binary body]`
///
/// 与引擎→Rust 的帧格式一致,前端只需实现一次拆包。用 ipc::Response
/// 而不是 Value 是为了让二进制体走 Tauri 的原始字节通道 —— 若返回
/// Value,serde 会把它转成 JSON 数组(每个字节一个数字),比原来的
/// number[] 还慢。
fn pack_response(value: &Value, body: &[u8]) -> tauri::ipc::Response {
    let json = serde_json::to_vec(value).unwrap_or_else(|_| b"{}".to_vec());
    let mut out = Vec::with_capacity(4 + json.len() + body.len());
    out.extend_from_slice(&(json.len() as u32).to_be_bytes());
    out.extend_from_slice(&json);
    out.extend_from_slice(body);
    tauri::ipc::Response::new(out)
}

// JS check() 的 proxy 只支持正向代理。镜像需要改写 URL 前缀，签名仍由插件验证。
// 返回与插件 check 相同的 Webview 资源，下载、校验和安装全程复用官方 Update。
#[tauri::command]
async fn check_update_mirror(
    webview: tauri::Webview,
    endpoint: String,
) -> Result<Option<Value>, String> {
    const MANIFEST: &str =
        "https://github.com/MedChai/XRD-Studio/releases/latest/download/latest.json";
    const ASSETS: &str = "https://github.com/MedChai/XRD-Studio/releases/download/";
    let prefix = endpoint.strip_suffix(MANIFEST).ok_or("无效的更新地址")?;
    let url = tauri::Url::parse(prefix).map_err(|e| e.to_string())?;
    if url.scheme() != "https"
        || !prefix.ends_with('/')
        || url.query().is_some()
        || url.fragment().is_some()
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return Err("请使用 HTTPS 更新镜像".into());
    }
    let updater = webview
        .updater_builder()
        .endpoints(vec![
            tauri::Url::parse(&endpoint).map_err(|e| e.to_string())?
        ])
        .and_then(|builder| builder.timeout(Duration::from_secs(12)).build())
        .map_err(|e| e.to_string())?;
    let Some(mut update) = updater.check().await.map_err(|e| e.to_string())? else {
        return Ok(None);
    };
    if !update.download_url.as_str().starts_with(ASSETS) {
        return Err("无效的安装包地址".into());
    }
    update.download_url = tauri::Url::parse(&format!("{prefix}{}", update.download_url))
        .map_err(|e| e.to_string())?;
    let mut metadata = serde_json::json!({
        "currentVersion": update.current_version,
        "version": update.version,
        "body": update.body,
        "date": update.raw_json.get("pub_date"),
        "rawJson": update.raw_json,
    });
    metadata["rid"] = webview.resources_table().add(update).into();
    Ok(Some(metadata))
}

#[tauri::command]
async fn engine_command(cmd: String, payload: String) -> Result<tauri::ipc::Response, String> {
    let (resp, body) = request_engine(cmd, payload)?;
    Ok(pack_response(&resp, &body))
}

fn request_engine(cmd: String, payload: String) -> Result<Frame, String> {
    let exe = std::env::current_exe().map_err(|e| format!("无法定位软件目录：{e}"))?;
    let dir = exe.parent().ok_or("无法定位软件目录")?;
    // A binary launched directly from this checkout must use the same library as start.bat.
    let software = dir
        .ancestors()
        .nth(4)
        .filter(|root| {
            (dir == root.join("app/src-tauri/target/release")
                || dir == root.join("app/src-tauri/target/debug"))
                && root.join("start.bat").is_file()
        })
        .unwrap_or(dir);
    let base = software.join("XRDStudio");
    let data_root = std::env::var_os("XRD_DATA_ROOT")
        .map(std::path::PathBuf::from)
        .unwrap_or_else(|| base.join("library"));
    let log_dir = std::env::var_os("XRD_LOG_DIR")
        .map(std::path::PathBuf::from)
        .unwrap_or_else(|| base.join("logs"));
    ensure_running(&data_root, &log_dir)?;

    let id = engine().next_id.fetch_add(1, Ordering::SeqCst);
    let payload: Value =
        serde_json::from_str(&payload).unwrap_or(Value::Object(Default::default()));
    let request = serde_json::json!({ "id": id, "cmd": cmd, "payload": payload });

    let (tx, rx) = mpsc::channel();
    {
        let mut si = engine().stdin.lock().unwrap();
        let writer = si.as_mut().ok_or_else(|| "分析引擎未运行".to_string())?;
        eng_pending().insert(id, tx);
        if let Err(e) = write_frame(writer, &request) {
            eng_pending().remove(&id);
            return Err(format!("发送请求失败:{e}"));
        }
    }

    let response = rx.recv_timeout(Duration::from_secs(120));
    eng_pending().remove(&id);
    let (resp, body) = response.map_err(|e| match e {
        mpsc::RecvTimeoutError::Timeout => "分析引擎无响应(超时)",
        mpsc::RecvTimeoutError::Disconnected => "分析引擎已关闭",
    })?;
    Ok((resp, body))
}

// The caller can select an engine entry, never supply a shell target.
#[tauri::command]
async fn hub_locate(
    app: tauri::AppHandle,
    target: Value,
    location_key: String,
    mode: String,
) -> Result<&'static str, String> {
    use tauri_plugin_opener::OpenerExt;
    let (resp, _) = request_engine("hub.locations".into(), target.to_string())?;
    let entry = resp["data"]["locations"].as_array().and_then(|rows| {
        rows.iter().find(|r| {
            r["locationKey"] == location_key
                && matches!(r["status"].as_str(), Some("available" | "parent_only"))
        })
    });
    let Some(entry) = entry else {
        return Ok("unavailable");
    };
    let Some(raw) = entry["displayPath"].as_str() else {
        return Ok("unavailable");
    };
    let file = std::path::Path::new(raw);
    let Some(dir) = file.parent() else {
        return Ok("unavailable");
    };
    if !dir.is_absolute() || !dir.is_dir() || dir.to_str() != entry["parent"].as_str() {
        return Ok("unavailable");
    }
    if mode == "reveal" {
        if entry["status"] != "available" || !file.is_file() {
            return Ok("parentOnly");
        }
        return Ok(if app.opener().reveal_item_in_dir(file).is_ok() {
            "revealed"
        } else {
            "parentOnly"
        });
    }
    if mode != "folder" {
        return Ok("unavailable");
    }
    #[cfg(windows)]
    let opened = explore_directory(dir);
    #[cfg(not(windows))]
    let opened = app
        .opener()
        .open_path(dir.to_string_lossy().into_owned(), None::<&str>)
        .is_ok();
    Ok(if opened { "opened" } else { "unavailable" })
}

#[cfg(windows)]
fn explore_directory(dir: &std::path::Path) -> bool {
    use std::os::windows::ffi::OsStrExt;
    #[link(name = "shell32")]
    extern "system" {
        fn ShellExecuteW(
            hwnd: isize,
            verb: *const u16,
            file: *const u16,
            args: *const u16,
            cwd: *const u16,
            show: i32,
        ) -> isize;
    }
    let wide: Vec<u16> = dir.as_os_str().encode_wide().chain([0]).collect();
    let verb: Vec<u16> = "explore\0".encode_utf16().collect();
    // SAFETY: live NUL-terminated UTF-16 buffers, fixed directory verb, no arguments.
    unsafe {
        ShellExecuteW(
            0,
            verb.as_ptr(),
            wide.as_ptr(),
            std::ptr::null(),
            std::ptr::null(),
            1,
        ) > 32
    }
}

// ------------------------------------------------------------------

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .setup(|app| {
            if cfg!(dev) {
                if let Some(window) = app.get_webview_window("main") {
                    window.set_title(&format!(
                        "XRD Studio {}（开发版）",
                        app.package_info().version
                    ))?;
                }
            }
            Ok(())
        })
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .invoke_handler(tauri::generate_handler![
            engine_command,
            hub_locate,
            shutdown_engine,
            resume_engine,
            check_update_mirror
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|_, event| {
            if let tauri::RunEvent::Exit = event {
                let _ = shutdown_engine_inner();
            }
        });
}
