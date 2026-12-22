use serde_json::{Value, json};
use std::sync::Arc;
use std::{
    collections::{HashMap, HashSet},
    env,
    path::PathBuf,
    process::Stdio,
    sync::{Mutex, OnceLock},
};
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader},
    process::{Child, ChildStdin, Command},
    sync::Mutex as AsyncMutex,
    sync::oneshot,
};

pub const PROVIDERS: [&str; 3] = ["codex", "claude", "agy"];
pub type SharedProcess = Arc<AsyncMutex<Process>>;

static EXECUTABLES: OnceLock<Mutex<HashMap<String, Option<PathBuf>>>> = OnceLock::new();
static OVERRIDES: OnceLock<Mutex<HashMap<String, PathBuf>>> = OnceLock::new();

fn runnable(path: &std::path::Path) -> bool {
    if !path.is_absolute() || !path.is_file() {
        return false;
    }
    #[cfg(windows)]
    {
        path.extension()
            .and_then(|e| e.to_str())
            .is_some_and(|ext| {
                ["exe", "cmd", "bat", "ps1"]
                    .iter()
                    .any(|x| ext.eq_ignore_ascii_case(x))
            })
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        path.metadata()
            .is_ok_and(|m| m.permissions().mode() & 0o111 != 0)
    }
}

fn in_dir(dir: &std::path::Path, name: &str) -> Option<PathBuf> {
    if !dir.is_absolute() {
        return None;
    }
    #[cfg(windows)]
    {
        let mut files = vec![dir.join(format!("{name}.exe"))];
        if name == "claude" {
            files.push(dir.join("node_modules/@anthropic-ai/claude-code/bin/claude.exe"))
        }
        for ext in ["cmd", "bat", "ps1"] {
            files.push(dir.join(format!("{name}.{ext}")));
        }
        files.into_iter().find(|p| runnable(p))
    }
    #[cfg(not(windows))]
    {
        let p = dir.join(name);
        runnable(&p).then_some(p)
    }
}

pub fn resolve(name: &str, custom: &str) -> Option<PathBuf> {
    if !PROVIDERS.contains(&name) {
        return None;
    }
    let custom = custom.trim().trim_matches('"');
    if !custom.is_empty() {
        let path = PathBuf::from(custom);
        if path.is_dir() {
            return in_dir(&path, name);
        }
        return runnable(&path).then_some(path);
    }
    let mut dirs: Vec<_> = env::split_paths(&env::var_os("PATH").unwrap_or_default())
        .filter(|d| d.is_absolute() && !d.ends_with(".sandbox-bin"))
        .collect();
    if let Some(home) = std::env::home_dir() {
        for sub in [".local/bin", ".bun/bin", ".cargo/bin", ".agy/bin"] {
            dirs.push(home.join(sub));
        }
    }
    #[cfg(windows)]
    {
        if let Some(base) = env::var_os("APPDATA") {
            dirs.push(PathBuf::from(base).join("npm"))
        }
        if let Some(base) = env::var_os("LOCALAPPDATA") {
            let root = PathBuf::from(base);
            dirs.push(root.join("agy/bin"));
            if name == "codex" {
                let mut bins: Vec<_> = std::fs::read_dir(root.join("OpenAI/Codex/bin"))
                    .into_iter()
                    .flatten()
                    .flatten()
                    .map(|d| d.path())
                    .collect();
                bins.sort_by_key(|p| {
                    std::cmp::Reverse(
                        p.join("codex.exe")
                            .metadata()
                            .and_then(|m| m.modified())
                            .ok(),
                    )
                });
                dirs.extend(bins);
            }
        }
    }
    #[cfg(not(windows))]
    dirs.extend([
        "/opt/homebrew/bin".into(),
        "/usr/local/bin".into(),
        "/usr/bin".into(),
    ]);
    // The desktop editor also ships an "antigravity" launcher. Only accept
    // that spelling as an explicit path, never auto-start the GUI.
    dirs.iter().find_map(|d| in_dir(d, name))
}

fn find_executable(provider: &str) -> Option<PathBuf> {
    let custom = OVERRIDES
        .get_or_init(Default::default)
        .lock()
        .ok()?
        .get(provider)
        .cloned()
        .unwrap_or_default();
    resolve(provider, &custom.to_string_lossy())
}

