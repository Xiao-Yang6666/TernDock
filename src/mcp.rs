//! Small, dependency-free MCP bridge for task state.
//!
//! The desktop UI uses the same SQLite tables. A future provider adapter can
//! launch `TernDock.exe --mcp` and give an Agent the three task tools below.
use rusqlite::{params, Connection};
use serde_json::{json, Value};
use std::io::{self, BufRead, Write};

pub fn tools() -> Value {
    json!([{
        "name":"terndock_list_tasks",
        "description":"List TernDock tasks and their status",
        "inputSchema":{"type":"object","properties":{"status":{"type":"string"},"chat_id":{"type":"string"}}}
    },{
        "name":"terndock_update_task",
        "description":"Update a TernDock task status. Allowed values are todo, waiting and done.",
        "inputSchema":{"type":"object","required":["chat_id","status"],"properties":{"chat_id":{"type":"string"},"status":{"type":"string"}}}
    },{
        "name":"terndock_ask_question",
        "description":"Create a question for the user in the TernDock inbox.",
        "inputSchema":{"type":"object","required":["chat_id","question"],"properties":{"chat_id":{"type":"string"},"question":{"type":"string"}}}
    }])
}

fn result(id: &Value, value: Value) -> Value {
    json!({"jsonrpc":"2.0","id":id,"result":{"content":[{"type":"text","text":serde_json::to_string(&value).unwrap_or_default()}]}})
}

pub fn handle(db: &Connection, request: &Value) -> Value {
    let id = &request["id"];
    let method = request["method"].as_str().unwrap_or_default();
    if method == "initialize" {
        return json!({"jsonrpc":"2.0","id":id,"result":{"protocolVersion":"2024-11-05","capabilities":{"tools":{}},"serverInfo":{"name":"terndock","version":env!("CARGO_PKG_VERSION")}}});
    }
    if method == "notifications/initialized" { return Value::Null; }
    if method == "tools/list" { return json!({"jsonrpc":"2.0","id":id,"result":{"tools":tools()}}); }
    if method != "tools/call" { return json!({"jsonrpc":"2.0","id":id,"error":{"code":-32601,"message":"方法不存在"}}); }
    let name = request.pointer("/params/name").and_then(Value::as_str).unwrap_or_default();
    let args = &request["params"]["arguments"];
    match name {
        "terndock_list_tasks" => {
            let mut stmt = match db.prepare("SELECT id,title,dir,status,updated FROM chats WHERE (?1 IS NULL OR status=?1) AND (?2 IS NULL OR id=?2) ORDER BY updated DESC") { Ok(s) => s, Err(e) => return result(id, json!({"error":e.to_string()})) };
            let status = args.get("status").and_then(Value::as_str).map(str::to_owned);
            let chat = args.get("chat_id").and_then(Value::as_str).map(str::to_owned);
            let rows = stmt.query_map(params![status, chat], |r| Ok(json!({"id":r.get::<_,String>(0)?,"title":r.get::<_,String>(1)?,"dir":r.get::<_,String>(2)?,"status":r.get::<_,String>(3)?,"updated":r.get::<_,u64>(4)?}))).ok().into_iter().flatten().filter_map(Result::ok).collect::<Vec<_>>();
            result(id, json!(rows))
        }
        "terndock_update_task" => {
            let chat = args.get("chat_id").and_then(Value::as_str).unwrap_or_default();
            let status = args.get("status").and_then(Value::as_str).unwrap_or_default();
            if !["todo", "waiting", "done"].contains(&status) { return result(id, json!({"error":"状态无效"})); }
            match db.execute("UPDATE chats SET status=?,updated=? WHERE id=?", params![status, crate::now(), chat]) { Ok(1) => result(id, json!({"ok":true,"chat_id":chat,"status":status})), Ok(_) => result(id, json!({"error":"找不到任务"})), Err(e) => result(id, json!({"error":e.to_string()})) }
        }
        "terndock_ask_question" => {
            let chat = args.get("chat_id").and_then(Value::as_str).unwrap_or_default();
            let question = args.get("question").and_then(Value::as_str).unwrap_or_default().trim();
            if chat.is_empty() || question.is_empty() { return result(id, json!({"error":"chat_id 和 question 不能为空"})); }
            let question_id = uuid::Uuid::new_v4().to_string();
            let time = crate::now();
            match db.execute("INSERT INTO questions(id,chat_id,question,created,updated) VALUES(?,?,?,?,?)", params![question_id,chat,question,time,time]) { Ok(_) => result(id, json!({"ok":true,"question_id":question_id,"status":"open"})), Err(e) => result(id, json!({"error":e.to_string()})) }
        }
        _ => json!({"jsonrpc":"2.0","id":id,"error":{"code":-32602,"message":"工具不存在"}}),
    }
}

pub fn run_stdio(path: &std::path::Path) -> Result<(), String> {
    let db = Connection::open(path).map_err(|e| e.to_string())?;
    db.execute_batch("CREATE TABLE IF NOT EXISTS chats (id TEXT PRIMARY KEY,title TEXT,dir TEXT,agent TEXT,status TEXT,updated INTEGER,data TEXT); CREATE TABLE IF NOT EXISTS questions (id TEXT PRIMARY KEY,chat_id TEXT NOT NULL,question TEXT NOT NULL,answer TEXT NOT NULL DEFAULT '',status TEXT NOT NULL DEFAULT 'open',created INTEGER NOT NULL,updated INTEGER NOT NULL);").map_err(|e| e.to_string())?;
    let stdin = io::stdin();
    for line in stdin.lock().lines() {
        let value = serde_json::from_str::<Value>(&line.map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
        let response = handle(&db, &value);
        if !response.is_null() { println!("{}", response); io::stdout().flush().map_err(|e| e.to_string())?; }
    }
    Ok(())
}
