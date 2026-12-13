use std::collections::HashMap;
use std::future::Future;
use std::path::{Component, Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, UNIX_EPOCH};

use base64::Engine as _;
use serde::Serialize;
use serde_json::{Value, json};
use tauri::ipc::Channel;
use tauri::{AppHandle, Manager, Runtime, State};

// Backend lives in Rust: the token never enters the webview and there is no
// CORS concern (requests are made from the native side).
const BASE: &str = "https://kaixi-ai-bot.vercel.app";
const TOKEN: &str = "__APP_TOKEN__";

/// Max size for a single workspace file read/write (bytes).
const WS_MAX_FILE: u64 = 5 * 1024 * 1024;

/// In-flight requests that the webview can cancel (Stop button).
/// Key = request id chosen by the JS side; value = the spawned task.
#[derive(Default)]
struct Inflight(Mutex<HashMap<String, tauri::async_runtime::JoinHandle<()>>>);

impl Inflight {
    fn insert(&self, id: String, handle: tauri::async_runtime::JoinHandle<()>) {
        if let Ok(mut map) = self.0.lock() {
            if let Some(old) = map.insert(id, handle) {
                old.abort();
            }
        }
    }
    fn remove(&self, id: &str) -> Option<tauri::async_runtime::JoinHandle<()>> {
        self.0.lock().ok().and_then(|mut map| map.remove(id))
    }
}

const CANCELLED: &str = "cancelled";

/// Runs `fut` on its own task so `api_cancel(id)` can abort it. Without an id
/// the future simply runs inline (old callers are unaffected).
async fn cancellable<T, F>(inflight: &Inflight, id: Option<String>, fut: F) -> Result<T, String>
where
    T: Send + 'static,
    F: Future<Output = Result<T, String>> + Send + 'static,
{
    let id = match id {
        Some(i) if !i.trim().is_empty() => i,
        _ => return fut.await,
    };
    let (tx, mut rx) = tauri::async_runtime::channel::<Result<T, String>>(1);
    let handle = tauri::async_runtime::spawn(async move {
        let _ = tx.send(fut.await).await;
    });
    inflight.insert(id.clone(), handle);
    let out = rx.recv().await;
    inflight.remove(&id);
    // Sender dropped without a value => the task was aborted by api_cancel.
    out.unwrap_or_else(|| Err(CANCELLED.to_string()))
}

fn http_client(timeout_secs: u64) -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .timeout(Duration::from_secs(timeout_secs))
        .build()
        .map_err(|e| format!("client: {e}"))
}

fn api_url(action: &str) -> String {
    // Action names are plain identifiers; anything else is rejected so the
    // query string cannot be tampered with from the webview.
    let clean: String = action.chars().filter(|c| c.is_ascii_alphanumeric() || *c == '_').collect();
    format!("{BASE}/api/app?action={clean}")
}

/// Appends extra query parameters (e.g. conversation_id) as `&k=v`, URL-encoded.
fn with_query(mut url: String, query: Option<&Value>) -> String {
    if let Some(Value::Object(map)) = query {
        for (k, v) in map {
            let val = match v {
                Value::String(s) => s.clone(),
                Value::Null => continue,
                other => other.to_string(),
            };
            let key: String = k.chars().filter(|c| c.is_ascii_alphanumeric() || *c == '_').collect();
            if key.is_empty() {
                continue;
            }
            url.push('&');
            url.push_str(&key);
            url.push('=');
            url.push_str(&urlencode(&val));
        }
    }
    url
}

fn urlencode(s: &str) -> String {
    let mut out = String::with_capacity(s.len() * 3);
    for b in s.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => out.push(b as char),
            _ => out.push_str(&format!("%{b:02X}")),
        }
    }
    out
}