pub async fn probe(name: &str, custom: &str, catalog: bool) -> Result<Value, String> {
    let path = resolve(name, custom)
        .ok_or("未找到可执行的 CLI。请选择文件或安装目录，或清空路径恢复自动查找。")?;
    let mut cmd = command_for(path.clone());
    let list = catalog && name == "agy";
    cmd.arg(if list { "models" } else { "--version" })
        .stdin(Stdio::null())
        .kill_on_drop(true);
    #[cfg(windows)]
    cmd.creation_flags(0x08000000);
    let out = tokio::time::timeout(
        std::time::Duration::from_secs(if list { 20 } else { 8 }),
        cmd.output(),
    )
    .await
    .map_err(|_| "检测超时，请检查 CLI 或网络")?
    .map_err(|e| format!("无法启动 {} · {e}", path.display()))?;
    let stdout = String::from_utf8_lossy(&out.stdout);
    let stderr = String::from_utf8_lossy(&out.stderr);
    if !out.status.success() {
        return Err(format!(
            "CLI 检测失败 · {} · {}",
            out.status,
            stderr
                .lines()
                .next()
                .unwrap_or_default()
                .chars()
                .take(180)
                .collect::<String>()
        ));
    }
    if list {
        let models: Vec<_> = stdout
            .lines()
            .filter_map(|s| s.split_once('\t'))
            .map(|(id, _)| id.trim())
            .filter(|s| valid_model(s))
            .take(150)
            .collect();
        if models.is_empty() {
            return Err("没有返回可用模型，请检查登录状态".into());
        }
        return Ok(json!({"models":models,"path":path}));
    }
    let version = stdout
        .lines()
        .chain(stderr.lines())
        .find(|s| s.chars().any(|c| c.is_ascii_digit()))
        .ok_or("未收到 CLI 版本信息")?;
    Ok(json!({"path":path,"version":version.chars().take(100).collect::<String>()}))
}

pub fn status(provider: &str) -> Value {
    let path = executable(provider);
    json!({
        "id": provider,
        "found": path.is_some(),
        "path": path.map(|p| p.to_string_lossy().to_string()),
    })
}

pub fn set_executable_overrides(values: impl IntoIterator<Item = (String, String)>) {
    let overrides = OVERRIDES.get_or_init(|| Mutex::new(HashMap::new()));
    if let Ok(mut overrides) = overrides.lock() {
        overrides.clear();
        for (provider, path) in values {
            if !path.trim().is_empty() {
                overrides.insert(provider, PathBuf::from(path));
            }
        }
    }
    refresh_executables();
}

pub fn executable(provider: &str) -> Option<PathBuf> {
    let cache = EXECUTABLES.get_or_init(|| Mutex::new(HashMap::new()));
    if let Ok(cache) = cache.lock() {
        if let Some(path) = cache.get(provider) {
            if path.as_ref().is_none_or(|p| runnable(p)) {
                return path.clone();
            }
        }
    }
    let found = find_executable(provider);
    if let Ok(mut cache) = cache.lock() {
        cache.insert(provider.to_owned(), found.clone());
    }
    found
}

pub fn refresh_executables() {
    if let Some(cache) = EXECUTABLES.get() {
        if let Ok(mut cache) = cache.lock() {
            cache.clear();
        }
    }
}

pub fn valid_model(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 160
        && !s.starts_with('-')
        && s.chars()
            .all(|c| c.is_ascii_alphanumeric() || "-_./:+[]@".contains(c))
}

pub fn codex_models() -> Vec<String> {
    let home = env::var_os("CODEX_HOME")
        .map(PathBuf::from)
        .or_else(|| std::env::home_dir().map(|p| p.join(".codex")));
    let Some(home) = home else { return vec![] };
    for name in ["models_cache.json", "cockpit-model-catalog.json"] {
        let path = home.join(name);
        if !path
            .metadata()
            .is_ok_and(|m| m.is_file() && m.len() < 8 * 1024 * 1024)
        {
            continue;
        }
        let Some(data) = std::fs::read(path)
            .ok()
            .and_then(|data| serde_json::from_slice::<Value>(&data).ok())
        else {
            continue;
        };
        let ids: Vec<_> = data["models"]
            .as_array()
            .into_iter()
            .flatten()
            .filter(|m| m["visibility"].as_str().is_none_or(|s| s == "list"))
            .filter_map(|m| m["slug"].as_str())
            .filter(|s| valid_model(s))
            .take(80)
            .map(str::to_owned)
            .collect();
        if !ids.is_empty() {
            return ids;
        }
    }
    vec![]
}

