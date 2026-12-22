use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{
    collections::HashMap,
    fs,
    path::{Path, PathBuf},
};

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
pub struct ProviderSettings {
    #[serde(default = "default_true")]
    pub enabled: bool,
    #[serde(default)]
    pub executable: String,
    #[serde(default)]
    pub default_model: String,
}

fn default_true() -> bool {
    true
}

#[derive(Serialize, Deserialize, Clone, Copy, Debug, Default, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum Theme {
    Light,
    System,
    #[default]
    #[serde(other)]
    Dark,
}

#[derive(Serialize, Deserialize, Clone, Copy, Debug, Default, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum Accent {
    Sky,
    Iris,
    Amber,
    #[default]
    #[serde(other)]
    Mint,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(default)]
pub struct Appearance {
    pub theme: Theme,
    pub accent: Accent,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct AppSettings {
    #[serde(default)]
    pub appearance: Appearance,
    #[serde(default = "default_providers")]
    pub providers: HashMap<String, ProviderSettings>,
    #[serde(default = "default_true")]
    pub auto_update: bool,
    #[serde(default = "default_true")]
    pub task_mcp: bool,
    #[serde(default = "default_true")]
    pub auto_archive: bool,
    #[serde(default = "default_true")]
    pub archive_git: bool,
    #[serde(default = "default_true")]
    pub git_history: bool,
    #[serde(default = "default_update_channel")]
    pub update_channel: String,
    #[serde(default = "default_update_repo")]
    pub update_repo: String,
    #[serde(default)]
    pub plugin_dir: String,
    #[serde(default)]
    pub enabled_plugins: Vec<String>,
}

fn provider(enabled: bool) -> ProviderSettings {
    ProviderSettings {
        enabled,
        executable: String::new(),
        default_model: String::new(),
    }
}
fn default_providers() -> HashMap<String, ProviderSettings> {
    [
        ("codex".into(), provider(true)),
        ("claude".into(), provider(true)),
        ("agy".into(), provider(true)),
    ]
    .into_iter()
    .collect()
}
fn default_update_channel() -> String {
    if env!("CARGO_PKG_VERSION").contains('-') {
        "beta"
    } else {
        "stable"
    }
    .into()
}
fn default_update_repo() -> String {
    "Xiao-Yang6666/TernDock".into()
}

impl Default for AppSettings {
    fn default() -> Self {
        Self {
            appearance: Appearance::default(),
            providers: default_providers(),
            auto_update: true,
            task_mcp: true,
            auto_archive: true,
            archive_git: true,
            git_history: true,
            update_channel: default_update_channel(),
            update_repo: default_update_repo(),
            plugin_dir: String::new(),
            enabled_plugins: Vec::new(),
        }
    }
}
impl AppSettings {
    pub fn normalize(&mut self) {
        for name in ["codex", "claude", "agy"] {
            self.providers
                .entry(name.into())
                .or_insert_with(|| provider(true));
        }
        self.update_channel = match self.update_channel.as_str() {
            "beta" => "beta".into(),
            _ => "stable".into(),
        };
        self.update_repo = self.update_repo.trim().trim_matches('/').to_owned();
        if self.update_repo.is_empty() || !self.update_repo.contains('/') {
            self.update_repo = default_update_repo();
        }
        self.enabled_plugins.sort();
        self.enabled_plugins.dedup();
    }
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct PluginManifest {
    pub id: String,
    pub name: String,
    pub version: String,
    #[serde(default)]
    pub description: String,
    #[serde(default = "default_plugin_kind")]
    pub kind: String,
    #[serde(default)]
    pub capabilities: Vec<String>,
    #[serde(default)]
    pub command: String,
    #[serde(default)]
    pub prompts: Vec<String>,
    #[serde(default)]
    pub sidebar: Option<Sidebar>,
    #[serde(skip)]
    pub directory: String,
    #[serde(default)]
    pub enabled: bool,
}
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(default)]
pub struct Sidebar {
    pub side: String,
    pub group: String,
    pub icon: String,
    pub order: i32,
    pub content: String,
}
fn default_plugin_kind() -> String {
    "panel".into()
}

fn valid_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 80
        && id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || "._-".contains(c))
}

