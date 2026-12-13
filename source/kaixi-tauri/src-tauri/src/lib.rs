use std::path::{Component, Path, PathBuf};
use std::time::{Duration, UNIX_EPOCH};

use base64::Engine as _;
use serde::Serialize;
use serde_json::{Value, json};
use tauri::{AppHandle, Manager, Runtime};

// Backend lives in Rust: the token never enters the webview and there is no
// CORS concern (requests are made from the native side).
const BASE: &str = "https://kaixi-ai-bot.vercel.app";
const TOKEN: &str = "__APP_TOKEN__";

/// Max size for a single workspace file read/write (bytes).
const WS_MAX_FILE: u64 = 5 * 1024 * 1024;

/// Generic API bridge: action -> /api/app?action=..., method GET/POST,
/// body is the JSON payload (POST only). Returns the raw response body.
#[tauri::command]
async fn api(action: String, method: String, body: Option<String>) -> Result<String, String> {
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(300)) // image generation can wait out rate limits
        .build()
        .map_err(|e| format!("client: {e}"))?;

    let url = format!("{BASE}/api/app?action={action}");
    let method = method.to_uppercase();
    let mut req = if method == "POST" {
        client
            .post(&url)
            .header("X-App-Token", TOKEN)
            .header("Content-Type", "application/json")
    } else {
        client.get(&url).header("X-App-Token", TOKEN)
    };

    if let Some(b) = body {
        req = req.body(b);
    }

    let resp = req.send().await.map_err(|e| format!("شبکه: {e}"))?;
    let status = resp.status();
    let text = resp.text().await.map_err(|e| format!("read: {e}"))?;
    if !status.is_success() {
        return Err(format!("HTTP {}: {}", status.as_u16(), text));
    }
    Ok(text)
}

/* ------------------------------------------------------------------ */
/*  Workspace: sandboxed file system under <app_data>/workspace        */
/* ------------------------------------------------------------------ */

fn ws_root<R: Runtime>(app: &AppHandle<R>) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("مسیر داده‌های اپ: {e}"))?
        .join("workspace");
    std::fs::create_dir_all(&dir).map_err(|e| format!("ساخت ورک‌اسپیس: {e}"))?;
    dir.canonicalize().map_err(|e| format!("ورک‌اسپیس: {e}"))
}

/// Lexically normalise a user-supplied relative path. Rejects absolute
/// paths, drive prefixes and any `..` that would climb above the root.
fn normalize_rel(rel: &str) -> Result<PathBuf, String> {
    let rel = rel.trim().replace('\\', "/");
    let rel = rel.trim_start_matches("./");
    let mut out = PathBuf::new();
    for comp in Path::new(rel).components() {
        match comp {
            Component::Normal(c) => out.push(c),
            Component::CurDir => {}
            Component::ParentDir => {
                if !out.pop() {
                    return Err("مسیر خارج از ورک‌اسپیس مجاز نیست".into());
                }
            }
            Component::RootDir | Component::Prefix(_) => {
                return Err("فقط مسیر نسبی داخل ورک‌اسپیس مجاز است".into());
            }
        }
    }
    Ok(out)
}

/// Resolve `rel` under the root and verify (after canonicalize) that the
/// result is still inside the root — also defeats symlink escapes.
/// For paths that do not exist yet, the nearest existing ancestor is checked.
fn safe_path(root: &Path, rel: &str) -> Result<PathBuf, String> {
    let joined = root.join(normalize_rel(rel)?);
    let mut probe = joined.as_path();
    let mut suffix: Vec<std::ffi::OsString> = Vec::new();
    loop {
        if probe.exists() {
            let canon = probe.canonicalize().map_err(|e| format!("مسیر: {e}"))?;
            if !canon.starts_with(root) {
                return Err("مسیر خارج از ورک‌اسپیس مجاز نیست".into());
            }
            let mut full = canon;
            for s in suffix.iter().rev() {
                full.push(s);
            }
            return Ok(full);
        }
        match (probe.parent(), probe.file_name()) {
            (Some(parent), Some(name)) => {
                suffix.push(name.to_os_string());
                probe = parent;
            }
            _ => return Err("مسیر نامعتبر".into()),
        }
    }
}

fn rel_of(root: &Path, p: &Path) -> String {
    p.strip_prefix(root)
        .map(|r| r.to_string_lossy().replace('\\', "/"))
        .unwrap_or_default()
}

fn mtime_ms(meta: &std::fs::Metadata) -> u64 {
    meta.modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn mime_of(name: &str) -> &'static str {
    let n = name.to_lowercase();
    let ext = n.rsplit('.').next().unwrap_or("");
    match ext {
        "html" | "htm" => "text/html",
        "md" | "markdown" => "text/markdown",
        "csv" => "text/csv",
        "json" => "application/json",
        "txt" | "log" => "text/plain",
        "js" => "text/javascript",
        "css" => "text/css",
        "xml" => "application/xml",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "pdf" => "application/pdf",
        _ => "application/octet-stream",
    }
}