fn add_model(models: &mut Vec<String>, seen: &mut HashSet<String>, value: &str) {
    let value = value.trim();
    if valid_model(value) && seen.insert(value.to_owned()) {
        models.push(value.to_owned());
    }
}

fn add_json_model(value: &Value, models: &mut Vec<String>, seen: &mut HashSet<String>) {
    if let Some(model) = value.as_str() {
        add_model(models, seen, model);
    } else if let Some(model) = value
        .get("model")
        .or_else(|| value.get("value"))
        .or_else(|| value.get("id"))
        .and_then(Value::as_str)
    {
        add_model(models, seen, model);
    }
}

/// Read model IDs already configured by a native CLI without starting that CLI.
/// This is intentionally local-only. Network-backed model discovery belongs to
/// an explicit refresh action so opening TernDock never waits on a provider.
pub fn configured_models(provider: &str) -> Vec<String> {
    let mut models = Vec::new();
    let mut seen = HashSet::new();
    match provider {
        "codex" => models.extend(codex_models()),
        "claude" => {
            for value in ["sonnet", "opus", "haiku"] {
                add_model(&mut models, &mut seen, value);
            }
            let home = env::var_os("HOME")
                .map(PathBuf::from)
                .or_else(|| env::var_os("USERPROFILE").map(PathBuf::from))
                .or_else(|| std::env::home_dir());
            if let Some(home) = env::var_os("CLAUDE_CONFIG_DIR")
                .map(PathBuf::from)
                .or_else(|| home.map(|p| p.join(".claude")))
            {
                for path in [home.join("settings.json"), home.join("settings.local.json")] {
                    if !path
                        .metadata()
                        .is_ok_and(|m| m.is_file() && m.len() < 2 * 1024 * 1024)
                    {
                        continue;
                    }
                    if let Ok(data) = std::fs::read(path)
                        .ok()
                        .and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok())
                        .ok_or(())
                    {
                        add_json_model(&data["model"], &mut models, &mut seen);
                        for option in data["availableModels"].as_array().into_iter().flatten() {
                            add_json_model(option, &mut models, &mut seen);
                        }
                        if let Some(env) = data.get("env").and_then(Value::as_object) {
                            for key in [
                                "ANTHROPIC_MODEL",
                                "ANTHROPIC_DEFAULT_HAIKU_MODEL",
                                "ANTHROPIC_DEFAULT_SONNET_MODEL",
                                "ANTHROPIC_DEFAULT_OPUS_MODEL",
                                "ANTHROPIC_SMALL_FAST_MODEL",
                            ] {
                                if let Some(value) = env.get(key).and_then(Value::as_str) {
                                    add_model(&mut models, &mut seen, value);
                                }
                            }
                        }
                        if let Some(options) = data
                            .pointer("/modelPicker/options")
                            .and_then(Value::as_array)
                        {
                            for option in options {
                                add_json_model(option, &mut models, &mut seen);
                            }
                        }
                    }
                }
            }
            for key in [
                "ANTHROPIC_MODEL",
                "ANTHROPIC_DEFAULT_HAIKU_MODEL",
                "ANTHROPIC_DEFAULT_SONNET_MODEL",
                "ANTHROPIC_DEFAULT_OPUS_MODEL",
                "ANTHROPIC_SMALL_FAST_MODEL",
            ] {
                if let Some(value) = env::var_os(key).and_then(|v| v.into_string().ok()) {
                    add_model(&mut models, &mut seen, &value);
                }
            }
            if let Some(value) =
                env::var_os("CLAUDE_CODE_MODEL_CAPABILITIES").and_then(|v| v.into_string().ok())
            {
                for item in value.split(';') {
                    if let Some((model, _)) = item.split_once('=') {
                        add_model(&mut models, &mut seen, model);
                    }
                }
            }
        }
        "agy" => {
            for value in [
                "gemini-4-neon-high",
                "gemini-4-neon-medium",
                "gemini-4-carbon-medium",
                "gemini-4-hydrogen-high",
            ] {
                add_model(&mut models, &mut seen, value);
            }
        }
        _ => {}
    }
    models
}

pub struct Process {
    provider: String,
    child: Child,
    #[cfg(windows)]
    _job: process_tree::Job,
    diagnostics: tokio::task::JoinHandle<String>,
    stdin: ChildStdin,
    lines: tokio::io::Lines<BufReader<tokio::process::ChildStdout>>,
}

