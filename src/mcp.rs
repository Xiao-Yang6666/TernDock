//! Stdio task tools. Per-launch configuration scopes a provider to its own chat.
use crate::{Result, err, now};
use rusqlite::{Connection, OptionalExtension, params};
use serde_json::{Value, json};
use std::{
    io::{self, BufRead, Write},
    path::{Path, PathBuf},
    time::Duration,
};

pub struct Bridge {
    pub db: PathBuf,
    pub chat: String,
    pub enabled: bool,
}
impl Bridge {
    pub fn configure(&self, provider: &str, args: &mut Vec<String>) {
        if !self.enabled {
            return;
        }
        let Ok(exe) = std::env::current_exe() else {
            return;
        };
        let params = json!(["--mcp", self.db, self.chat]);
        match provider {
            "codex" => {
                // JSON string literals and string arrays are also TOML basic values.
                args.splice(
                    1..1,
                    [
                        "-c".into(),
                        format!("mcp_servers.terndock.command={}", json!(exe)),
                        "-c".into(),
                        format!("mcp_servers.terndock.args={params}"),
                    ],
                );
            }
            "claude" => {
                args.extend(["--mcp-config".into(),json!({"mcpServers":{"terndock":{"command":exe,"args":params}}}).to_string(),
                    "--allowedTools".into(),"mcp__terndock__terndock_list_tasks,mcp__terndock__terndock_update_task,mcp__terndock__terndock_ask_question,mcp__terndock__terndock_questions".into()]);
            }
            _ => {}
        }
    }
}

