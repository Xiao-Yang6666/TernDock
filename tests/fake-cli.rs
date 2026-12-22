//! Offline desktop smoke test executable. Installed only under target/ by tests.
use std::{
    env,
    io::{BufRead, Read},
};

fn main() {
    let name = env::current_exe()
        .unwrap()
        .file_stem()
        .unwrap()
        .to_string_lossy()
        .to_string();
    let args = env::args().skip(1).collect::<Vec<_>>();
    if args
        .iter()
        .any(|a| a == "--ephemeral" || a == "--no-session-persistence")
    {
        assert!(
            !args
                .iter()
                .any(|s| s.contains("workspace.sqlite") || s == "resume" || s == "--resume")
        );
        if name == "codex" {
            assert!(args.windows(2).any(|w| w == ["--sandbox", "read-only"]));
        } else {
            assert!(args.windows(2).any(|w| w == ["--tools", ""]));
        }
        let mut input = String::new();
        std::io::stdin().read_to_string(&mut input).unwrap();
        if input.starts_with("Reply only with OK") {
            println!("{}", r#"{"type":"result","result":"OK"}"#);
            return;
        }
        assert!(input.contains("CODEX_OK") && input.contains("AGY_OK"));
        if args.iter().any(|s| s == "simulate-error") {
            eprintln!("summary failed");
            std::process::exit(1);
        }
        if args.iter().any(|s| s == "simulate-wait") {
            std::thread::sleep(std::time::Duration::from_secs(30));
        }
        println!(
            r#"{{"type":"result","result":"已完成跨工具切换，待验证后续修改。","session_id":"ignored"}}"#
        );
        return;
    }
    if name == "codex" {
        assert!(
            args.iter()
                .any(|a| a.starts_with("mcp_servers.terndock.args="))
        )
    }
    if name == "claude" {
        assert!(
            args.iter()
                .any(|a| a.contains("--mcp") && a.contains("workspace.sqlite"))
        )
    }
    let expected = match name.as_str() {
        "codex" => "gpt-6.3-astra",
        "claude" => "opus",
        "agy" => "gemini-4-neon-high",
        _ => panic!(),
    };
    assert!(args.windows(2).any(|pair| pair == ["--model", expected]));
    if name == "codex" {
        let mut input = String::new();
        std::io::stdin().read_to_string(&mut input).unwrap();
        assert!(!input.trim().is_empty());
        if input.trim() == "wait" {
            std::thread::sleep(std::time::Duration::from_secs(60));
        }
        assert!(args.contains(&"--json".to_string()));
        println!(
            "{}",
            r#"{"type":"thread.started","thread_id":"codex-test"}"#
        );
        let reply = if input.trim().ends_with("NEXT_STAGE") {
            assert!(!args.contains(&"resume".to_owned()));
            assert!(input.contains("只允许在测试库执行"));
            assert!(input.contains("交接摘要确认") && !input.contains("AGY_OK"));
            "FRESH_SESSION_OK"
        } else if args.contains(&"codex-test".to_owned()) && input.contains("CLAUDE_OK") {
            "RESUMED_OK"
        } else {
            "CODEX_OK"
        };
        for phase in ["commentary", "final_answer"] {
            println!(
                r#"{{"type":"item.completed","item":{{"id":"{phase}","type":"agent_message","text":"{reply}"}}}}"#
            );
        }
        println!(
            "{}",
            r#"{"type":"turn.completed","usage":{"input_tokens":77,"output_tokens":9,"cached_input_tokens":42}}"#
        );
        return;
    }
    let stdin = std::io::stdin();
    let mut lines = stdin.lock().lines();
    let mut turns = 0;
    while let Some(Ok(input)) = lines.next() {
        if input.trim().is_empty() {
            continue;
        }
        turns += 1;
        if input.contains("wait") {
            std::thread::sleep(std::time::Duration::from_secs(60));
        }
        if name == "claude" {
            if turns == 1 {
                assert!(input.contains("CODEX_OK"));
            }
            println!(
                "{}",
                r#"{"type":"result","result":"CLAUDE_OK","session_id":"claude-test"}"#
            );
        } else {
            if turns == 1 {
                assert!(input.contains("RESUMED_OK") && input.contains("\"event\":\"user\""));
            }
            println!("{}", r#"{"event":"init","conversation_id":"agy-test"}"#);
            println!(
                "{}",
                r#"{"event":"result","result":{"response":"AGY_OK","status":"SUCCESS"}}"#
            );
        }
    }
}