impl Process {
    async fn start(
        provider: &str,
        directory: &str,
        session: Option<&str>,
        model: Option<&str>,
        bridge: &crate::mcp::Bridge,
    ) -> Result<Self, String> {
        let path = executable(provider)
            .ok_or_else(|| format!("没有找到 {provider}，请先安装并登录原生 CLI"))?;
        let mut args: Vec<String> = match provider {
            "claude" => vec![
                "-p".into(),
                "--verbose".into(),
                "--input-format".into(),
                "stream-json".into(),
                "--output-format".into(),
                "stream-json".into(),
                "--include-partial-messages".into(),
            ],
            "agy" => vec![
                "--input-format".into(),
                "stream-json".into(),
                "--output-format".into(),
                "stream-json".into(),
            ],
            _ => return Err("该执行端不支持常驻流式会话".into()),
        };
        if let Some(model) = model {
            args.extend(["--model".into(), model.into()]);
        }
        if let Some(session) = session {
            args.extend(["--resume".into(), session.into()]);
        }
        bridge.configure(provider, &mut args);
        let mut command = command_for(path.clone());
        command
            .current_dir(directory)
            .args(args)
            .kill_on_drop(true)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        #[cfg(windows)]
        command.creation_flags(0x08000000);
        let mut child = command
            .spawn()
            .map_err(|e| format!("启动失败 · {} · {e}", path.display()))?;
        #[cfg(windows)]
        let job = process_tree::bind(child.id().ok_or("进程已退出")?)
            .map_err(|e| format!("进程管理失败：{e}"))?;
        let mut stderr = child.stderr.take().ok_or("无法连接 CLI 错误输出")?;
        let diagnostics = tokio::spawn(async move {
            let mut buf = [0; 1024];
            let mut tail = Vec::new();
            while let Ok(n) = stderr.read(&mut buf).await {
                if n == 0 {
                    break;
                }
                tail.extend_from_slice(&buf[..n]);
                if tail.len() > 2048 {
                    tail.drain(..tail.len() - 2048);
                }
            }
            String::from_utf8_lossy(&tail).trim().to_owned()
        });
        let stdin = child.stdin.take().ok_or("无法连接 CLI 输入")?;
        let stdout = child.stdout.take().ok_or("无法连接 CLI 输出")?;
        Ok(Self {
            provider: provider.into(),
            child,
            #[cfg(windows)]
            _job: job,
            diagnostics,
            stdin,
            lines: BufReader::new(stdout).lines(),
        })
    }

    async fn turn(
        &mut self,
        prompt: &str,
        signal: &mut oneshot::Receiver<()>,
        mut update: impl FnMut(&str, &str),
    ) -> Result<Response, String> {
        let input = if self.provider == "claude" {
            json!({"type":"user","message":{"role":"user","content":[{"type":"text","text":prompt}]}}).to_string()
        } else {
            json!({"event":"user","message":{"content":[{"type":"text","text":prompt}]}})
                .to_string()
        } + "\n";
        self.stdin
            .write_all(input.as_bytes())
            .await
            .map_err(|e| format!("发送任务失败：{e}"))?;
        self.stdin
            .flush()
            .await
            .map_err(|e| format!("发送任务失败：{e}"))?;
        let mut out = Response::default();
        let mut activity = String::from("正在处理");
        let mut sent = std::time::Instant::now() - std::time::Duration::from_secs(1);
        loop {
            let line = tokio::select! {
                _ = &mut *signal => {
                    let _ = self.child.kill().await;
                    return Err("已停止。已产生的文件变更仍在工作区。".into());
                }
                line = self.lines.next_line() => line.map_err(|e| e.to_string())?,
            };
            let Some(line) = line else {
                let reason = tokio::time::timeout(
                    std::time::Duration::from_millis(350),
                    &mut self.diagnostics,
                )
                .await
                .ok()
                .and_then(Result::ok)
                .unwrap_or_default();
                return Err(format!(
                    "{} 已退出，请检查模型、登录与启动参数。 {reason}",
                    self.provider
                ));
            };
            if let Ok(value) = serde_json::from_str::<Value>(&line) {
                let before = out.text.len();
                let event = out.accept(&value);
                if let Some(ref label) = event {
                    activity = label.clone();
                }
                if out.finished
                    || event.is_some()
                    || (out.text.len() != before && sent.elapsed().as_millis() >= 65)
                {
                    update(&out.text, &activity);
                    sent = std::time::Instant::now();
                }
                if out.finished {
                    return Ok(out);
                }
            }
        }
    }
}

