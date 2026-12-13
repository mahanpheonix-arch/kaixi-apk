use std::time::Duration;

// Backend lives in Rust: the token never enters the webview and there is no
// CORS concern (requests are made from the native side).
const BASE: &str = "https://kaixi-ai-bot.vercel.app";
const TOKEN: &str = "__APP_TOKEN__";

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

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![api])
        .run(tauri::generate_context!())
        .expect("error while building tauri application");
}
