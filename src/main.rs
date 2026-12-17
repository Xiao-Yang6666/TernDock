#![cfg_attr(windows, windows_subsystem = "windows")]
mod provider;
mod settings;
mod workspace;
mod mcp;

use rusqlite::{Connection, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    path::PathBuf,
    sync::Mutex,
    time::{SystemTime, UNIX_EPOCH},
};
use tauri::{Manager, State, ipc::Channel};
use tokio::sync::oneshot;

type Result<T> = std::result::Result<T, String>;
fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}
fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}
#[derive(Serialize, Deserialize, Clone, Debug)]
struct Entry {
    role: String,
    agent: String,
    text: String,
    #[serde(default)]
    event_aware: bool,
}
#[derive(Serialize, Deserialize, Clone, Debug)]
struct Session {
    id: String,
    seen: usize,
}
#[derive(Serialize, Deserialize, Clone, Debug)]
struct Chat {
    id: String,
    title: String,
    dir: String,
    agent: String,
    status: String,
    updated: u64,
    messages: Vec<Entry>,
    sessions: HashMap<String, Session>,
    #[serde(default)]
    models: HashMap<String, String>,
}
impl Chat {
    fn new(dir: String, agent: String) -> Chat {
        Chat {
            id: uuid::Uuid::new_v4().to_string(),
            title: "新对话".into(),
            dir,
            agent,
            status: "todo".into(),
            updated: now(),
            messages: vec![],
            sessions: HashMap::new(),
            models: HashMap::new(),
        }
    }
    fn set_model(&mut self, value: &str) -> Result<()> {
        let value = value.trim();
        if value.is_empty() {
            self.models.remove(&self.agent);
        } else {
            if !provider::valid_model(value) {
                return Err("模型 ID 无效".into());
            }
            self.models.insert(self.agent.clone(), value.to_owned());
        }
        Ok(())
    }
    fn push(&mut self, role: &str, text: String) {
        self.messages.push(Entry {
            role: role.into(),
            agent: self.agent.clone(),
            text,
            event_aware: true,
        });
    }
    // Only project old 0.1.0 replies for viewing and handoff. Never save
    // inferred corrections to the original database rows.
    fn for_display(mut self) -> Self {
        for m in &mut self.messages {
            if m.event_aware || m.agent != "codex" || m.role != "assistant" {
                continue;
            }
            if let Some((first, second)) = m.text.split_once("\n\n")
                && first == second
                && !first.contains('\n')
                && !first.is_empty()
            {
                m.text.truncate(first.len());
            }
        }
        self
    }
    fn save(&mut self, db: &Connection) -> Result<()> {
        self.updated = now();
        db.execute("INSERT OR REPLACE INTO chats(id,title,dir,agent,status,updated,data) VALUES(?,?,?,?,?,?,?)",
            params![self.id,self.title,self.dir,self.agent,self.status,self.updated,serde_json::to_string(&self).map_err(err)?]).map_err(err)?;
        Ok(())
    }
}
struct Dock {
    db: Connection,
    stops: HashMap<String, Option<oneshot::Sender<()>>>,
    processes: HashMap<String, provider::SharedProcess>,
    settings: settings::AppSettings,
    settings_path: Option<PathBuf>,
    app_data_dir: PathBuf,
}
impl Dock {
    fn init(db: Connection) -> Result<Self> {
        Self::init_with_settings(db, None)
    }
    fn init_with_settings(db: Connection, settings_path: Option<PathBuf>) -> Result<Self> {
        db.execute_batch("CREATE TABLE IF NOT EXISTS chats (id TEXT PRIMARY KEY,title TEXT,dir TEXT,agent TEXT,status TEXT,updated INTEGER,data TEXT);
        CREATE INDEX IF NOT EXISTS recent ON chats(updated DESC);
        CREATE TABLE IF NOT EXISTS questions (id TEXT PRIMARY KEY, chat_id TEXT NOT NULL, question TEXT NOT NULL, answer TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'open', created INTEGER NOT NULL, updated INTEGER NOT NULL);").map_err(err)?;
        let dock = Self {
            db,
            stops: HashMap::new(),
            processes: HashMap::new(),
            settings: settings_path
                .as_deref()
                .map(settings::load)
                .unwrap_or_default(),
            app_data_dir: settings_path
                .as_ref()
                .and_then(|path| path.parent().map(PathBuf::from))
                .unwrap_or_default(),
            settings_path,
        };
        provider::set_executable_overrides(
            dock.settings
                .providers
                .iter()
                .map(|(name, config)| (name.clone(), config.executable.clone())),
        );
        let interrupted: Vec<String> = dock
            .db
            .prepare("SELECT id FROM chats WHERE status='running'")
            .map_err(err)?
            .query_map([], |r| r.get(0))
            .map_err(err)?
            .collect::<rusqlite::Result<_>>()
            .map_err(err)?;
        for id in interrupted {
            let mut chat = dock.load(&id)?;
            chat.status = "waiting".into();
            chat.push("error", "上次执行已中断，请先核对工作区再继续。".into());
            chat.save(&dock.db)?;
        }
        Ok(dock)
    }
    fn load(&self, id: &str) -> Result<Chat> {
        let data: String = self
            .db
            .query_row("SELECT data FROM chats WHERE id=?", [id], |r| r.get(0))
            .map_err(err)?;
        serde_json::from_str(&data).map_err(err)
    }
    fn idle(&self, id: &str) -> Result<Chat> {
        if self.stops.contains_key(id) {
            return Err("请先停止当前执行".into());
        }
        self.load(id)
    }
}
type Store = Mutex<Dock>;

// Only list one level inside the project chosen for this conversation.
// Do not follow symlinks or enumerate the contents of other projects.
fn children(root: &std::path::Path, relative: &str) -> Result<Vec<Value>> {
    let real = workspace::resolve(root, relative)?;
    let mut rows = Vec::new();
    for entry in std::fs::read_dir(real).map_err(err)? {
        let entry = entry.map_err(err)?;
        let name = entry.file_name().to_string_lossy().to_string();
        let kind = entry.file_type().map_err(err)?;
        if name == ".git" || kind.is_symlink() {
            continue;
        }
        if kind.is_dir() || kind.is_file() {
            rows.push((!kind.is_dir(), name));
        }
    }
    rows.sort_by_cached_key(|(file, name)| (*file, name.to_lowercase()));
    Ok(rows
        .into_iter()
        .map(|(file, name)| json!({"name":name,"folder":!file}))
        .collect())
}

fn project(state: &State<'_, Store>, id: &str) -> Result<String> {
    state
        .lock()
        .map_err(err)?
        .db
        .query_row("SELECT dir FROM chats WHERE id=?", [id], |row| row.get(0))
        .map_err(err)
}
#[tauri::command]
async fn files(state: State<'_, Store>, id: String, relative: String) -> Result<Vec<Value>> {
    let dir = project(&state, &id)?;
    tauri::async_runtime::spawn_blocking(move || children(std::path::Path::new(&dir), &relative))
        .await
        .map_err(err)?
}
#[tauri::command]
async fn read_file(state: State<'_, Store>, id: String, relative: String) -> Result<Value> {
    let dir = project(&state, &id)?;
    tauri::async_runtime::spawn_blocking(move || {
        workspace::preview(std::path::Path::new(&dir), &relative)
    })
    .await
    .map_err(err)?
}
#[tauri::command]
async fn git_status(state: State<'_, Store>, id: String) -> Result<Value> {
    workspace::status(&project(&state, &id)?).await
}
#[tauri::command]
async fn git_file(
    state: State<'_, Store>,
    id: String,
    relative: String,
    action: String,
) -> Result<Value> {
    workspace::git_file(&project(&state, &id)?, &relative, &action).await
}
#[tauri::command]
async fn codex_models() -> Vec<String> {
    tauri::async_runtime::spawn_blocking(provider::codex_models)
        .await
        .unwrap_or_default()
}
#[tauri::command]
fn overview(state: State<Store>) -> Result<Value> {
    let dock = state.lock().map_err(err)?;
    let mut stmt = dock
        .db
        .prepare("SELECT id,title,dir,agent,status,updated FROM chats ORDER BY updated DESC")
        .map_err(err)?;
    let rows=stmt.query_map([],|r|Ok(json!({
        "id":r.get::<_,String>(0)?,"title":r.get::<_,String>(1)?,"dir":r.get::<_,String>(2)?,
        "agent":r.get::<_,String>(3)?,"status":r.get::<_,String>(4)?,"updated":r.get::<_,u64>(5)?
    }))).map_err(err)?.collect::<rusqlite::Result<Vec<_>>>().map_err(err)?;
    let agents: Vec<_> = provider::PROVIDERS
        .into_iter()
        .filter(|p| {
            dock.settings
                .providers
                .get(*p)
                .is_none_or(|config| config.enabled)
        })
        .filter(|p| provider::executable(p).is_some())
        .collect();
    let agent_status: Vec<_> = provider::PROVIDERS
        .into_iter()
        .map(provider::status)
        .collect();
    Ok(json!({"chats":rows,"agents":agents,"agent_status":agent_status}))
}

#[tauri::command]
fn agent_status(state: State<Store>) -> Result<Vec<Value>> {
    let dock = state.lock().map_err(err)?;
    Ok(provider::PROVIDERS
        .into_iter()
        .map(|name| {
            let mut value = provider::status(name);
            let enabled = dock
                .settings
                .providers
                .get(name)
                .is_none_or(|config| config.enabled);
            if let Value::Object(ref mut object) = value {
                object.insert("enabled".into(), Value::Bool(enabled));
            }
            value
        })
        .collect())
}

#[tauri::command]
async fn models(provider: String) -> Result<Vec<String>> {
    if !provider::PROVIDERS.contains(&provider.as_str()) {
        return Err("未知执行端".into());
    }
    tauri::async_runtime::spawn_blocking(move || provider::configured_models(&provider))
        .await
        .map_err(err)
}

#[tauri::command]
fn refresh_agents() {
    provider::refresh_executables();
}

fn persist_settings(dock: &mut Dock) -> Result<()> {
    if let Some(path) = &dock.settings_path {
        settings::save(path, &dock.settings)?;
    }
    provider::set_executable_overrides(
        dock.settings
            .providers
            .iter()
            .map(|(name, config)| (name.clone(), config.executable.clone())),
    );
    Ok(())
}

#[tauri::command]
fn settings_get(state: State<Store>) -> Result<Value> {
    let dock = state.lock().map_err(err)?;
    let root = settings::plugin_root(&dock.settings, &dock.app_data_dir);
    Ok(
        json!({"settings": settings::as_value(&dock.settings), "plugins": settings::scan_plugins(&root, &dock.settings.enabled_plugins)}),
    )
}

#[tauri::command]
fn settings_save(
    state: State<Store>,
    auto_update: Option<bool>,
    update_channel: Option<String>,
    update_repo: Option<String>,
    plugin_dir: Option<String>,
    provider: Option<String>,
    provider_enabled: Option<bool>,
    provider_executable: Option<String>,
    provider_model: Option<String>,
) -> Result<Value> {
    let mut dock = state.lock().map_err(err)?;
    if let Some(value) = auto_update {
        dock.settings.auto_update = value;
    }
    if let Some(value) = update_channel {
        dock.settings.update_channel = value;
    }
    if let Some(value) = update_repo {
        dock.settings.update_repo = value;
    }
    if let Some(value) = plugin_dir {
        dock.settings.plugin_dir = value;
    }
    if let Some(name) = provider {
        if !provider::PROVIDERS.contains(&name.as_str()) {
            return Err("未知执行端".into());
        }
        let config = dock.settings.providers.entry(name).or_default();
        if let Some(value) = provider_enabled {
            config.enabled = value;
        }
        if let Some(value) = provider_executable {
            config.executable = value;
        }
        if let Some(value) = provider_model {
            config.default_model = value;
        }
    }
    dock.settings.normalize();
    persist_settings(&mut dock)?;
    Ok(settings::as_value(&dock.settings))
}

#[tauri::command]
fn plugin_toggle(
    state: State<Store>,
    id: String,
    enabled: bool,
) -> Result<Vec<settings::PluginManifest>> {
    let mut dock = state.lock().map_err(err)?;
    if !settings::scan_plugins(
        &settings::plugin_root(&dock.settings, &dock.app_data_dir),
        &dock.settings.enabled_plugins,
    )
    .iter()
    .any(|plugin| plugin.id == id)
    {
        return Err("找不到插件清单".into());
    }
    dock.settings.enabled_plugins.retain(|value| value != &id);
    if enabled {
        dock.settings.enabled_plugins.push(id);
    }
    dock.settings.normalize();
    persist_settings(&mut dock)?;
    Ok(settings::scan_plugins(
        &settings::plugin_root(&dock.settings, &dock.app_data_dir),
        &dock.settings.enabled_plugins,
    ))
}
fn check_agent(agent: &str) -> Result<()> {
    if !provider::PROVIDERS.contains(&agent) {
        return Err("未知执行端".into());
    }
    Ok(())
}
#[tauri::command]
fn create(state: State<Store>, dir: String, agent: String, model: Option<String>) -> Result<Chat> {
    check_agent(&agent)?;
    let path = std::path::Path::new(&dir);
    if !path.is_absolute() || !path.is_dir() {
        return Err("请选择有效的项目文件夹".into());
    }
    let mut chat = Chat::new(dir, agent);
    let selected_model = model.filter(|value| !value.trim().is_empty()).or_else(|| {
        state.lock().ok().and_then(|dock| {
            dock.settings
                .providers
                .get(&chat.agent)
                .map(|config| config.default_model.clone())
        })
    });
    chat.set_model(selected_model.as_deref().unwrap_or_default())?;
    chat.save(&state.lock().map_err(err)?.db)?;
    Ok(chat)
}
#[tauri::command]
fn history(state: State<Store>, id: String) -> Result<Chat> {
    state.lock().map_err(err)?.load(&id).map(Chat::for_display)
}
#[tauri::command]
fn change(state: State<Store>, id: String, field: String, value: String) -> Result<()> {
    let mut dock = state.lock().map_err(err)?;
    let mut chat = dock.idle(&id)?;
    match field.as_str() {
        "title" if !value.trim().is_empty() => chat.title = value.trim().chars().take(80).collect(),
        "status" if ["todo", "waiting", "done"].contains(&value.as_str()) => chat.status = value,
        "agent" => {
            check_agent(&value)?;
            dock.processes
                .retain(|key, _| !key.starts_with(&(id.clone() + "\0")));
            chat.agent = value;
        }
        "model" => {
            dock.processes
                .retain(|key, _| !key.starts_with(&(id.clone() + "\0" + &chat.agent + "\0")));
            chat.set_model(&value)?;
        }
        "reset" => {
            chat.sessions.remove(&chat.agent);
            dock.processes
                .retain(|key, _| !key.starts_with(&(id.clone() + "\0")));
        }
        "delete" => {
            dock.processes
                .retain(|key, _| !key.starts_with(&(id.clone() + "\0")));
            dock.db
                .execute("DELETE FROM chats WHERE id=?", [id])
                .map_err(err)?;
            return Ok(());
        }
        _ => return Err("不支持的修改".into()),
    }
    chat.save(&dock.db)
}
#[tauri::command]
fn stop(state: State<Store>, id: String) -> Result<()> {
    let mut dock = state.lock().map_err(err)?;
    if let Some(tx) = dock.stops.get_mut(&id).and_then(Option::take) {
        let _ = tx.send(());
    }
    Ok(())
}

#[tauri::command]
fn questions(state: State<Store>, chat_id: Option<String>) -> Result<Vec<Value>> {
    let dock = state.lock().map_err(err)?;
    let mut stmt = dock
        .db
        .prepare("SELECT id,chat_id,question,answer,status,created,updated FROM questions WHERE (?1 IS NULL OR chat_id=?1) ORDER BY updated DESC")
        .map_err(err)?;
    stmt.query_map([chat_id], |row| {
        Ok(json!({"id":row.get::<_,String>(0)?,"chat_id":row.get::<_,String>(1)?,"question":row.get::<_,String>(2)?,"answer":row.get::<_,String>(3)?,"status":row.get::<_,String>(4)?,"created":row.get::<_,u64>(5)?,"updated":row.get::<_,u64>(6)?}))
    })
    .map_err(err)?
    .collect::<rusqlite::Result<Vec<_>>>()
    .map_err(err)
}

#[tauri::command]
fn create_question(state: State<Store>, chat_id: String, question: String) -> Result<Value> {
    if question.trim().is_empty() { return Err("问题不能为空".into()); }
    let dock = state.lock().map_err(err)?;
    let id = uuid::Uuid::new_v4().to_string();
    let time = now();
    dock.db.execute("INSERT INTO questions(id,chat_id,question,created,updated) VALUES(?,?,?,?,?)", params![id, chat_id, question.trim(), time, time]).map_err(err)?;
    Ok(json!({"id":id,"status":"open"}))
}

#[tauri::command]
fn answer_question(state: State<Store>, id: String, answer: String) -> Result<()> {
    let dock = state.lock().map_err(err)?;
    let changed = dock.db.execute("UPDATE questions SET answer=?,status='answered',updated=? WHERE id=?", params![answer.trim(), now(), id]).map_err(err)?;
    if changed == 0 { return Err("找不到这个问题".into()); }
    Ok(())
}
#[tauri::command]
async fn send(
    state: State<'_, Store>,
    id: String,
    text: String,
    context: String,
    events: Channel<Value>,
) -> Result<Chat> {
    if text.trim().is_empty() || context.chars().count() > 12000 {
        return Err("消息为空或交接内容过长".into());
    }
    let (cancel, mut signal) = oneshot::channel();
    let mut chat = {
        let mut dock = state.lock().map_err(err)?;
        let mut chat = dock.idle(&id)?;
        if chat.messages.is_empty() && chat.title == "新对话" {
            chat.title = text
                .split_whitespace()
                .collect::<Vec<_>>()
                .join(" ")
                .chars()
                .take(36)
                .collect()
        }
        if !context.trim().is_empty() {
            chat.push("handoff", context.clone());
        }
        chat.push("user", text.clone());
        chat.status = "running".into();
        chat.save(&dock.db)?;
        dock.stops.insert(id.clone(), Some(cancel));
        chat
    };
    let _ = events.send(json!({"activity":"正在启动","text":""}));
    let prompt = if context.trim().is_empty() {
        text
    } else {
        format!(
            "以下是本任务的历史记录，仅供参考。以当前工作区和最新要求为准。\n<previous>\n{context}\n</previous>\n当前请求：\n{text}"
        )
    };
    let session = chat.sessions.get(&chat.agent).map(|s| s.id.as_str());
    let model = chat.models.get(&chat.agent).map(String::as_str);
    let process_key = format!("{}\0{}\0{}", id, chat.agent, model.unwrap_or_default());
    let (persistent, startup_error) = if matches!(chat.agent.as_str(), "claude" | "agy") {
        let existing = state
            .lock()
            .map_err(err)?
            .processes
            .get(&process_key)
            .cloned();
        if let Some(process) = existing {
            (Some(process), None)
        } else {
            match provider::start_persistent(&chat.agent, &chat.dir, session, model).await {
                Ok(process) => {
                    state
                        .lock()
                        .map_err(err)?
                        .processes
                        .insert(process_key.clone(), process.clone());
                    (Some(process), None)
                }
                Err(message) => (None, Some(message)),
            }
        }
    } else {
        (None, None)
    };
    let persistent_mode = persistent.is_some();
    let mut partial = String::new();
    let result = if let Some(message) = startup_error {
        Err(message)
    } else {
        async {
          if let Some(process) = persistent {
            provider::persistent_turn(&process, &prompt, &mut signal, |answer, activity| {
                partial = answer.to_string();
                let _ = events.send(json!({"activity":activity,"text":answer}));
            })
            .await
          } else {
            tokio::select! {
                _=&mut signal=>Err("已停止。已产生的文件变更仍在工作区。".to_owned()),
                response=provider::execute(&chat.agent,&chat.dir,session,model,&prompt,|answer,activity|{
                    partial=answer.to_string();
                    let _=events.send(json!({"activity":activity,"text":answer}));
                })=>response
            }
          }
        }.await
    };
    chat.status = "waiting".into();
    match result {
        Ok(out) => {
            if !out.text.trim().is_empty() {
                chat.push("assistant", out.text)
            }
            if let Some(error) = out.error {
                chat.push("error", error)
            } else if let Some(sid) = out
                .session
                .or_else(|| chat.sessions.get(&chat.agent).map(|s| s.id.clone()))
            {
                chat.sessions.insert(
                    chat.agent.clone(),
                    Session {
                        id: sid,
                        seen: chat.messages.len(),
                    },
                );
            }
        }
        Err(msg) => {
            if persistent_mode {
                let mut dock = state.lock().map_err(err)?;
                dock.processes.remove(&process_key);
            }
            if !partial.is_empty() {
                chat.push("assistant", partial)
            }
            chat.push("error", msg)
        }
    }
    let mut dock = state.lock().map_err(err)?;
    dock.stops.remove(&id);
    chat.save(&dock.db)?;
    Ok(chat)
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    if args.get(1).map(String::as_str) == Some("--mcp") {
        let Some(path) = args.get(2) else {
            eprintln!("用法：TernDock --mcp <workspace.sqlite>");
            std::process::exit(2);
        };
        if let Err(message) = mcp::run_stdio(std::path::Path::new(path)) {
            eprintln!("MCP 启动失败：{message}");
            std::process::exit(1);
        }
        return;
    }
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            let dir = app.path().app_data_dir()?;
            #[cfg(debug_assertions)]
            let dir = std::env::var_os("TERNDOCK_TEST_DIR")
                .map(std::path::PathBuf::from)
                .unwrap_or(dir);
            std::fs::create_dir_all(&dir)?;
            let lock = std::fs::File::create(dir.join("workspace.lock"))?;
            lock.try_lock()
                .map_err(|_| std::io::Error::other("此工作空间已在其他窗口打开"))?;
            app.manage(lock);
            let db = Connection::open(dir.join("workspace.sqlite"))?;
            let dock = Dock::init_with_settings(db, Some(dir.join("settings.json")))
                .map_err(std::io::Error::other)?;
            app.manage(Mutex::new(dock));
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            overview,
            agent_status,
            models,
            refresh_agents,
            settings_get,
            settings_save,
            plugin_toggle,
            create,
            history,
            change,
            send,
            stop,
            questions,
            create_question,
            answer_question,
            files,
            read_file,
            git_status,
            git_file,
            codex_models
        ])
        .run(tauri::generate_context!())
        .expect("无法启动 TernDock");
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn legacy_display_is_scoped_to_old_codex_messages() {
        let mut c = Chat::new("project".into(), "codex".into());
        let old: Entry = serde_json::from_value(
            json!({"agent":"codex","role":"assistant","text":"你好\n\n你好"}),
        )
        .unwrap();
        c.messages.push(old);
        c.push("assistant", "你好\n\n你好".into());
        let display = c.clone().for_display();
        assert_eq!(display.messages[0].text, "你好");
        assert_eq!(display.messages[1].text, "你好\n\n你好");
        assert_eq!(c.messages[0].text, "你好\n\n你好");
    }
    #[test]
    fn file_tree_stays_inside_workspace() {
        let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR"));
        assert!(children(root, "../").is_err());
        assert!(
            children(root, "src")
                .unwrap()
                .iter()
                .any(|row| row["name"] == "main.rs")
        );
        assert!(
            children(root, "")
                .unwrap()
                .iter()
                .all(|row| row["name"] != ".git")
        );
    }
    #[test]
    fn model_selection_is_per_tool_and_backwards_compatible() {
        let mut old = serde_json::to_value(Chat::new("project".into(), "codex".into())).unwrap();
        old.as_object_mut().unwrap().remove("models");
        let mut c: Chat = serde_json::from_value(old).unwrap();
        assert!(c.models.is_empty());
        assert!(c.set_model("--help").is_err());
        c.set_model("my/model:1").unwrap();
        c.agent = "claude".into();
        c.set_model("opus").unwrap();
        c.set_model("").unwrap();
        assert!(!c.models.contains_key("claude"));
        assert_eq!(c.models["codex"], "my/model:1");
    }
    #[test]
    fn recovery() {
        let db = Connection::open_in_memory().unwrap();
        let dock = Dock::init(db).unwrap();
        let mut c = Chat::new("project".into(), "codex".into());
        c.push("user", "进行中的工作".into());
        c.status = "running".into();
        c.save(&dock.db).unwrap();
        let d = Dock::init(dock.db).unwrap();
        let saved = d.load(&c.id).unwrap();
        assert_eq!(saved.status, "waiting");
        assert_eq!(saved.messages[0].text, "进行中的工作");
        assert_eq!(saved.messages[1].role, "error");
    }
}