fn command_for(path: PathBuf) -> Command {
    // Rust's Windows process launcher quotes batch paths and arguments.
    if cfg!(windows)
        && path
            .extension()
            .is_some_and(|e| e.eq_ignore_ascii_case("ps1"))
    {
        let mut command = Command::new("powershell.exe");
        command
            .args(["-NoProfile", "-ExecutionPolicy", "Bypass", "-File"])
            .arg(path);
        command
    } else {
        #[cfg(windows)]
        {
            Command::new(path)
        }
        #[cfg(unix)]
        {
            // Desktop launchers may omit the directory containing a CLI's Node interpreter.
            let mut command = Command::new(&path);
            let inherited = env::var_os("PATH").unwrap_or_default();
            let mut dirs = env::split_paths(&inherited)
                .filter(|d| d.is_absolute())
                .collect::<Vec<_>>();
            for extra in [
                path.parent(),
                Some(std::path::Path::new("/opt/homebrew/bin")),
                Some(std::path::Path::new("/usr/local/bin")),
                Some(std::path::Path::new("/usr/bin")),
                Some(std::path::Path::new("/bin")),
            ]
            .into_iter()
            .flatten()
            {
                if extra.is_absolute() && !dirs.iter().any(|p| p == extra) {
                    dirs.push(extra.to_path_buf());
                }
            }
            if let Ok(value) = env::join_paths(dirs) {
                command.env("PATH", value);
            }
            command
        }
    }
}

pub async fn start_persistent(
    provider: &str,
    directory: &str,
    session: Option<&str>,
    model: Option<&str>,
    bridge: &crate::mcp::Bridge,
) -> Result<SharedProcess, String> {
    Ok(Arc::new(AsyncMutex::new(
        Process::start(provider, directory, session, model, bridge).await?,
    )))
}

pub async fn alive(process: &SharedProcess) -> bool {
    matches!(process.lock().await.child.try_wait(), Ok(None))
}

pub async fn persistent_turn(
    process: &SharedProcess,
    prompt: &str,
    signal: &mut oneshot::Receiver<()>,
    update: impl FnMut(&str, &str),
) -> Result<Response, String> {
    process.lock().await.turn(prompt, signal, update).await
}

fn request(
    provider: &str,
    session: Option<&str>,
    model: Option<&str>,
    prompt: &str,
) -> (Vec<String>, String) {
    let mut args: Vec<&str> = match provider {
        "codex" => vec![
            "exec",
            "--sandbox",
            "workspace-write",
            "--skip-git-repo-check",
            "--json",
        ],
        "claude" => vec![
            "-p",
            "--verbose",
            "--output-format",
            "stream-json",
            "--include-partial-messages",
        ],
        "agy" => vec![
            "--input-format",
            "stream-json",
            "--output-format",
            "stream-json",
        ],
        _ => unreachable!(),
    };
    if let Some(model) = model {
        args.extend(["--model", model]);
    }
    if let Some(s) = session {
        args.extend([
            if provider == "codex" {
                "resume"
            } else {
                "--resume"
            },
            s,
        ]);
    }
    if provider == "codex" {
        args.push("-")
    }
    let stdin = if provider == "agy" {
        format!(
            "{}\n",
            json!({"event":"user","message":{"content":[{"type":"text","text":prompt}]}})
        )
    } else {
        prompt.to_owned()
    };
    (args.into_iter().map(str::to_owned).collect(), stdin)
}