pub fn init(db: &Connection) -> Result<()> {
    db.busy_timeout(Duration::from_secs(3)).map_err(err)?;
    db.execute_batch("CREATE TABLE IF NOT EXISTS questions (id TEXT PRIMARY KEY,chat_id TEXT NOT NULL,question TEXT NOT NULL, answer TEXT NOT NULL DEFAULT '',status TEXT NOT NULL DEFAULT 'open', created INTEGER NOT NULL,updated INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS question_chat ON questions(chat_id,status);
    CREATE TABLE IF NOT EXISTS delivered_answers (id TEXT PRIMARY KEY);
    CREATE TABLE IF NOT EXISTS task_notes(chat_id TEXT PRIMARY KEY,body TEXT NOT NULL,revision INTEGER NOT NULL);
    CREATE TRIGGER IF NOT EXISTS forget_notes AFTER DELETE ON chats BEGIN
        DELETE FROM task_notes WHERE chat_id=OLD.id;
    END;
    CREATE TRIGGER IF NOT EXISTS note_delivered AFTER INSERT ON delivered_answers BEGIN
        INSERT INTO task_notes(chat_id,body,revision)
        SELECT chat_id,'问：'||question||char(10)||'答：'||answer,1 FROM questions WHERE id=NEW.id
        ON CONFLICT(chat_id) DO UPDATE SET revision=revision+1,
          body=trim(body||char(10)||char(10)||excluded.body,char(10));
    END;
    CREATE TRIGGER IF NOT EXISTS delete_answer_receipt AFTER DELETE ON questions BEGIN
        DELETE FROM delivered_answers WHERE id=OLD.id;
    END;
    CREATE TABLE IF NOT EXISTS task_outcome (chat_id TEXT PRIMARY KEY,status TEXT NOT NULL);
    CREATE TRIGGER IF NOT EXISTS delete_task_data AFTER DELETE ON chats BEGIN
        DELETE FROM questions WHERE chat_id=OLD.id;
        DELETE FROM task_outcome WHERE chat_id=OLD.id;
    END;").map_err(err)
}

pub fn ask(db: &Connection, chat: &str, question: &str) -> Result<String> {
    let q = question.trim();
    if q.is_empty() || q.chars().count() > 2000 {
        return Err("问题需要 1 至 2000 个字符".into());
    }
    let id = uuid::Uuid::new_v4().to_string();
    let tx = db.unchecked_transaction().map_err(err)?;
    if tx.execute("INSERT INTO questions(id,chat_id,question,created,updated) SELECT ?1,id,?2,?3,?3 FROM chats WHERE id=?4",params![id,q,now(),chat]).map_err(err)?!=1{return Err("找不到任务".into())}
    tx.execute("UPDATE chats SET status='waiting',updated=?1,data=json_set(data,'$.status','waiting','$.updated',?1) WHERE id=?2 AND status!='running'",params![now(),chat]).map_err(err)?;
    tx.execute("DELETE FROM task_outcome WHERE chat_id=?", [chat])
        .map_err(err)?;
    tx.commit().map_err(err)?;
    Ok(id)
}
pub fn answer(db: &Connection, id: &str, text: &str) -> Result<()> {
    let text = text.trim();
    if text.is_empty() || text.chars().count() > 4000 {
        return Err("回答需要 1 至 4000 个字符".into());
    }
    if db.execute("UPDATE questions SET answer=?,status='answered',updated=? WHERE id=? AND status='open'",params![text,now(),id]).map_err(err)?!=1{return Err("问题不存在或已经回答".into())}
    Ok(())
}
pub fn questions(db: &Connection, chat: Option<&str>) -> Result<Vec<Value>> {
    let mut stmt=db.prepare("SELECT q.id,q.chat_id,q.question,q.answer,q.status,q.updated,c.title,c.dir FROM questions q JOIN chats c ON c.id=q.chat_id WHERE (?1 IS NULL OR q.chat_id=?1) ORDER BY (q.status='open') DESC,q.updated DESC LIMIT 200").map_err(err)?;
    stmt.query_map([chat],|r|Ok(json!({"id":r.get::<_,String>(0)?,"chat_id":r.get::<_,String>(1)?,"question":r.get::<_,String>(2)?,"answer":r.get::<_,String>(3)?,"status":r.get::<_,String>(4)?,"updated":r.get::<_,u64>(5)?,"title":r.get::<_,String>(6)?,"dir":r.get::<_,String>(7)?}))).map_err(err)?.collect::<rusqlite::Result<_>>().map_err(err)
}
pub fn undelivered(db: &Connection, chat: &str) -> Result<Vec<(String, String)>> {
    let mut stmt=db.prepare("SELECT id,question,answer FROM questions WHERE chat_id=? AND status='answered' AND id NOT IN (SELECT id FROM delivered_answers) ORDER BY updated LIMIT 5").map_err(err)?;
    stmt.query_map([chat], |r| {
        Ok((
            r.get(0)?,
            format!(
                "问题：{}\n用户回答：{}",
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?
            ),
        ))
    })
    .map_err(err)?
    .collect::<rusqlite::Result<_>>()
    .map_err(err)
}

// Backfill once per existing task, without recreating notes the user has cleared.
pub fn migrate_notes(db: &Connection) -> Result<()> {
    db.execute_batch("INSERT OR IGNORE INTO task_notes(chat_id,body,revision)
        SELECT chat_id,body,1
        FROM (SELECT chat_id,group_concat('问：'||question||char(10)||'答：'||answer,char(10)||char(10)) body
        FROM (SELECT q.* FROM questions q JOIN delivered_answers d ON d.id=q.id
        WHERE NOT EXISTS(SELECT 1 FROM task_notes n WHERE n.chat_id=q.chat_id) ORDER BY q.updated,q.id)
        GROUP BY chat_id);").map_err(err)
}

pub fn notes(db: &Connection, id: &str) -> Result<(String, u64)> {
    Ok(db
        .query_row(
            "SELECT body,revision FROM task_notes WHERE chat_id=?",
            [id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()
        .map_err(err)?
        .unwrap_or_default())
}
pub fn delivered(db: &Connection, id: &str) -> Result<()> {
    db.execute("INSERT OR IGNORE INTO delivered_answers SELECT id FROM questions WHERE id=? AND status='answered'",[id]).map_err(err)?;
    Ok(())
}
pub fn has_open(db: &Connection, chat: &str) -> Result<bool> {
    db.query_row(
        "SELECT EXISTS(SELECT 1 FROM questions WHERE chat_id=? AND status='open')",
        [chat],
        |r| r.get(0),
    )
    .map_err(err)
}
pub fn outcome(db: &Connection, chat: &str) -> Result<Option<String>> {
    db.query_row(
        "SELECT status FROM task_outcome WHERE chat_id=?",
        [chat],
        |r| r.get(0),
    )
    .optional()
    .map_err(err)
}
fn update(db: &Connection, chat: &str, status: &str) -> Result<Value> {
    if !["todo", "waiting", "done"].contains(&status) {
        return Err("状态无效".into());
    }
    let tx = db.unchecked_transaction().map_err(err)?;
    if status != "waiting" && has_open(&tx, chat)? {
        return Err("请先处理待确认问题".into());
    }
    let current: String = tx
        .query_row("SELECT status FROM chats WHERE id=?", [chat], |r| r.get(0))
        .map_err(|_| "找不到任务")?;
    if current == "running" {
        tx.execute(
            "INSERT OR REPLACE INTO task_outcome VALUES(?,?)",
            params![chat, status],
        )
        .map_err(err)?;
    } else {
        tx.execute("UPDATE chats SET status=?1,updated=?2,data=json_set(data,'$.status',?1,'$.updated',?2) WHERE id=?3",params![status,now(),chat]).map_err(err)?;
    }
    tx.commit().map_err(err)?;
    Ok(json!({"chat_id":chat,"status":status,"deferred":current=="running"}))
}

fn tools() -> Value {
    json!([
        {"name":"terndock_list_tasks","description":"Get the current task and its ID.","inputSchema":{"type":"object","properties":{"status":{"type":"string"},"chat_id":{"type":"string"}}}},
        {"name":"terndock_update_task","description":"Set the task outcome after this turn succeeds.","inputSchema":{"type":"object","required":["status"],"properties":{"chat_id":{"type":"string"},"status":{"enum":["todo","waiting","done"],"type":"string"}}}},
        {"name":"terndock_ask_question","description":"Ask the user for a decision. Waits up to 35 seconds for a reply. If still open, pause work and check terndock_questions next turn.","inputSchema":{"type":"object","required":["question"],"properties":{"chat_id":{"type":"string"},"question":{"type":"string","maxLength":2000},"wait":{"type":"boolean"}}}},
        {"name":"terndock_questions","description":"Read open questions and user answers for this task.","inputSchema":{"type":"object","properties":{"chat_id":{"type":"string"}}}}
    ])
}
fn call(db: &Connection, scope: Option<&str>, name: &str, args: &Value) -> Result<Value> {
    let id = args["chat_id"].as_str().or(scope);
    if scope.is_some() && id != scope {
        return Err("无法访问其他对话".into());
    }
    if name == "terndock_list_tasks" {
        let mut stmt=db.prepare("SELECT id,title,status,updated FROM chats WHERE (?1 IS NULL OR id=?1) AND (?2 IS NULL OR status=?2) ORDER BY updated DESC LIMIT 100").map_err(err)?;
        let rows=stmt.query_map(params![id,args["status"].as_str()],|r|Ok(json!({"id":r.get::<_,String>(0)?,"title":r.get::<_,String>(1)?,"status":r.get::<_,String>(2)?,"updated":r.get::<_,u64>(3)?}))).map_err(err)?.collect::<rusqlite::Result<Vec<_>>>().map_err(err)?;
        return Ok(json!(rows));
    }
    let chat = id.ok_or("请指定 chat_id")?;
    match name {
        "terndock_update_task" => update(db, chat, args["status"].as_str().unwrap_or_default()),
        "terndock_questions" => Ok(json!(questions(db, Some(chat))?)),
        "terndock_ask_question" => {
            let q = ask(db, chat, args["question"].as_str().unwrap_or_default())?;
            if args["wait"].as_bool().unwrap_or(scope.is_some()) {
                for _ in 0..100 {
                    std::thread::sleep(Duration::from_millis(350));
                    let answer: String = db
                        .query_row("SELECT answer FROM questions WHERE id=?", [&q], |r| {
                            r.get(0)
                        })
                        .map_err(err)?;
                    if !answer.is_empty() {
                        delivered(db, &q)?;
                        return Ok(json!({"question_id":q,"status":"answered","answer":answer}));
                    }
                }
            }
            Ok(json!({"question_id":q,"status":"open"}))
        }
        _ => Err("工具不存在".into()),
    }
}
fn handle(db: &Connection, scope: Option<&str>, request: &Value) -> Value {
    let Some(id) = request.get("id") else {
        return Value::Null;
    };
    let result = match request["method"].as_str().unwrap_or_default() {
        "initialize" => {
            json!({"protocolVersion":"2025-06-18","capabilities":{"tools":{}},"serverInfo":{"name":"terndock","version":env!("CARGO_PKG_VERSION")}})
        }
        "ping" => json!({}),
        "tools/list" => json!({"tools":tools()}),
        "tools/call" => {
            let result = call(
                db,
                scope,
                request["params"]["name"].as_str().unwrap_or_default(),
                &request["params"]["arguments"],
            );
            json!({"isError":result.is_err(),"content":[{"type":"text","text":result.map(|v|v.to_string()).unwrap_or_else(|e|e)}]})
        }
        _ => return json!({"jsonrpc":"2.0","id":id,"error":{"code":-32601,"message":"方法不存在"}}),
    };
    json!({"jsonrpc":"2.0","id":id,"result":result})
}
pub fn run_stdio(path: &Path, scope: Option<&str>) -> Result<()> {
    let db = Connection::open_with_flags(path, rusqlite::OpenFlags::SQLITE_OPEN_READ_WRITE)
        .map_err(err)?;
    init(&db)?;
    for line in io::stdin().lock().lines() {
        let response = match serde_json::from_str::<Value>(&line.map_err(err)?) {
            Ok(v) => handle(&db, scope, &v),
            Err(_) => {
                json!({"jsonrpc":"2.0","id":null,"error":{"code":-32700,"message":"Parse error"}})
            }
        };
        if !response.is_null() {
            println!("{response}");
            io::stdout().flush().map_err(err)?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn notes_are_scoped_idempotent_and_migrated_once() {
        let dock = crate::Dock::init(Connection::open_in_memory().unwrap()).unwrap();
        let db = &dock.db;
        let mut c = crate::Chat::new("test".into(), "codex".into());
        c.save(db).unwrap();
        let q = ask(db, &c.id, "执行范围？").unwrap();
        answer(db, &q, "仅测试库").unwrap();
        assert_eq!(notes(db, &c.id).unwrap(), (String::new(), 0));
        delivered(db, &q).unwrap();
        delivered(db, &q).unwrap();
        let expected = ("问：执行范围？\n答：仅测试库".to_string(), 1);
        assert_eq!(notes(db, &c.id).unwrap(), expected);
        assert_eq!(notes(db, "other").unwrap().1, 0);
        db.execute("DELETE FROM task_notes", []).unwrap();
        migrate_notes(db).unwrap();
        assert_eq!(notes(db, &c.id).unwrap(), expected);
        db.execute("UPDATE task_notes SET body='',revision=2", [])
            .unwrap();
        migrate_notes(db).unwrap();
        assert_eq!(notes(db, &c.id).unwrap(), (String::new(), 2));
        db.execute("DELETE FROM chats", []).unwrap();
        assert_eq!(notes(db, &c.id).unwrap().1, 0);
    }
    #[test]
    fn scoped_updates_and_answers() {
        let dock = crate::Dock::init(Connection::open_in_memory().unwrap()).unwrap();
        let mut c = crate::Chat::new("test".into(), "codex".into());
        let db = &dock.db;
        c.save(db).unwrap();
        assert!(
            call(
                db,
                Some(&c.id),
                "terndock_update_task",
                &json!({"chat_id":"other","status":"done"})
            )
            .is_err()
        );
        update(db, &c.id, "done").unwrap();
        assert_eq!(dock.load(&c.id).unwrap().status, "done");
        let q = ask(db, &c.id, "Which?").unwrap();
        assert_eq!(dock.load(&c.id).unwrap().status, "waiting");
        assert!(update(db, &c.id, "done").is_err());
        assert!(answer(db, &q, "  ").is_err());
        answer(db, &q, "A").unwrap();
        assert!(answer(db, &q, "B").is_err());
        assert_eq!(undelivered(db, &c.id).unwrap().len(), 1);
        delivered(db, &q).unwrap();
        assert!(undelivered(db, &c.id).unwrap().is_empty());
        assert_eq!(questions(db, Some(&c.id)).unwrap()[0]["answer"], "A");
        c.status = "running".into();
        c.save(db).unwrap();
        update(db, &c.id, "done").unwrap();
        assert_eq!(dock.load(&c.id).unwrap().status, "running");
        assert_eq!(outcome(db, &c.id).unwrap().as_deref(), Some("done"));
        db.execute("DELETE FROM chats", []).unwrap();
        assert!(questions(db, None).unwrap().is_empty());
        assert!(ask(db, &c.id, "orphan").is_err());
    }
}
