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

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct AppSettings {
    #[serde(default = "default_providers")]
    pub providers: HashMap<String, ProviderSettings>,
    #[serde(default = "default_true")]
    pub auto_update: bool,
    #[serde(default = "default_true")]
    pub task_mcp: bool,
    #[serde(default = "default_true")]
    pub auto_archive: bool,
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
    "stable".into()
}
fn default_update_repo() -> String {
    "Xiao-Yang6666/TernDock".into()
}

impl Default for AppSettings {
    fn default() -> Self {
        Self {
            providers: default_providers(),
            auto_update: true,
            task_mcp: true,
            auto_archive: true,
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
    #[serde(skip)]
    pub directory: String,
    #[serde(default)]
    pub enabled: bool,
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

pub fn load(path: &Path) -> AppSettings {
    fs::read(path)
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .map(|mut value: AppSettings| {
            value.normalize();
            value
        })
        .unwrap_or_default()
}
pub fn save(path: &Path, value: &AppSettings) -> Result<(), String> {
    let parent = path.parent().ok_or("设置目录无效")?;
    fs::create_dir_all(parent).map_err(|e| e.to_string())?;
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