#[derive(Default, Debug)]
pub struct Response {
    pub session: Option<String>,
    pub text: String,
    pub error: Option<String>,
    pub usage: Option<Value>,
    finished: bool,
    partial: bool,
    last_codex_start: Option<usize>,
}
fn field<'a>(obj: &'a Value, path: &str) -> &'a str {
    obj.pointer(path).and_then(Value::as_str).unwrap_or("")
}
impl Response {
    // Return a short activity label, never forward shell output or reasoning.
    pub fn accept(&mut self, v: &Value) -> Option<String> {
        let kind = v["type"]
            .as_str()
            .or_else(|| v["event"].as_str())
            .unwrap_or("");
        if matches!(kind, "turn.completed" | "result") && v["usage"].is_object() {
            self.usage = Some(json!({
                "input": v["usage"]["input_tokens"].as_u64(),
                "output": v["usage"]["output_tokens"].as_u64(),
                "cached": v["usage"]["cached_input_tokens"].as_u64()
                    .or_else(||v["usage"]["cache_read_input_tokens"].as_u64()),
                "cache_write": v["usage"]["cache_creation_input_tokens"].as_u64(),
            }));
        }
        for k in ["thread_id", "session_id", "conversation_id"] {
            if let Some(id) = v[k].as_str().filter(|s| {
                !s.is_empty()
                    && s.len() <= 160
                    && s.chars()
                        .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
            }) {
                self.session = Some(id.into());
            }
        }
        match kind {
            "item.started" => return Some(field(v, "/item/type").into()),
            "item.completed" if field(v, "/item/type") == "agent_message" => {
                let text = field(v, "/item/text");
                // Some CLI versions emit the same commentary and final answer
                // with distinct item IDs. Compare whole events, never paragraphs.
                if text.trim().is_empty()
                    || self
                        .last_codex_start
                        .is_some_and(|i| self.text[i..].trim() == text.trim())
                {
                    return None;
                }
                if !self.text.is_empty() {
                    self.text.push_str("\n\n")
                }
                self.last_codex_start = Some(self.text.len());
                self.text.push_str(text);
            }
            "turn.completed" => self.finished = true,
            "turn.failed" => self.error = Some(field(v, "/error/message").into()),
            "error" => return Some(field(v, "/message").chars().take(120).collect()),
            "stream_event" if field(v, "/event/delta/type") == "text_delta" => {
                self.partial = true;
                self.text.push_str(field(v, "/event/delta/text"));
            }
            "assistant" => {
                for part in v["message"]["content"].as_array().into_iter().flatten() {
                    if part["type"] == "tool_use" {
                        return Some(field(part, "/name").into());
                    }
                    if !self.partial && part["type"] == "text" {
                        self.text.push_str(field(part, "/text"))
                    }
                }
            }
            "step_update" => {
                if field(v, "/step_update/step_type") == "tool" {
                    return Some(field(v, "/step_update/tool_name").into());
                }
                if field(v, "/step_update/step_type") == "agent_response" {
                    self.text.push_str(field(v, "/step_update/text_delta"))
                }
            }
            "result" => {
                self.finished = true;
                let result = &v["result"];
                if let Some(body) = result
                    .as_str()
                    .or_else(|| result["response"].as_str())
                    .filter(|s| !s.is_empty())
                {
                    self.text = body.to_owned()
                }
                if v["is_error"] == true
                    || result["status"].as_str().is_some_and(|s| s != "SUCCESS")
                {
                    self.error = Some(if self.text.is_empty() {
                        format!(
                            "执行失败 · {}",
                            result.get("error").unwrap_or(&v["subtype"])
                        )
                    } else {
                        std::mem::take(&mut self.text)
                    });
                }
            }
            _ => {}
        }
        None
    }
}

#[cfg(windows)]
mod process_tree {
    use windows_sys::Win32::{
        Foundation::CloseHandle,
        System::{JobObjects::*, Threading::*},
    };
    pub struct Job(isize);
    impl Drop for Job {
        fn drop(&mut self) {
            unsafe {
                CloseHandle(self.0 as _);
            }
        }
    }
    pub fn bind(pid: u32) -> std::io::Result<Job> {
        unsafe {
            let h = CreateJobObjectW(std::ptr::null(), std::ptr::null());
            if h.is_null() {
                return Err(std::io::Error::last_os_error());
            }
            let job = Job(h as isize);
            let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
            info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            if SetInformationJobObject(
                h,
                JobObjectExtendedLimitInformation,
                (&info as *const _) as _,
                std::mem::size_of_val(&info) as u32,
            ) == 0
            {
                return Err(std::io::Error::last_os_error());
            }
            let child = OpenProcess(PROCESS_SET_QUOTA | PROCESS_TERMINATE, 0, pid);
            if child.is_null() {
                return Err(std::io::Error::last_os_error());
            }
            let ok = AssignProcessToJobObject(h, child);
            let err = std::io::Error::last_os_error();
            CloseHandle(child);
            if ok == 0 {
                return Err(err);
            }
            Ok(job)
        }
    }
}

pub async fn execute(
    agent: &str,
    directory: &str,
    session: Option<&str>,
    model: Option<&str>,
    prompt: &str,
    bridge: &crate::mcp::Bridge,
    update: impl FnMut(&str, &str),
) -> Result<Response, String> {
    let (mut args, input) = request(agent, session, model, prompt);
    bridge.configure(agent, &mut args);
    run_once(agent, std::path::Path::new(directory), args, input, update).await
}