async fn do_request(url: String, method: String, body: Option<String>) -> Result<String, String> {
    let client = http_client(300)?; // image generation can wait out rate limits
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

/// Generic API bridge: action -> /api/app?action=..., method GET/POST,
/// body is the JSON payload (POST only). Returns the raw response body.
/// v3: optional `id` makes the request cancellable via `api_cancel`, and
/// optional `query` adds URL parameters for GET actions.
#[tauri::command]
async fn api(
    inflight: State<'_, Inflight>,
    action: String,
    method: String,
    body: Option<String>,
    id: Option<String>,
    query: Option<Value>,
) -> Result<String, String> {
    let url = with_query(api_url(&action), query.as_ref());
    cancellable(&inflight, id, do_request(url, method, body)).await
}

/// Splits `buf` into the longest valid UTF-8 prefix (returned as String) and
/// keeps the incomplete tail bytes in `buf` (a multi-byte char cut by a chunk).
fn take_utf8(buf: &mut Vec<u8>) -> String {
    match std::str::from_utf8(buf) {
        Ok(s) => {
            let out = s.to_string();
            buf.clear();
            out
        }
        Err(e) => {
            let valid = e.valid_up_to();
            if e.error_len().is_some() {
                // Truly invalid bytes: decode lossily so the stream keeps going.
                let out = String::from_utf8_lossy(buf).to_string();
                buf.clear();
                return out;
            }
            let out = String::from_utf8_lossy(&buf[..valid]).to_string();
            buf.drain(..valid);
            out
        }
    }
}

async fn do_stream(url: String, body: Option<String>, on_event: Channel<Value>) -> Result<(), String> {
    // No overall timeout: answers stream for as long as the server function
    // runs (<= 300 s on Vercel). Connect errors still fail fast.
    let client = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(20))
        .build()
        .map_err(|e| format!("client: {e}"))?;
    let resp = client
        .post(&url)
        .header("X-App-Token", TOKEN)
        .header("Content-Type", "application/json")
        .header("Accept", "text/event-stream")
        .body(body.unwrap_or_else(|| "{}".into()))
        .send()
        .await
        .map_err(|e| format!("شبکه: {e}"))?;
    let status = resp.status();
    if !status.is_success() {
        let text = resp.text().await.unwrap_or_default();
        let _ = on_event.send(json!({ "t": "error", "status": status.as_u16(), "body": text }));
        return Err(format!("HTTP {}: {}", status.as_u16(), text));
    }
    let _ = on_event.send(json!({ "t": "open", "status": status.as_u16() }));
    let mut resp = resp;
    let mut pending: Vec<u8> = Vec::new();
    loop {
        match resp.chunk().await {
            Ok(Some(bytes)) => {
                pending.extend_from_slice(&bytes);
                let text = take_utf8(&mut pending);
                if !text.is_empty() {
                    on_event
                        .send(json!({ "t": "chunk", "d": text }))
                        .map_err(|e| format!("channel: {e}"))?;
                }
            }
            Ok(None) => break,
            Err(e) => {
                let _ = on_event.send(json!({ "t": "error", "status": 0, "body": format!("شبکه: {e}") }));
                return Err(format!("شبکه: {e}"));
            }
        }
    }
    if !pending.is_empty() {
        let _ = on_event.send(json!({ "t": "chunk", "d": String::from_utf8_lossy(&pending).to_string() }));
    }
    let _ = on_event.send(json!({ "t": "end" }));
    Ok(())
}

/// Streaming bridge (v3): POSTs to a streaming action (chat_stream,
/// agent_stream, agent_step_stream) and forwards the raw SSE text to the
/// webview chunk by chunk over a Tauri Channel. Cancel with `api_cancel(id)`.
#[tauri::command]
async fn api_stream(
    inflight: State<'_, Inflight>,
    id: String,
    action: String,
    body: Option<String>,
    on_event: Channel<Value>,
) -> Result<(), String> {
    let url = api_url(&action);
    cancellable(&inflight, Some(id), do_stream(url, body, on_event)).await
}

/// Aborts an in-flight `api` / `api_stream` call. Returns true if one was running.
#[tauri::command]
fn api_cancel(inflight: State<'_, Inflight>, id: String) -> bool {
    match inflight.remove(&id) {
        Some(handle) => {
            handle.abort();
            true
        }
        None => false,
    }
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
        .manage(Inflight::default())
        .invoke_handler(tauri::generate_handler![
            api, api_stream, api_cancel, ws_list, ws_read, ws_write, ws_mkdir, ws_delete, device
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
    fn utf8_chunks_are_reassembled() {
        let text = "سلام دنیا ✓";
        let bytes = text.as_bytes();
        for cut in 1..bytes.len() {
            let mut buf: Vec<u8> = bytes[..cut].to_vec();
            let mut out = take_utf8(&mut buf);
            buf.extend_from_slice(&bytes[cut..]);
            out.push_str(&take_utf8(&mut buf));
            assert_eq!(out, text, "cut at {cut}");
            assert!(buf.is_empty());
        }
    }

    #[test]
    fn api_url_and_query_are_sanitised() {
        assert_eq!(api_url("chat_stream"), format!("{BASE}/api/app?action=chat_stream"));
        assert_eq!(api_url("x&token=1"), format!("{BASE}/api/app?action=xtoken1"));
        let q = json!({ "conversation_id": "a b/ج", "n": 3, "bad&": "x", "skip": null });
        let url = with_query(api_url("messages"), Some(&q));
        assert!(url.contains("&conversation_id=a%20b%2F%D8%AC"));
        assert!(url.contains("&n=3"));
        assert!(url.contains("&bad=x"));
        assert!(!url.contains("skip"));
    }

    #[test]
    fn cancellable_aborts_and_passes_through() {
        tauri::async_runtime::block_on(async {
            let inflight = std::sync::Arc::new(Inflight::default());
            // Without an id the future runs inline.
            let v: Result<u8, String> = cancellable(&inflight, None, async { Ok(7u8) }).await;
            assert_eq!(v.unwrap(), 7);
            // With an id: a long task, cancelled from another task.
            let inf2 = inflight.clone();
            let canceller = tauri::async_runtime::spawn(async move {
                for _ in 0..200 {
                    if let Some(h) = inf2.remove("r1") {
                        h.abort();
                        return true;
                    }
                    std::thread::sleep(Duration::from_millis(5));
                }
                false
            });
            let r: Result<(), String> = cancellable(&inflight, Some("r1".into()), async {
                for _ in 0..2000 {
                    tauri::async_runtime::spawn(async {}).await.ok();
                    std::thread::sleep(Duration::from_millis(5));
                }
                Ok(())
            })
            .await;
            assert!(canceller.await.unwrap());
            assert_eq!(r.unwrap_err(), CANCELLED);
        });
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
