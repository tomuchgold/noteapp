//! NotePP — Tauri 后端入口。
//!
//! 文件打开链路：
//! - Windows/Linux 冷启动：解析 argv 中的文件/文件夹路径
//! - Windows/Linux 已运行（单实例）：tauri-plugin-single-instance 转发新实例的 argv
//! - macOS：RunEvent::Opened（Finder 双击 / "打开方式"）
//! - 全部统一：写入 OpenedUrls 状态 + 发出 `open-files` 事件给前端
//!   （冷启动竞态由前端启动时 `opened_urls` 命令兜底消费）

mod ai;
mod commands;

use std::path::PathBuf;
use std::sync::Mutex;

/// 待打开的文件/文件夹路径（前端启动时 drain 一次）
struct OpenedUrls(Mutex<Vec<String>>);

#[tauri::command]
fn opened_urls(app: tauri::AppHandle) -> Vec<String> {
    use tauri::Manager;
    let state = app.state::<OpenedUrls>();
    let mut list = state.0.lock().unwrap();
    std::mem::take(&mut *list)
}

/// 把一批路径写入状态并广播给前端
fn emit_open_paths(target: &tauri::AppHandle, paths: Vec<String>) {
    use tauri::{Emitter, Manager};
    if paths.is_empty() {
        return;
    }
    let state = target.state::<OpenedUrls>();
    if let Ok(mut list) = state.0.lock() {
        list.extend(paths.iter().cloned());
    }
    let _ = target.emit("open-files", &paths);
}

/// 判断 argv 项是否为本地文件系统路径（而非 URL）。
///
/// v0.33 修复：`url::Url::parse` 会把 Windows 盘符路径 `C:\a.txt` / `C:/a.txt`
/// 误判成 scheme 为 `c` 的 URL，且 `to_file_path()` 必然失败；旧代码随后
/// `continue` 会把这些路径静默丢弃，导致 Windows 双击文件 / 二次启动传参无效。
/// 因此必须先做本地路径识别，再尝试 URL 解析。
fn is_local_path(s: &str) -> bool {
    let b = s.as_bytes();
    // 盘符路径 C:\foo 或 C:/foo
    if b.len() >= 3 && b[0].is_ascii_alphabetic() && b[1] == b':' && (b[2] == b'\\' || b[2] == b'/') {
        return true;
    }
    // UNC 路径 \\server\share 或 //server/share
    if s.starts_with("\\\\") || s.starts_with("//") {
        return true;
    }
    // POSIX 绝对路径
    if s.starts_with('/') {
        return true;
    }
    false
}

/// 解析 argv → 文件/文件夹路径（跳过程序名与 `-` 开头的开关，兼容 file:// URL）
fn extract_file_paths(argv: &[String]) -> Vec<String> {
    let mut out = Vec::new();
    for raw in argv.iter().skip(1) {
        if raw.starts_with('-') {
            continue;
        }
        // 本地路径优先，避免 Windows 盘符被当成 URL scheme（v0.33）
        if is_local_path(raw) {
            push_unique(&mut out, &PathBuf::from(raw));
            continue;
        }
        // 其次才按 URL 处理；仅接受 file scheme，非 file URL 直接丢弃
        if let Ok(url) = url::Url::parse(raw) {
            if url.scheme() == "file" {
                if let Ok(path) = url.to_file_path() {
                    push_unique(&mut out, &path);
                }
            }
            continue;
        }
        push_unique(&mut out, &PathBuf::from(raw));
    }
    out
}

fn push_unique(out: &mut Vec<String>, path: &PathBuf) {
    let s = path.to_string_lossy().to_string();
    if !out.contains(&s) {
        out.push(s);
    }
}

/// 移动端（Android/iOS）入口：Tauri 2 的 Android 构建要求此标记
#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default()
        .manage(OpenedUrls(Mutex::new(vec![])))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_opener::init());

    // 桌面端：单实例 + 二次启动的文件参数转发
    #[cfg(any(windows, target_os = "linux", target_os = "macos"))]
    let builder = builder.plugin(tauri_plugin_single_instance::init(|app, argv, _cwd| {
        let args: Vec<String> = argv.iter().map(|s| s.to_string()).collect();
        emit_open_paths(app, extract_file_paths(&args));
    }));

    builder
        .invoke_handler(tauri::generate_handler![
            commands::read_text_file,
            commands::write_text_file,
            commands::list_dir,
            commands::file_info,
            commands::read_file_chunk,
            commands::copy_media_file,
            commands::convert_heic,
            commands::save_file_as,
            commands::save_image_b64,
            commands::save_clipboard_image_b64,
            commands::read_file_base64,
            commands::search_in_folder,
            commands::path_is_dir,
            commands::make_dir,
            commands::rename_path,
            commands::delete_path,
            commands::reveal_in_os,
            commands::open_path_default,
            commands::gist_upload,
            commands::gist_download,
            opened_urls,
            ai::ai_chat,
            ai::ai_models,
            ai::ai_chat_stream,
            ai::ai_image,
            ai::check_update
        ])
        .setup(|app| {
            // Windows/Linux 冷启动：双击文件 / 右键"打开方式"会把路径放进 argv
            let argv: Vec<String> = std::env::args().collect();
            emit_open_paths(app.handle(), extract_file_paths(&argv));
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|app, event| {
            // macOS：Finder 双击 / "打开方式" 事件（文件路径不在 argv 里）
            #[cfg(target_os = "macos")]
            if let tauri::RunEvent::Opened { urls } = event {
                let paths = urls
                    .iter()
                    .filter_map(|u| u.to_file_path().ok())
                    .map(|p| p.to_string_lossy().to_string())
                    .collect::<Vec<_>>();
                emit_open_paths(app, paths);
            }
            #[cfg(not(target_os = "macos"))]
            let _ = (app, event);
        });
}

#[cfg(test)]
mod tests {
    use super::*;

    fn args(rest: &[&str]) -> Vec<String> {
        let mut v = vec!["notepp".to_string()];
        v.extend(rest.iter().map(|s| s.to_string()));
        v
    }

    #[test]
    fn local_path_detection() {
        assert!(is_local_path(r"C:\Users\me\a.txt"));
        assert!(is_local_path("C:/Users/me/a.txt"));
        assert!(is_local_path("d:/tmp/b.md"));
        assert!(is_local_path(r"\\server\share\c.txt"));
        assert!(is_local_path("//server/share/c.txt"));
        assert!(is_local_path("/home/me/d.txt"));
        assert!(!is_local_path("file:///home/me/d.txt"));
        assert!(!is_local_path("https://example.com/a.txt"));
        assert!(!is_local_path("--flag"));
    }

    #[test]
    fn windows_drive_paths_are_kept() {
        let got = extract_file_paths(&args(&[r"C:\Users\me\a.txt", "D:/tmp/b.md"]));
        assert_eq!(got.len(), 2, "盘符路径不应被当成 URL scheme 丢弃: {:?}", got);
        assert!(got.iter().any(|p| p.contains("a.txt")), "{:?}", got);
        assert!(got.iter().any(|p| p.contains("b.md")), "{:?}", got);
    }

    #[test]
    fn unix_paths_file_urls_switches_and_dedup() {
        let got = extract_file_paths(&args(&[
            "--hidden",
            "/home/me/a.txt",
            "file:///home/me/b.md",
            "/home/me/a.txt",
        ]));
        assert_eq!(got.len(), 2, "应忽略开关并去重: {:?}", got);
        assert!(got.iter().any(|p| p.ends_with("a.txt")), "{:?}", got);
        assert!(got.iter().any(|p| p.ends_with("b.md")), "{:?}", got);
    }
}
