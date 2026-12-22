#![cfg_attr(windows, windows_subsystem = "windows")]
mod archive;
mod git_history;
mod ide;
mod mcp;
mod provider;
mod settings;
mod terminal;
mod updates;
mod workspace;

use rusqlite::{Connection, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    path::PathBuf,
    sync::Mutex,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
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
    #[serde(default, skip_serializing_if = "Option::is_none")]
    model: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    usage: Option<Value>,
}
#[derive(Serialize, Deserialize, Clone, Debug)]
struct Session {
    id: String,
    seen: usize,
    #[serde(default)]
    notes_revision: u64,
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
    #[serde(default)]
    archive_count: u32,
    #[serde(default)]
    brief: String,
    #[serde(default)]
    base_head: Option<String>,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    notes: String,
    #[serde(default, skip_serializing_if = "is_zero")]
    notes_revision: u64,
}
fn is_zero(v: &u64) -> bool {
    *v == 0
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
            archive_count: 0,
            brief: String::new(),
            base_head: None,
            notes: String::new(),
            notes_revision: 0,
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
            model: self.models.get(&self.agent).cloned(),
            usage: None,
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
        db.execute("INSERT INTO chats(id,title,dir,agent,status,updated,data) VALUES(?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET title=excluded.title,dir=excluded.dir,agent=excluded.agent,status=excluded.status,updated=excluded.updated,data=excluded.data",
            params![self.id,self.title,self.dir,self.agent,self.status,self.updated,serde_json::to_string(&self).map_err(err)?]).map_err(err)?;
        Ok(())
    }
}
struct Dock {
    db: Connection,
    stops: HashMap<String, Option<oneshot::Sender<()>>>,
    summaries: HashMap<String, oneshot::Sender<()>>,
    processes: HashMap<String, (provider::SharedProcess, Instant)>,
    settings: settings::AppSettings,
    settings_warning: Option<String>,
    settings_path: Option<PathBuf>,
    app_data_dir: PathBuf,
}
impl Dock {
    #[cfg(test)]
    fn init(db: Connection) -> Result<Self> {
        Self::init_with_settings(db, None)
    }
    fn init_with_settings(db: Connection, settings_path: Option<PathBuf>) -> Result<Self> {
        db.execute_batch("CREATE TABLE IF NOT EXISTS chats (id TEXT PRIMARY KEY,title TEXT,dir TEXT,agent TEXT,status TEXT,updated INTEGER,data TEXT);
        CREATE INDEX IF NOT EXISTS recent ON chats(updated DESC);").map_err(err)?;
        mcp::init(&db)?;
        mcp::migrate_notes(&db)?;
        archive::init(&db)?;
        db.execute_batch("DELETE FROM task_outcome;").map_err(err)?;
        let (settings, settings_warning) = settings_path
            .as_deref()
            .map(settings::load)
            .unwrap_or_default();
        let dock = Self {
            db,
            stops: HashMap::new(),
            summaries: HashMap::new(),
            processes: HashMap::new(),
            settings,
            settings_warning,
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
            .query_row(
                "SELECT json_set(data,'$.status',status,'$.updated',updated) FROM chats WHERE id=?",
                [id],
                |r| r.get(0),
            )
            .map_err(err)?;
        serde_json::from_str(&data).map_err(err)
    }
    fn idle(&self, id: &str) -> Result<Chat> {
        if self.stops.contains_key(id) {
            return Err("请先停止当前执行".into());
        }
        self.load(id)
    }
    fn reap_processes(&mut self) {
        let mut idle: Vec<_> = self
            .processes
            .iter()
            .filter(|(key, _)| {
                !self
                    .stops
                    .contains_key(key.split('\0').next().unwrap_or_default())
            })
            .map(|(key, (_, time))| (key.clone(), *time))
            .collect();
        idle.sort_by_key(|(_, used)| std::cmp::Reverse(*used));
        for (i, (key, used)) in idle.into_iter().enumerate() {
            if i >= 3 || used.elapsed() >= Duration::from_secs(15 * 60) {
                self.processes.remove(&key);
            }
        }
    }
}
type Store = Mutex<Dock>;

// Flatten single-child directory chains within the selected project.
// Do not follow symlinks or enumerate the contents of other projects.
fn compact_folder(mut dir: PathBuf, mut label: String) -> String {
    // Stop at a branch, a file, a link, or an unreadable directory.
    for _ in 0..32 {
        let Ok(mut children) = std::fs::read_dir(&dir) else {
            break;
        };
        let Some(Ok(only)) = children.next() else {
            break;
        };
        if children.next().is_some()
            || !only
                .file_type()
                .is_ok_and(|t| t.is_dir() && !t.is_symlink())
        {
            break;
        }
        let Ok(name) = only.file_name().into_string() else {
            break;
        };
        if name.eq_ignore_ascii_case(".git") || only.path().is_symlink() {
            break;
        }
        label.push('/');
        label.push_str(&name);
        dir = only.path();
    }
    label
}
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
        if kind.is_dir() {
            rows.push((false, compact_folder(entry.path(), name)));
        } else if kind.is_file() {
            rows.push((true, name));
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
async fn create_worktree(state: State<'_, Store>, id: String) -> Result<String> {
    let dir = project(&state, &id)?;
    workspace::create_worktree(&dir).await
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
fn workspace_revision(state: State<Store>) -> Result<(u64, u64)> {
    let dock = state.lock().map_err(err)?;
    let version = dock
        .db
        .query_row("PRAGMA data_version", [], |r| r.get(0))
        .map_err(err)?;
    Ok((version, dock.db.total_changes()))
}
#[tauri::command]
fn overview(state: State<Store>) -> Result<Value> {
    let dock = state.lock().map_err(err)?;
    if !dock.settings.auto_archive {
        dock.db
            .execute("DELETE FROM archive_queue", [])
            .map_err(err)?;
    }
    let mut stmt = dock
        .db
        .prepare("SELECT id,title,dir,agent,status,updated,(SELECT count(*) FROM questions WHERE chat_id=chats.id AND status='open'), EXISTS(SELECT 1 FROM archive_queue WHERE chat_id=chats.id), (SELECT max(phase) FROM archives WHERE chat_id=chats.id), (SELECT revision FROM task_notes WHERE chat_id=chats.id) FROM chats ORDER BY updated DESC")
        .map_err(err)?;
    let rows=stmt.query_map([],|r|Ok(json!({
        "id":r.get::<_,String>(0)?,"title":r.get::<_,String>(1)?,"dir":r.get::<_,String>(2)?,
        "agent":r.get::<_,String>(3)?,"status":r.get::<_,String>(4)?,"updated":r.get::<_,u64>(5)?,"pending":r.get::<_,u64>(6)?,
        "notes_revision": r.get::<_,Option<u64>>(9)?.unwrap_or_default(), "auto_pending":r.get::<_,bool>(7)?,"archive_count":r.get::<_,Option<u32>>(8)?.unwrap_or(0)
    }))).map_err(err)?.collect::<rusqlite::Result<Vec<_>>>().map_err(err)?;
    let agent_status: Vec<_> = provider::PROVIDERS
        .into_iter()
        .map(|name| {
            let mut value = provider::status(name);
            let cfg = &dock.settings.providers[name];
            value["enabled"] = json!(cfg.enabled);
            value["default_model"] = json!(cfg.default_model);
            value
        })
        .collect();
    let agents: Vec<_> = agent_status
        .iter()
        .filter(|v| v["enabled"] == true && v["found"] == true)
        .map(|v| &v["id"])
        .collect();
    Ok(
        json!({"chats":rows,"agents":agents,"agent_status":agent_status,"auto_update":dock.settings.auto_update,"repo":dock.settings.update_repo,"channel":dock.settings.update_channel}),
    )
}

#[tauri::command]
async fn probe_agent(provider: String, executable: String, catalog: bool) -> Result<Value> {
    check_agent(&provider)?;
    provider::probe(&provider, &executable, catalog).await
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

fn backup_to(
    source: &std::path::Path,
    folder: &std::path::Path,
    settings: &[u8],
) -> Result<PathBuf> {
    if !folder.is_absolute() || !folder.is_dir() {
        return Err("请选择备份目录".into());
    }
    let backup = tempfile::Builder::new()
        .prefix(&format!("TernDock-{}-", now()))
        .tempdir_in(folder)
        .map_err(err)?;
    let db = Connection::open_with_flags(source, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)
        .map_err(err)?;
    let target = backup.path().join("workspace.sqlite");
    db.execute(
        "VACUUM INTO ?",
        [target.to_str().ok_or("无法识别备份路径")?],
    )
    .map_err(err)?;
    let check = Connection::open_with_flags(&target, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)
        .map_err(err)?;
    if check
        .query_row("PRAGMA quick_check", [], |r| r.get::<_, String>(0))
        .map_err(err)?
        != "ok"
    {
        return Err("备份未通过 SQLite 完整性检查".into());
    }
    std::fs::write(backup.path().join("settings.json"), settings).map_err(err)?;
    Ok(backup.keep())
}
#[tauri::command]
async fn backup_workspace(state: State<'_, Store>, folder: String) -> Result<PathBuf> {
    let (source, settings) = {
        let dock = state.lock().map_err(err)?;
        (
            dock.app_data_dir.join("workspace.sqlite"),
            serde_json::to_vec_pretty(&dock.settings).map_err(err)?,
        )
    };
    tauri::async_runtime::spawn_blocking(move || {
        backup_to(&source, std::path::Path::new(&folder), &settings)
    })
    .await
    .map_err(err)?
}
#[tauri::command]
fn settings_get(state: State<Store>) -> Result<Value> {
    let dock = state.lock().map_err(err)?;
    let root = settings::plugin_root(&dock.settings, &dock.app_data_dir);
    let mut plugins = settings::scan_plugins(&root, &dock.settings.enabled_plugins);
    let mut history: settings::PluginManifest =
        serde_json::from_str(include_str!("../plugins/git-history/plugin.json")).map_err(err)?;
    history.enabled = dock.settings.git_history;
    plugins.insert(0, history);
    Ok(
        json!({"settings":settings::as_value(&dock.settings),"warning":dock.settings_warning,"plugin_root":root,"plugins":plugins}),
    )
}

#[tauri::command]
fn appearance_save(state: State<Store>, appearance: settings::Appearance) -> Result<()> {
    // A visual preference must not require revalidating CLI paths or restarting agents.
    let mut dock = state.lock().map_err(err)?;
    let mut next = dock.settings.clone();
    next.appearance = appearance;
    if let Some(path) = &dock.settings_path {
        settings::save(path, &next)?;
    }
    dock.settings = next;
    dock.settings_warning = None;
    Ok(())
}

#[tauri::command]
fn settings_save(state: State<Store>, mut settings: settings::AppSettings) -> Result<()> {
    settings.normalize();
    for (name, cfg) in &mut settings.providers {
        check_agent(name)?;
        cfg.default_model = cfg.default_model.trim().to_owned();
        cfg.executable = cfg.executable.trim().trim_matches('"').to_owned();
        if !cfg.default_model.is_empty() && !provider::valid_model(&cfg.default_model) {
            return Err(format!("{name} 的默认模型 ID 无效"));
        }
        if cfg.enabled
            && !cfg.executable.is_empty()
            && provider::resolve(name, &cfg.executable).is_none()
        {
            return Err(format!("{name} 路径无效，请重新选择或清空后自动查找"));
        }
    }
    let mut dock = state.lock().map_err(err)?;
    let changed: Vec<_> = provider::PROVIDERS
        .into_iter()
        .filter(|p| {
            dock.settings.task_mcp != settings.task_mcp
                || dock.settings.providers[*p].enabled != settings.providers[*p].enabled
                || dock.settings.providers[*p].executable != settings.providers[*p].executable
        })
        .collect();
    for id in dock.stops.keys() {
        if changed.contains(&dock.load(id)?.agent.as_str()) {
            return Err("该 Agent 正在执行，请在结束后更改路径、启停或 MCP 设置".into());
        }
    }
    if let Some(path) = &dock.settings_path {
        settings::save(path, &settings)?;
    }
    dock.processes
        .retain(|key, _| !changed.contains(&key.split('\0').nth(1).unwrap_or_default()));
    provider::set_executable_overrides(
        settings
            .providers
            .iter()
            .map(|(name, cfg)| (name.clone(), cfg.executable.clone())),
    );
    dock.settings = settings;
    dock.settings_warning = None;
    Ok(())
}
fn ensure_agent(dock: &Dock, agent: &str) -> Result<()> {
    check_agent(agent)?;
    if !dock.settings.providers[agent].enabled {
        return Err(format!("{agent} 已停用，请在 Agent 设置中启用"));
    }
    if provider::executable(agent).is_none() {
        return Err(format!("未找到 {agent}，请在 Agent 设置中检查路径"));
    }
    Ok(())
}
fn check_agent(agent: &str) -> Result<()> {
    if !provider::PROVIDERS.contains(&agent) {
        return Err("未知执行端".into());
    }
    Ok(())
}
#[tauri::command]
fn create(
    state: State<Store>,
    dir: String,
    agent: String,
    model: Option<String>,
    title: Option<String>,
) -> Result<Chat> {
    check_agent(&agent)?;
    let path = std::path::Path::new(&dir);
    if !path.is_absolute() || !path.is_dir() {
        return Err("请选择有效的项目文件夹".into());
    }
    let dock = state.lock().map_err(err)?;
    let mut chat = Chat::new(dir, agent);
    if let Some(title) = title {
        if title.trim().is_empty() || title.chars().count() > 80 {
            return Err("请输入 1 到 80 个字符的任务名称".into());
        }
        chat.title = title.trim().to_string();
    } else {
        ensure_agent(&dock, &chat.agent)?;
    }
    chat.set_model(
        model
            .as_deref()
            .unwrap_or(&dock.settings.providers[&chat.agent].default_model),
    )?;
    chat.save(&dock.db)?;
    Ok(chat)
}
#[tauri::command]
fn history(state: State<Store>, id: String) -> Result<Chat> {
    let dock = state.lock().map_err(err)?;
    let mut chat = dock.load(&id)?.for_display();
    (chat.notes, chat.notes_revision) = mcp::notes(&dock.db, &id)?;
    Ok(chat)
}
#[tauri::command]
fn save_notes(state: State<Store>, id: String, revision: u64, body: String) -> Result<()> {
    if body.chars().count() > 8000 {
        return Err("任务约定最多 8000 字".into());
    }
    let dock = state.lock().map_err(err)?;
    dock.idle(&id)?;
    let tx =
        rusqlite::Transaction::new_unchecked(&dock.db, rusqlite::TransactionBehavior::Immediate)
            .map_err(err)?;
    if mcp::notes(&tx, &id)?.1 != revision {
        return Err("出现了新的回答，请重新打开任务约定后合并。".into());
    }
    tx.execute("INSERT INTO task_notes VALUES(?,?,1) ON CONFLICT(chat_id) DO UPDATE SET body=excluded.body,revision=revision+1",params![id,body.trim()]).map_err(err)?;
    tx.commit().map_err(err)
}
#[tauri::command]
async fn task_usage(
    state: State<'_, Store>,
    id: String,
    project: Option<bool>,
) -> Result<Vec<Value>> {
    let path = state
        .lock()
        .map_err(err)?
        .app_data_dir
        .join("workspace.sqlite");
    tauri::async_runtime::spawn_blocking(move || {
        let db = Connection::open_with_flags(path, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)
            .map_err(err)?;
        usage_rows(&db, &id, project.unwrap_or(false))
    })
    .await
    .map_err(err)?
}
fn usage_rows(db: &Connection, id: &str, project: bool) -> Result<Vec<Value>> {
    let mut stmt = db.prepare("WITH scope(id) AS (
        SELECT id FROM chats WHERE (NOT ?2 AND id=?1) OR (?2 AND dir=(SELECT dir FROM chats WHERE id=?1))
    ), phases(doc) AS (
        SELECT data FROM chats JOIN scope USING(id) UNION ALL SELECT snapshot FROM archives JOIN scope ON chat_id=scope.id
    ) SELECT m.value->>'agent',count(*),count(m.value->>'$.usage.input'),sum(m.value->>'$.usage.input'),
        sum(m.value->>'$.usage.output'),sum(m.value->>'$.usage.cached'),sum(m.value->>'$.usage.cache_write')
        FROM phases,json_each(doc,'$.messages') m WHERE m.value->>'role'='assistant' GROUP BY 1").map_err(err)?;
    stmt.query_map(params![id,project], |r| Ok(json!({"agent":r.get::<_,String>(0)?,"turns":r.get::<_,u64>(1)?,
        "reported":r.get::<_,u64>(2)?,"input":r.get::<_,Option<u64>>(3)?,"output":r.get::<_,Option<u64>>(4)?,
        "cached":r.get::<_,Option<u64>>(5)?,"cache_write":r.get::<_,Option<u64>>(6)?})))
        .map_err(err)?.collect::<rusqlite::Result<_>>().map_err(err)
}
#[tauri::command]
fn change(state: State<Store>, id: String, field: String, value: String) -> Result<()> {
    let mut dock = state.lock().map_err(err)?;
    let mut chat = dock.idle(&id)?;
    match field.as_str() {
        "title" if !value.trim().is_empty() => chat.title = value.trim().chars().take(80).collect(),
        "status" if ["todo", "waiting", "done"].contains(&value.as_str()) => {
            if value != "waiting" && mcp::has_open(&dock.db, &id)? {
                return Err("请先处理待确认问题".into());
            }
            chat.status = value;
        }
        "agent" => {
            ensure_agent(&dock, &value)?;
            let first = !chat.models.contains_key(&value)
                && !chat.sessions.contains_key(&value)
                && !chat.messages.iter().any(|m| m.agent == value);
            dock.processes
                .retain(|key, _| !key.starts_with(&(id.clone() + "\0")));
            chat.agent = value;
            if first {
                chat.set_model(&dock.settings.providers[&chat.agent].default_model)?;
            }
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
    mcp::questions(&dock.db, chat_id.as_deref())
}
#[tauri::command]
fn answer_question(state: State<Store>, id: String, answer: String) -> Result<()> {
    let dock = state.lock().map_err(err)?;
    mcp::answer(&dock.db, &id, &answer)
}
#[tauri::command]
async fn send(
    state: State<'_, Store>,
    id: String,
    text: String,
    context: String,
    notes_revision: Option<u64>,
    events: Channel<Value>,
) -> Result<Chat> {
    if matches!(text.trim(), "/archive" | "/history") {
        return Err("请在对话中使用本地归档指令".into());
    }
    if text.trim().is_empty() || context.chars().count() > 12000 {
        return Err("消息为空或交接内容过长".into());
    }
    let (cancel, mut signal) = oneshot::channel();
    let (mut chat, bridge, answers) = {
        let mut dock = state.lock().map_err(err)?;
        let mut chat = dock.idle(&id)?;
        if notes_revision.unwrap_or_default() != mcp::notes(&dock.db, &id)?.1 {
            return Err("任务约定已更新，请查看最新交接内容后重新发送".into());
        }
        ensure_agent(&dock, &chat.agent)?;
        if !std::path::Path::new(&chat.dir).is_dir() {
            return Err("项目目录已移动或不可用，请重新打开项目".into());
        }
        let bridge = mcp::Bridge {
            db: dock.app_data_dir.join("workspace.sqlite"),
            chat: id.clone(),
            enabled: dock.settings.task_mcp,
        };
        if chat.archive_count == 0 && chat.messages.is_empty() && chat.title == "新对话" {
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
        let answers = mcp::undelivered(&dock.db, &id)?;
        for (_, entry) in &answers {
            chat.push("answer", entry.clone());
        }
        chat.push("user", text.clone());
        chat.status = "running".into();
        chat.save(&dock.db)?;
        dock.stops.insert(id.clone(), Some(cancel));
        (chat, bridge, answers)
    };
    let _ = events.send(json!({"activity":"正在启动","text":""}));
    if chat.base_head.is_none() && chat.messages.iter().filter(|m| m.role == "user").count() == 1 {
        chat.base_head = workspace::head(&chat.dir).await;
    }
    let prompt = if context.trim().is_empty() {
        text
    } else {
        format!(
            "以下是本任务的历史记录，仅供参考。以当前工作区和最新要求为准。\n<previous>\n{context}\n</previous>\n当前请求：\n{text}"
        )
    };
    let prompt = if answers.is_empty() {
        prompt
    } else {
        let body = answers
            .iter()
            .map(|(_, answer)| answer.as_str())
            .collect::<Vec<_>>()
            .join("\n");
        format!("此前待确认问题的回答：\n{body}\n\n{prompt}")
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
            .map(|(p, _)| p.clone());
        if let Some(process) = existing
            && provider::alive(&process).await
        {
            (Some(process), None)
        } else {
            match provider::start_persistent(&chat.agent, &chat.dir, session, model, &bridge).await
            {
                Ok(process) => {
                    state
                        .lock()
                        .map_err(err)?
                        .processes
                        .insert(process_key.clone(), (process.clone(), Instant::now()));
                    (Some(process), None)
                }
                Err(message) => (None, Some(message)),
            }
        }
    } else {
        (None, None)
    };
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
                response=provider::execute(&chat.agent,&chat.dir,session,model,&prompt,&bridge,|answer,activity|{
                    partial=answer.to_string();
                    let _=events.send(json!({"activity":activity,"text":answer}));
                })=>response
            }
          }
        }.await
    };
    let success = result.as_ref().is_ok_and(|out| out.error.is_none());
    chat.status = "waiting".into();
    match result {
        Ok(out) => {
            if !out.text.trim().is_empty() {
                chat.push("assistant", out.text);
                chat.messages.last_mut().unwrap().usage = out.usage;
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
                        notes_revision: 0,
                    },
                );
            }
        }
        Err(msg) => {
            if !partial.is_empty() {
                chat.push("assistant", partial)
            }
            chat.push("error", msg)
        }
    }
    let mut dock = state.lock().map_err(err)?;
    dock.stops.remove(&id);
    if !success {
        dock.processes.remove(&process_key);
    } else if let Some((_, last)) = dock.processes.get_mut(&process_key) {
        *last = Instant::now();
    }
    dock.reap_processes();
    let tx = dock
        .db
        .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
        .map_err(err)?;
    if success
        && !mcp::has_open(&tx, &id)?
        && let Some(outcome) = mcp::outcome(&tx, &id)?
    {
        chat.status = outcome;
    }
    tx.execute("DELETE FROM task_outcome WHERE chat_id=?", [&id])
        .map_err(err)?;
    if success {
        for (question, _) in answers {
            mcp::delivered(&tx, &question)?;
        }
        if let Some(session) = chat.sessions.get_mut(&chat.agent) {
            session.notes_revision = mcp::notes(&tx, &id)?.1;
        }
    }
    chat.save(&tx)?;
    tx.commit().map_err(err)?;
    Ok(chat)
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    if args.get(1).map(String::as_str) == Some("--mcp") {
        let Some(path) = args.get(2) else {
            eprintln!("用法：TernDock --mcp <workspace.sqlite>");
            std::process::exit(2);
        };
        if let Err(message) =
            mcp::run_stdio(std::path::Path::new(path), args.get(3).map(String::as_str))
        {
            eprintln!("MCP 启动失败：{message}");
            std::process::exit(1);
        }
        return;
    }
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(terminal::Terminals::default())
        .on_window_event(|window, event| {
            if matches!(event, tauri::WindowEvent::Destroyed) {
                window.state::<terminal::Terminals>().stop_all();
            }
        })
        .setup(|app| {
            let dir = app.path().app_data_dir()?;
            #[cfg(debug_assertions)]
            let dir = std::env::var_os("TERNDOCK_TEST_DIR")
                .map(std::path::PathBuf::from)
                .unwrap_or(dir);
            std::fs::create_dir_all(&dir)?;
            let lock = std::fs::OpenOptions::new()
                .create(true)
                .truncate(false)
                .write(true)
                .open(dir.join("workspace.lock"))?;
            let wake = dir.join("activate.window");
            match lock.try_lock() {
                Ok(()) => {}
                Err(std::fs::TryLockError::WouldBlock) => {
                    std::fs::write(&wake, b"activate")?;
                    std::process::exit(0);
                }
                Err(std::fs::TryLockError::Error(e)) => return Err(e.into()),
            }
            let handle = app.handle().clone();
            std::thread::spawn(move || {
                loop {
                    std::thread::sleep(std::time::Duration::from_millis(700));
                    if wake.exists()
                        && std::fs::remove_file(&wake).is_ok()
                        && let Some(window) = handle.get_webview_window("main")
                    {
                        let _ = window.show();
                        let _ = window.unminimize();
                        let _ = window.set_focus();
                    }
                }
            });
            app.manage(lock);
            let sample = dir.join("plugins/review-prompts");
            if !sample.exists() && std::fs::create_dir_all(&sample).is_ok() {
                use std::io::Write;
                if let Ok(mut f) = std::fs::File::create_new(sample.join("plugin.json")) {
                    let _ = f.write_all(include_bytes!("../plugins/review-prompts/plugin.json"));
                }
            }
            let db = Connection::open(dir.join("workspace.sqlite"))?;
            let dock = Dock::init_with_settings(db, Some(dir.join("settings.json")))
                .map_err(std::io::Error::other)?;
            app.manage(Mutex::new(dock));
            let handle = app.handle().clone();
            std::thread::spawn(move || {
                loop {
                    std::thread::sleep(Duration::from_secs(60));
                    if let Ok(mut dock) = handle.state::<Store>().lock() {
                        dock.reap_processes();
                    }
                }
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            overview,
            updates::install_update,
            workspace_revision,
            probe_agent,
            provider::test_connection,
            models,
            refresh_agents,
            settings_get,
            backup_workspace,
            settings_save,
            appearance_save,
            create,
            history,
            save_notes,
            task_usage,
            archive::archive_save,
            archive::archive_list,
            archive::archive_read,
            archive::archive_summary,
            archive::archive_cancel,
            change,
            send,
            stop,
            questions,
            answer_question,
            files,
            read_file,
            ide::ide_save,
            ide::ide_search,
            terminal::terminal_start,
            terminal::terminal_input,
            terminal::terminal_resize,
            terminal::terminal_stop,
            create_worktree,
            git_status,
            git_history::git_history,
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
    fn usage_tracks_only_selected_project_and_counts_archived_turns() {
        let dock = Dock::init(Connection::open_in_memory().unwrap()).unwrap();
        let mut first = String::new();
        for (dir, input) in [("repo", 7), ("repo", 4), ("elsewhere", 100)] {
            let mut c = Chat::new(dir.into(), "codex".into());
            c.messages.push(
                serde_json::from_value(
                    json!({"role":"assistant","agent":"codex","text":"ok","usage":{"input":input}}),
                )
                .unwrap(),
            );
            c.save(&dock.db).unwrap();
            if first.is_empty() {
                first = c.id.clone();
                dock.db.execute("INSERT INTO archives SELECT id,1,1,title,'summary',data,'{}' FROM chats WHERE id=?",[&first]).unwrap();
            }
        }
        assert_eq!(usage_rows(&dock.db, &first, false).unwrap()[0]["input"], 14);
        let rows = usage_rows(&dock.db, &first, true).unwrap();
        assert_eq!(rows[0]["input"], 18);
        assert!(rows[0]["output"].is_null());
    }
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
    fn backup_opens_with_archives_and_settings() {
        let tmp = tempfile::tempdir().unwrap();
        let source = tmp.path().join("workspace.sqlite");
        let dock = Dock::init(Connection::open(&source).unwrap()).unwrap();
        let mut chat = Chat::new("test".into(), "codex".into());
        chat.push("user", "需要备份的对话".into());
        chat.save(&dock.db).unwrap();
        let target = backup_to(&source, tmp.path(), b"{}").unwrap();
        let copy = Dock::init(Connection::open(target.join("workspace.sqlite")).unwrap()).unwrap();
        assert_eq!(
            copy.load(&chat.id).unwrap().messages[0].text,
            "需要备份的对话"
        );
        assert_eq!(std::fs::read(target.join("settings.json")).unwrap(), b"{}");
        assert_ne!(backup_to(&source, tmp.path(), b"{}").unwrap(), target);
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