#[derive(Serialize)]
struct WsEntry {
    name: String,
    path: String,
    is_dir: bool,
    size: u64,
    modified: u64,
}

#[tauri::command]
fn ws_list<R: Runtime>(app: AppHandle<R>, path: Option<String>) -> Result<Value, String> {
    let root = ws_root(&app)?;
    let dir = safe_path(&root, path.as_deref().unwrap_or(""))?;
    if !dir.is_dir() {
        return Err("پوشه پیدا نشد".into());
    }
    let mut items: Vec<WsEntry> = Vec::new();
    for entry in std::fs::read_dir(&dir).map_err(|e| format!("خواندن پوشه: {e}"))? {
        let entry = entry.map_err(|e| format!("خواندن پوشه: {e}"))?;
        let meta = match entry.metadata() {
            Ok(m) => m,
            Err(_) => continue,
        };
        let p = entry.path();
        items.push(WsEntry {
            name: entry.file_name().to_string_lossy().to_string(),
            path: rel_of(&root, &p),
            is_dir: meta.is_dir(),
            size: if meta.is_dir() { 0 } else { meta.len() },
            modified: mtime_ms(&meta),
        });
    }
    items.sort_by(|a, b| b.is_dir.cmp(&a.is_dir).then(a.name.to_lowercase().cmp(&b.name.to_lowercase())));
    Ok(json!({ "path": rel_of(&root, &dir), "items": items }))
}

#[tauri::command]
fn ws_read<R: Runtime>(app: AppHandle<R>, path: String) -> Result<Value, String> {
    let root = ws_root(&app)?;
    let p = safe_path(&root, &path)?;
    let meta = std::fs::metadata(&p).map_err(|_| "فایل پیدا نشد".to_string())?;
    if meta.is_dir() {
        return Err("این مسیر پوشه است".into());
    }
    if meta.len() > WS_MAX_FILE {
        return Err("فایل بزرگ‌تر از ۵ مگابایت است".into());
    }
    let bytes = std::fs::read(&p).map_err(|e| format!("خواندن فایل: {e}"))?;
    let name = p.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
    let mime = mime_of(&name);
    match String::from_utf8(bytes) {
        Ok(text) => Ok(json!({
            "path": rel_of(&root, &p), "name": name, "size": meta.len(),
            "modified": mtime_ms(&meta), "mime": mime, "text": text
        })),
        Err(e) => Ok(json!({
            "path": rel_of(&root, &p), "name": name, "size": meta.len(),
            "modified": mtime_ms(&meta), "mime": mime,
            "b64": base64::engine::general_purpose::STANDARD.encode(e.into_bytes())
        })),
    }
}

#[tauri::command]
fn ws_write<R: Runtime>(
    app: AppHandle<R>,
    path: String,
    content: String,
    b64: Option<bool>,
) -> Result<Value, String> {
    let root = ws_root(&app)?;
    let rel = normalize_rel(&path)?;
    if rel.as_os_str().is_empty() {
        return Err("نام فایل لازم است".into());
    }
    let p = safe_path(&root, &path)?;
    if p.is_dir() {
        return Err("این مسیر پوشه است".into());
    }
    let data: Vec<u8> = if b64.unwrap_or(false) {
        base64::engine::general_purpose::STANDARD
            .decode(content.as_bytes())
            .map_err(|e| format!("base64: {e}"))?
    } else {
        content.into_bytes()
    };
    if data.len() as u64 > WS_MAX_FILE {
        return Err("فایل بزرگ‌تر از ۵ مگابایت است".into());
    }
    if let Some(parent) = p.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("ساخت پوشه: {e}"))?;
        // Re-check after creating parents (defence in depth).
        let canon = parent.canonicalize().map_err(|e| format!("مسیر: {e}"))?;
        if !canon.starts_with(&root) {
            return Err("مسیر خارج از ورک‌اسپیس مجاز نیست".into());
        }
    }
    std::fs::write(&p, &data).map_err(|e| format!("نوشتن فایل: {e}"))?;
    Ok(json!({ "path": rel_of(&root, &p), "size": data.len() }))
}