pub async fn summarize(
    agent: &str,
    directory: &std::path::Path,
    model: Option<&str>,
    prompt: &str,
) -> Result<String, String> {
    let (mut args, input) = request(agent, None, model, prompt);
    match agent {
        "codex" => {
            args[2] = "read-only".into();
            args.insert(1, "--ephemeral".into());
            args.splice(1..1, ["-c".into(), "mcp_servers={}".into()]);
        }
        "claude" => args.extend([
            "--no-session-persistence".into(),
            "--strict-mcp-config".into(),
            "--tools".into(),
            String::new(),
        ]),
        _ => return Err("请选择 Codex 或 Claude Code 生成摘要".into()),
    }
    let result = run_once(agent, directory, args, input, |_, _| {}).await?;
    if let Some(error) = result.error {
        return Err(error);
    }
    Ok(result.text.trim().to_owned())
}

async fn run_once(
    agent: &str,
    directory: &std::path::Path,
    args: Vec<String>,
    input: String,
    update: impl FnMut(&str, &str),
) -> Result<Response, String> {
    let path =
        executable(agent).ok_or_else(|| format!("没有找到 {agent}，请先安装并登录原生 CLI"))?;
    run_path(agent, path, directory, args, input, update).await
}

#[tauri::command]
pub async fn test_connection(
    provider: String,
    executable: String,
    model: String,
) -> Result<(), String> {
    if !model.is_empty() && !valid_model(&model) {
        return Err("模型 ID 无效".into());
    }
    let path = resolve(&provider, &executable).ok_or("未找到 CLI，请先检测启动")?;
    let dir = tempfile::tempdir().map_err(|e| e.to_string())?;
    let (mut args, input) = request(
        &provider,
        None,
        (!model.is_empty()).then_some(model.as_str()),
        "Reply only with OK. Do not use any tools or inspect files.",
    );
    match provider.as_str() {
        "codex" => {
            args[2] = "read-only".into();
            args.splice(
                1..1,
                ["--ephemeral".into(), "-c".into(), "mcp_servers={}".into()],
            );
        }
        "claude" => args.extend([
            "--no-session-persistence".into(),
            "--strict-mcp-config".into(),
            "--tools".into(),
            String::new(),
        ]),
        "agy" => args.extend(["--mode".into(), "plan".into()]),
        _ => return Err("未知工具".into()),
    }
    let result = tokio::time::timeout(
        std::time::Duration::from_secs(45),
        run_path(&provider, path, dir.path(), args, input, |_, _| {}),
    )
    .await
    .map_err(|_| "连接超时，请检查网络和服务商")??;
    if let Some(e) = result.error {
        return Err(e);
    }
    Ok(())
}

