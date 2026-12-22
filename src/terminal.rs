use crate::{Result, Store, err, project};
use base64::{Engine, engine::general_purpose::STANDARD};
use portable_pty::{ChildKiller, CommandBuilder, MasterPty, PtySize, native_pty_system};
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    io::{Read, Write},
    sync::{Arc, Mutex},
    thread,
};
use tauri::{State, ipc::Channel};

struct Session {
    killer: Box<dyn ChildKiller + Send + Sync>,
    master: Box<dyn MasterPty + Send>,
    input: std::sync::mpsc::SyncSender<String>,
}
#[derive(Clone, Default)]
pub struct Terminals(Arc<Mutex<HashMap<String, Session>>>);
impl Terminals {
    pub fn has_sessions(&self) -> Result<bool> {
        Ok(!self.0.lock().map_err(err)?.is_empty())
    }
    pub fn stop_all(&self) {
        if let Ok(mut sessions) = self.0.lock() {
            for (_, mut s) in sessions.drain() {
                let _ = s.killer.kill();
            }
        }
    }
}
fn size(cols: u16, rows: u16) -> PtySize {
    PtySize {
        cols: cols.clamp(10, 800),
        rows: rows.clamp(2, 400),
        ..Default::default()
    }
}
#[tauri::command]
pub async fn terminal_start(
    state: State<'_, Store>,
    terminals: State<'_, Terminals>,
    id: String,
    cols: u16,
    rows: u16,
    events: Channel<Value>,
) -> Result<Value> {
    let dir = project(&state, &id)?;
    let registry = terminals.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let pair = native_pty_system().openpty(size(cols, rows)).map_err(err)?;
        #[cfg(windows)]
        let shell = std::path::PathBuf::from(
            std::env::var_os("SystemRoot").unwrap_or_else(|| "C:\\Windows".into()),
        )
        .join("System32\\WindowsPowerShell\\v1.0\\powershell.exe");
        #[cfg(not(windows))]
        let shell =
            std::path::PathBuf::from(std::env::var_os("SHELL").unwrap_or_else(|| "/bin/sh".into()));
        let mut command = CommandBuilder::new(&shell);
        command.cwd(&dir);
        command.env("TERM", "xterm-256color");
        #[cfg(windows)]
        command.args(["-NoLogo", "-NoProfile"]);
        let mut reader = pair.master.try_clone_reader().map_err(err)?;
        let mut writer = pair.master.take_writer().map_err(err)?;
        let token = uuid::Uuid::new_v4().to_string();
        let (input, rx) = std::sync::mpsc::sync_channel::<String>(256);
        let mut sessions = registry.0.lock().map_err(err)?;
        if sessions.len() >= 12 {
            return Err("最多同时打开 12 个终端，请先结束不再使用的会话".into());
        }
        let mut child = pair.slave.spawn_command(command).map_err(err)?;
        drop(pair.slave);
        sessions.insert(
            token.clone(),
            Session {
                killer: child.clone_killer(),
                master: pair.master,
                input,
            },
        );
        drop(sessions);
        thread::spawn(move || {
            while let Ok(data) = rx.recv() {
                if writer.write_all(data.as_bytes()).is_err() {
                    break;
                }
            }
        });
        let key = token.clone();
        let output = events.clone();
        let reading = thread::spawn(move || {
            let mut buf = [0u8; 16384];
            loop {
                match reader.read(&mut buf) {
                    Ok(0) => break,
                    Ok(n) => {
                        if output
                            .send(json!({"data":STANDARD.encode(&buf[..n])}))
                            .is_err()
                        {
                            break;
                        }
                    }
                    Err(e) if e.kind() == std::io::ErrorKind::Interrupted => continue,
                    Err(_) => break,
                }
            }
        });
        thread::spawn(move || {
            let code = child.wait().ok().map(|e| e.exit_code());
            if let Ok(mut live) = registry.0.lock() {
                live.remove(&key);
            }
            let _ = reading.join();
            let _ = events.send(json!({"exit":code}));
        });
        Ok(json!({"token":token,"name":shell.file_stem().unwrap_or_default().to_string_lossy()}))
    })
    .await
    .map_err(err)?
}

#[tauri::command]
pub fn terminal_input(terminals: State<Terminals>, token: String, data: String) -> Result<()> {
    let sessions = terminals.0.lock().map_err(err)?;
    let session = sessions.get(&token).ok_or("终端已结束")?;
    session.input.try_send(data).map_err(err)
}
#[tauri::command]
pub fn terminal_resize(
    terminals: State<Terminals>,
    token: String,
    cols: u16,
    rows: u16,
) -> Result<()> {
    let sessions = terminals.0.lock().map_err(err)?;
    if let Some(session) = sessions.get(&token) {
        session.master.resize(size(cols, rows)).map_err(err)?;
    }
    Ok(())
}
#[tauri::command]
pub async fn terminal_stop(terminals: State<'_, Terminals>, token: String) -> Result<()> {
    let session = terminals.0.lock().map_err(err)?.remove(&token);
    if let Some(mut session) = session {
        tauri::async_runtime::spawn_blocking(move || session.killer.kill().map_err(err))
            .await
            .map_err(err)??;
    }
    Ok(())
}
