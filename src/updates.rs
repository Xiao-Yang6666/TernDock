use crate::{Result, Store, err, terminal::Terminals};
use serde_json::{Value, json};
use std::time::Duration;
#[cfg(target_os = "linux")]
use tauri::Manager;
use tauri::{AppHandle, State, ipc::Channel};
use tauri_plugin_updater::UpdaterExt;

fn endpoint(tag: &str) -> Result<tauri::Url> {
    if !tag.starts_with('v')
        || tag.len() > 80
        || !tag
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b".-+".contains(&b))
    {
        return Err("无效的发布版本".into());
    }
    format!("https://github.com/Xiao-Yang6666/TernDock/releases/download/{tag}/latest.json")
        .parse()
        .map_err(err)
}

fn idle(state: &Store, terminals: &Terminals) -> Result<()> {
    let dock = state.lock().map_err(err)?;
    if !dock.stops.is_empty() || !dock.summaries.is_empty() || terminals.has_sessions()? {
        return Err("请先结束运行中的任务、摘要和终端，再安装更新".into());
    }
    Ok(())
}

#[tauri::command]
pub async fn install_update(
    app: AppHandle,
    state: State<'_, Store>,
    terminals: State<'_, Terminals>,
    tag: String,
    progress: Channel<Value>,
) -> Result<()> {
    #[cfg(target_os = "linux")]
    if app.env().appimage.is_none() {
        return Err("请从发布页下载 deb 包，使用系统软件管理器升级".into());
    }
    idle(&state, &terminals)?;
    let updater = app
        .updater_builder()
        .endpoints(vec![endpoint(&tag)?])
        .map_err(err)?
        .timeout(Duration::from_secs(120))
        .build()
        .map_err(err)?;
    let update = updater
        .check()
        .await
        .map_err(err)?
        .ok_or("没有适用于当前系统的更新")?;
    let url = &update.download_url;
    if format!("v{}", update.version) != tag
        || url.scheme() != "https"
        || url.host_str() != Some("github.com")
        || !url
            .path()
            .starts_with(&format!("/Xiao-Yang6666/TernDock/releases/download/{tag}/"))
    {
        return Err("版本或安装包来源不一致，已取消更新".into());
    }
    let mut received = 0;
    let bytes = update
        .download(
            |size, total| {
                received += size;
                let _ = progress.send(json!({"received":received,"total":total}));
            },
            || {},
        )
        .await
        .map_err(err)?;
    idle(&state, &terminals)?;
    let _ = progress.send(json!({"verified":true}));
    update.install(bytes).map_err(err)?;
    app.restart()
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn fixed_release_origin() {
        assert!(
            endpoint("v0.2.0-beta.2")
                .unwrap()
                .path()
                .ends_with("/v0.2.0-beta.2/latest.json")
        );
        for t in ["../x", "v1/../../", "v1?x", "v1#", "https://example.com"] {
            assert!(endpoint(t).is_err());
        }
    }
}