async fn run_path(
    agent: &str,
    path: PathBuf,
    directory: &std::path::Path,
    args: Vec<String>,
    input: String,
    mut update: impl FnMut(&str, &str),
) -> Result<Response, String> {
    let mut command = command_for(path.clone());
    command
        .current_dir(directory)
        .args(args)
        .kill_on_drop(true)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(windows)]
    command.creation_flags(0x08000000);
    let mut child = command
        .spawn()
        .map_err(|e| format!("启动失败 · {} · {e}", path.display()))?;
    #[cfg(windows)]
    let _job = process_tree::bind(child.id().ok_or("进程已退出")?)
        .map_err(|e| format!("进程管理失败：{e}"))?;
    let mut stdin = child.stdin.take().unwrap();
    let mut lines = BufReader::new(child.stdout.take().unwrap()).lines();
    let mut err_stream = child.stderr.take().unwrap();
    let write = async move {
        stdin.write_all(input.as_bytes()).await?;
        stdin.shutdown().await
    };
    let stderr = async move {
        let mut buf = [0; 2048];
        let mut last = Vec::new();
        while let Ok(n) = err_stream.read(&mut buf).await {
            if n == 0 {
                break;
            }
            last.extend_from_slice(&buf[..n]);
            if last.len() > 4096 {
                last.drain(..last.len() - 4096);
            }
        }
        String::from_utf8_lossy(&last).trim().to_string()
    };
    let read = async {
        let mut out = Response::default();
        let mut activity = String::from("正在处理");
        let mut sent = std::time::Instant::now() - std::time::Duration::from_secs(1);
        while let Some(line) = lines.next_line().await.map_err(|e| e.to_string())? {
            if let Ok(v) = serde_json::from_str::<Value>(&line) {
                let before = out.text.len();
                let event = out.accept(&v);
                if let Some(a) = &event {
                    activity = a.clone()
                }
                if event.is_some() || (out.text.len() != before && sent.elapsed().as_millis() >= 65)
                {
                    update(&out.text, &activity);
                    sent = std::time::Instant::now();
                }
            }
        }
        Ok::<_, String>(out)
    };
    let (input_status, errors, output, status) = tokio::join!(write, stderr, read, child.wait());
    let mut out = output?;
    let status = status.map_err(|e| e.to_string())?;
    if !status.success() || !out.finished || out.text.trim().is_empty() || input_status.is_err() {
        out.error = out.error.filter(|s| !s.is_empty()).or_else(|| {
            Some(if !errors.is_empty() {
                errors
            } else {
                format!("{agent} 未返回完整结果（{status}）。请检查登录、工作区信任和 CLI 版本。")
            })
        });
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn configured_model_entries_accept_cli_aliases_and_custom_ids() {
        let mut models = Vec::new();
        let mut seen = HashSet::new();
        add_json_model(&json!({"model":"custom/qwen4[1m]"}), &mut models, &mut seen);
        add_json_model(
            &json!({"label":"same","model":"custom/qwen4[1m]"}),
            &mut models,
            &mut seen,
        );
        add_model(&mut models, &mut seen, "group/never-stuck");
        assert_eq!(models, ["custom/qwen4[1m]", "group/never-stuck"]);
    }
    #[test]
    fn repeated_codex_final_is_not_another_paragraph() {
        let mut response = Response::default();
        for (id, text) in [("a", "准备好了"), ("b", "你好！"), ("c", "你好！\n")] {
            response.accept(&json!({"type":"item.completed","item":{"id":id,"type":"agent_message","text":text}}));
        }
        assert_eq!(response.text, "准备好了\n\n你好！");
        let mut next = Response::default();
        next.accept(
            &json!({"type":"item.completed","item":{"type":"agent_message","text":"重复\n\n重复"}}),
        );
        assert_eq!(next.text, "重复\n\n重复");
    }
    #[cfg(windows)]
    #[test]
    fn windows_npm_shims() {
        let dir = env::temp_dir().join(format!("dock test {}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("claude"), "#!/bin/sh").unwrap();
        assert!(in_dir(&dir, "claude").is_none());
        std::fs::write(dir.join("claude.cmd"), "@echo version 1.0").unwrap();
        assert_eq!(in_dir(&dir, "claude").unwrap(), dir.join("claude.cmd"));
        let native = dir.join("node_modules/@anthropic-ai/claude-code/bin/claude.exe");
        std::fs::create_dir_all(native.parent().unwrap()).unwrap();
        std::fs::write(&native, "stub").unwrap();
        assert_eq!(in_dir(&dir, "claude").unwrap(), native);
        assert!(resolve("other", "").is_none());
        std::fs::remove_dir_all(dir).unwrap();
    }
    #[tokio::test]
    #[ignore = "uses installed tools, no model request"]
    async fn installed_cli_versions() {
        for name in PROVIDERS {
            let result = probe(name, "", false).await.unwrap();
            println!("{name} {result}");
        }
    }
    #[test]
    fn protocols() {
        for (start, finish) in [
            (
                json!({"type":"thread.started","thread_id":"abc"}),
                json!({"type":"turn.completed"}),
            ),
            (
                json!({"type":"system","session_id":"abc"}),
                json!({"type":"result","result":"answer"}),
            ),
            (
                json!({"event":"init","conversation_id":"abc"}),
                json!({"event":"result","result":{"response":"answer","status":"SUCCESS"}}),
            ),
        ] {
            let mut r = Response::default();
            r.accept(&start);
            if start["thread_id"].is_string() {
                r.accept(&json!({"type":"item.completed","item":{"type":"agent_message","text":"answer"}}));
            }
            r.accept(&finish);
            assert!(r.finished);
            assert_eq!(r.text, "answer");
            assert_eq!(r.session.as_deref(), Some("abc"));
            assert_eq!(r.error, None);
        }
    }
    #[test]
    fn prompts_only_on_stdin() {
        for p in PROVIDERS {
            let (default_args, _) = request(p, None, None, "secret");
            assert!(!default_args.iter().any(|s| s == "--model"));
            let (args, input) = request(p, Some("id"), Some("test-model"), "secret");
            assert!(!args.join(" ").contains("secret"));
            assert!(input.contains("secret"));
            assert!(args.contains(&"id".to_string()));
            assert!(
                args.windows(2)
                    .any(|pair| pair == ["--model", "test-model"])
            );
        }
    }
}