pub fn load(path: &Path) -> (AppSettings, Option<String>) {
    let bytes = match fs::read(path) {
        Ok(bytes) => bytes,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            return (AppSettings::default(), None);
        }
        Err(e) => {
            return (
                AppSettings::default(),
                Some(format!("无法读取设置，已临时使用默认值 · {e}")),
            );
        }
    };
    match serde_json::from_slice::<AppSettings>(&bytes) {
        Ok(mut settings) => {
            settings.normalize();
            (settings, None)
        }
        Err(_) => (
            AppSettings::default(),
            Some("设置文件损坏，已临时使用默认值。保存时会备份原文件。".into()),
        ),
    }
}
pub fn save(path: &Path, value: &AppSettings) -> Result<(), String> {
    let parent = path.parent().ok_or("设置目录无效")?;
    fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    match fs::read(path) {
        Ok(bytes) if serde_json::from_slice::<AppSettings>(&bytes).is_err() => {
            let backup = parent.join(format!("settings-invalid-{}.json", uuid::Uuid::new_v4()));
            fs::write(backup, bytes).map_err(|e| format!("无法备份原设置，已取消保存 · {e}"))?;
        }
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => return Err(e.to_string()),
        _ => {}
    }
    let temp = path.with_extension("json.tmp");
    fs::write(
        &temp,
        serde_json::to_vec_pretty(value).map_err(|e| e.to_string())?,
    )
    .map_err(|e| e.to_string())?;
    fs::rename(temp, path).map_err(|e| e.to_string())
}
pub fn plugin_root(settings: &AppSettings, app_data: &Path) -> PathBuf {
    if settings.plugin_dir.trim().is_empty() {
        app_data.join("plugins")
    } else {
        PathBuf::from(&settings.plugin_dir)
    }
}
pub fn scan_plugins(root: &Path, enabled: &[String]) -> Vec<PluginManifest> {
    let Ok(entries) = fs::read_dir(root) else {
        return Vec::new();
    };
    let mut found = Vec::new();
    for entry in entries.flatten() {
        let dir = entry.path();
        if !dir.is_dir() {
            continue;
        }
        let path = dir.join("plugin.json");
        if !path
            .metadata()
            .is_ok_and(|m| m.is_file() && m.len() <= 65536)
        {
            continue;
        }
        let Ok(bytes) = fs::read(&path) else { continue };
        let Ok(mut manifest) = serde_json::from_slice::<PluginManifest>(&bytes) else {
            continue;
        };
        if manifest.id == "git-history"
            || manifest.kind == "builtin"
            || found
                .iter()
                .any(|other: &PluginManifest| other.id == manifest.id)
            || !valid_id(&manifest.id)
            || manifest.name.trim().is_empty()
            || manifest.version.trim().is_empty()
        {
            continue;
        }
        manifest
            .prompts
            .retain(|s| !s.trim().is_empty() && s.chars().count() <= 500);
        manifest.prompts.truncate(8);
        manifest.directory = dir.to_string_lossy().to_string();
        manifest.enabled = enabled.iter().any(|id| id == &manifest.id);
        found.push(manifest);
    }
    found.sort_by_cached_key(|item| item.name.to_lowercase());
    found
}

pub fn as_value(value: &AppSettings) -> Value {
    serde_json::to_value(value).unwrap_or_else(|_| Value::Null)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn damaged_settings_are_preserved_before_replacement() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("settings.json");
        fs::write(&path, b"{bad").unwrap();
        let (cfg, warning) = load(&path);
        assert!(warning.is_some());
        save(&path, &cfg).unwrap();
        assert!(load(&path).1.is_none());
        assert!(
            fs::read_dir(dir.path())
                .unwrap()
                .flatten()
                .any(|f| fs::read(f.path()).unwrap() == b"{bad")
        );
    }

    #[test]
    fn appearance_is_backward_compatible() {
        for input in [
            r#"{"auto_archive":false}"#,
            r#"{"auto_archive":false,"appearance":{"theme":"unknown","accent":"other"}}"#,
        ] {
            let cfg: AppSettings = serde_json::from_str(input).unwrap();
            assert_eq!(cfg.appearance.theme, Theme::Dark);
            assert_eq!(cfg.appearance.accent, Accent::Mint);
            assert!(!cfg.auto_archive);
        }
    }
}