#[tauri::command]
fn ws_mkdir<R: Runtime>(app: AppHandle<R>, path: String) -> Result<Value, String> {
    let root = ws_root(&app)?;
    let rel = normalize_rel(&path)?;
    if rel.as_os_str().is_empty() {
        return Err("نام پوشه لازم است".into());
    }
    let p = safe_path(&root, &path)?;
    std::fs::create_dir_all(&p).map_err(|e| format!("ساخت پوشه: {e}"))?;
    let canon = p.canonicalize().map_err(|e| format!("مسیر: {e}"))?;
    if !canon.starts_with(&root) {
        let _ = std::fs::remove_dir(&p);
        return Err("مسیر خارج از ورک‌اسپیس مجاز نیست".into());
    }
    Ok(json!({ "path": rel_of(&root, &canon) }))
}

#[tauri::command]
fn ws_delete<R: Runtime>(app: AppHandle<R>, path: String) -> Result<Value, String> {
    let root = ws_root(&app)?;
    let rel = normalize_rel(&path)?;
    if rel.as_os_str().is_empty() {
        return Err("حذف ریشهٔ ورک‌اسپیس مجاز نیست".into());
    }
    let p = safe_path(&root, &path)?;
    if p == root {
        return Err("حذف ریشهٔ ورک‌اسپیس مجاز نیست".into());
    }
    let meta = std::fs::symlink_metadata(&p).map_err(|_| "فایل پیدا نشد".to_string())?;
    if meta.is_dir() {
        std::fs::remove_dir_all(&p).map_err(|e| format!("حذف پوشه: {e}"))?;
    } else {
        std::fs::remove_file(&p).map_err(|e| format!("حذف فایل: {e}"))?;
    }
    Ok(json!({ "deleted": rel_of(&root, &p) }))
}

/* ------------------------------------------------------------------ */
/*  Device bridge: Kotlin plugin (gen/android/.../DevicePlugin.kt)     */
/* ------------------------------------------------------------------ */

#[cfg(target_os = "android")]
struct DeviceHandle<R: Runtime>(tauri::plugin::PluginHandle<R>);

fn device_plugin<R: Runtime>() -> tauri::plugin::TauriPlugin<R> {
    tauri::plugin::Builder::<R, ()>::new("kaixi-device")
        .setup(|_app, _api| {
            #[cfg(target_os = "android")]
            {
                let handle = _api.register_android_plugin("com.mahan.kaixi", "DevicePlugin")?;
                _app.manage(DeviceHandle(handle));
            }
            Ok(())
        })
        .build()
}

/// Calls a @Command method of DevicePlugin. `method` examples:
/// contacts, smsRead, smsSend, location, deviceInfo, clipboardRead,
/// clipboardWrite, pickFiles, cameraCapture, shareFile, checkPerm, requestPerm.
#[tauri::command]
async fn device<R: Runtime>(app: AppHandle<R>, method: String, args: Option<Value>) -> Result<Value, String> {
    #[cfg(target_os = "android")]
    {
        let handle = app
            .try_state::<DeviceHandle<R>>()
            .ok_or_else(|| "پل بومی آماده نیست".to_string())?
            .0
            .clone();
        let payload = args.unwrap_or_else(|| json!({}));
        tauri::async_runtime::spawn_blocking(move || {
            handle
                .run_mobile_plugin::<Value>(&method, payload)
                .map_err(|e| e.to_string())
        })
        .await
        .map_err(|e| format!("اجرای پل: {e}"))?
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = (app, method, args);
        Err("این قابلیت فقط روی اندروید در دسترس است".into())
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default()
        .plugin(tauri_plugin_notification::init())
        .plugin(device_plugin());

    #[cfg(mobile)]
    let builder = builder.plugin(tauri_plugin_barcode_scanner::init());

    builder
        .invoke_handler(tauri::generate_handler![
            api, ws_list, ws_read, ws_write, ws_mkdir, ws_delete, device
        ])
        .run(tauri::generate_context!())
        .expect("error while building tauri application");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalize_rejects_escape() {
        assert!(normalize_rel("../etc/passwd").is_err());
        assert!(normalize_rel("a/../../b").is_err());
        assert!(normalize_rel("/abs").is_err());
        assert_eq!(normalize_rel("a/./b/../c").unwrap(), PathBuf::from("a/c"));
        assert_eq!(normalize_rel("").unwrap(), PathBuf::new());
    }

    #[test]
    fn safe_path_stays_inside() {
        let base = std::env::temp_dir().join(format!("kaixi-ws-test-{}", std::process::id()));
        std::fs::create_dir_all(base.join("sub")).unwrap();
        let root = base.canonicalize().unwrap();
        assert!(safe_path(&root, "sub/new/file.txt").unwrap().starts_with(&root));
        assert!(safe_path(&root, "../x").is_err());
        #[cfg(unix)]
        {
            let outside = std::env::temp_dir();
            let link = root.join("escape");
            let _ = std::os::unix::fs::symlink(&outside, &link);
            assert!(safe_path(&root, "escape/x.txt").is_err());
        }
        let _ = std::fs::remove_dir_all(&base);
    }
}
