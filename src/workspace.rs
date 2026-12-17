use crate::{Result, err};
use base64::{Engine, engine::general_purpose::STANDARD};
use serde_json::{Value, json};
use std::{
    io::Read,
    path::{Component, Path, PathBuf},
    process::Stdio,
    time::Duration,
};
use tokio::{io::AsyncReadExt, process::Command, time::timeout};

const MAX: usize = 768 * 1024;

fn validate(relative: &str) -> Result<()> {
    for part in Path::new(relative).components() {
        let Component::Normal(name) = part else {
            return Err("无效项目路径".into());
        };
        let name = name.to_string_lossy();
        if name
            .trim_end_matches([' ', '.'])
            .eq_ignore_ascii_case(".git")
            || (cfg!(windows) && (name.contains(':') || name.ends_with([' ', '.'])))
        {
            return Err("无效项目路径".into());
        }
    }
    Ok(())
}
pub fn resolve(root: &Path, relative: &str) -> Result<PathBuf> {
    validate(relative)?;
    let root = root.canonicalize().map_err(err)?;
    let mut path = root.clone();
    for part in Path::new(relative).components() {
        path.push(part);
        if path.is_symlink() {
            return Err("不跟随符号链接".into());
        }
    }
    let real = path.canonicalize().map_err(err)?;
    if !real.starts_with(&root) {
        return Err("路径不在工作区中".into());
    }
    Ok(real)
}

fn text_preview(mut data: Vec<u8>) -> Value {
    let truncated = data.len() > MAX;
    data.truncate(MAX);
    if truncated
        && let Err(e) = std::str::from_utf8(&data)
        && e.error_len().is_none()
    {
        data.truncate(e.valid_up_to());
    }
    if !data.contains(&0)
        && let Ok(content) = std::str::from_utf8(&data)
    {
        return json!({"content":content.trim_start_matches('\u{feff}'),"truncated":truncated});
    }
    json!({"binary":true})
}
pub fn preview(root: &Path, relative: &str) -> Result<Value> {
    let path = resolve(root, relative)?;
    if !path.is_file() {
        return Err("只能预览普通文件".into());
    }
    let mut file = std::fs::File::open(path).map_err(err)?;
    let mut data = Vec::new();
    file.by_ref()
        .take((MAX + 1) as u64)
        .read_to_end(&mut data)
        .map_err(err)?;
    let mime = if data.starts_with(b"\x89PNG\r\n\x1a\n") {
        "png"
    } else if data.starts_with(b"\xff\xd8\xff") {
        "jpeg"
    } else if data.starts_with(b"GIF89a") || data.starts_with(b"GIF87a") {
        "gif"
    } else if data.starts_with(b"RIFF") && data.get(8..12) == Some(b"WEBP") {
        "webp"
    } else {
        return Ok(text_preview(data));
    };
    const IMAGE_LIMIT: usize = 5 * 1024 * 1024;
    file.take((IMAGE_LIMIT + 1 - data.len()) as u64)
        .read_to_end(&mut data)
        .map_err(err)?;
    if data.len() > IMAGE_LIMIT {
        return Err("图片超过 5 MiB，无法预览".into());
    }
    Ok(json!({"image":format!("data:image/{mime};base64,{}",STANDARD.encode(data))}))
}

// Git reports repository-relative paths with -z, even from a project subfolder.
async fn git(dir: &str, args: &[&str], limit: usize) -> Result<Vec<u8>> {
    let mut cmd = Command::new("git");
    cmd.current_dir(dir)
        .args([
            "--no-optional-locks",
            "--literal-pathspecs",
            "-c",
            "color.ui=false",
        ])
        .args(args)
        .env("LC_ALL", "C")
        .env("GIT_TERMINAL_PROMPT", "0")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    #[cfg(windows)]
    cmd.creation_flags(0x08000000);
    let mut child = cmd
        .spawn()
        .map_err(|e| format!("无法启动 Git，请检查 PATH。{e}"))?;
    let mut out = child.stdout.take().unwrap().take((limit + 1) as u64);
    let mut errors = child.stderr.take().unwrap().take(4096);
    timeout(Duration::from_secs(20), async {
        let mut bytes = Vec::new();
        let mut diagnostics = Vec::new();
        let read_out = async {
            out.read_to_end(&mut bytes).await.map_err(err)?;
            drop(out);
            Ok::<(), String>(())
        };
        let read_err = async {
            errors.read_to_end(&mut diagnostics).await.map_err(err)?;
            drop(errors);
            Ok::<(), String>(())
        };
        tokio::try_join!(read_out, read_err)?;
        if bytes.len() > limit {
            return Ok(bytes);
        }
        if diagnostics.len() == 4096 || !child.wait().await.map_err(err)?.success() {
            return Err(String::from_utf8_lossy(&diagnostics).trim().to_owned());
        }
        Ok(bytes)
    })
    .await
    .map_err(|_| "Git 操作超时，请刷新后查看状态".to_owned())?
}
pub async fn status(dir: &str) -> Result<Value> {
    let prefix = match git(dir, &["rev-parse", "--show-prefix"], 8192).await {
        Ok(bytes) => String::from_utf8(bytes)
            .map_err(err)?
            .trim_end_matches(['\r', '\n'])
            .to_owned(),
        Err(e) if e.contains("not a git repository") => return Ok(json!({"available":false})),
        Err(e) => return Err(e),
    };
    let data = git(
        dir,
        &[
            "status",
            "--porcelain=v1",
            "-z",
            "--branch",
            "--no-renames",
            "--untracked-files=all",
            "--",
            ".",
        ],
        2 * 1024 * 1024,
    )
    .await?;
    // Drop an incomplete final record if the byte limit split a filename.
    let end = data.iter().rposition(|b| *b == 0).map_or(0, |i| i + 1);
    let mut lines = data[..end].split(|b| *b == 0);
    let header = String::from_utf8_lossy(lines.next().unwrap_or_default());
    let branch = header
        .trim_start_matches("## ")
        .trim_start_matches("No commits yet on ")
        .split("...")
        .next()
        .unwrap_or("HEAD");
    let mut entries = Vec::new();
    let mut truncated = end < data.len() || data.len() > 2 * 1024 * 1024;
    for raw in lines.filter(|r| !r.is_empty()) {
        if entries.len() >= 500 {
            truncated = true;
            break;
        }
        let Ok(row) = std::str::from_utf8(raw) else {
            truncated = true;
            continue;
        };
        if raw.len() < 4 || raw[2] != b' ' {
            continue;
        }
        let Some(path) = row[3..].strip_prefix(&prefix) else {
            continue;
        };
        if !path.is_empty() && validate(path).is_ok() {
            entries.push(json!({"xy":&row[..2],"path":path}));
        }
    }
    Ok(json!({"available":true,"branch":branch,"entries":entries,"truncated":truncated}))
}
pub async fn git_file(dir: &str, path: &str, action: &str) -> Result<Value> {
    validate(path)?;
    if path.is_empty() || Path::new(dir).join(path).is_dir() {
        return Err("请选择单个文件".into());
    }
    match action {
        "stage" | "unstage" => {
            let args = if action == "stage" {
                vec!["add", "--", path]
            } else {
                vec!["reset", "-q", "--", path]
            };
            git(dir, &args, 8192).await?;
            Ok(Value::Null)
        }
        "diff" | "cached" => {
            let mut args = vec![
                "diff",
                "--no-ext-diff",
                "--no-textconv",
                "--no-color",
                "--no-renames",
                "--relative",
            ];
            if action == "cached" {
                args.push("--cached");
            }
            args.extend(["--", path]);
            Ok(text_preview(git(dir, &args, MAX).await?))
        }
        _ => Err("未知 Git 操作".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn preview_boundaries() {
        let root = Path::new(env!("CARGO_MANIFEST_DIR"));
        for path in ["../secret", ".git/config", "C:/outside", "src"] {
            assert!(preview(root, path).is_err());
        }
        assert!(
            preview(root, "icons/icon.png").unwrap()["image"]
                .as_str()
                .unwrap()
                .starts_with("data:image/png")
        );
        assert_eq!(text_preview(vec![0, 1])["binary"], true);
        let mut data = vec![b'a'; MAX - 1];
        data.extend("汉".as_bytes());
        let shown = text_preview(data);
        assert_eq!(shown["truncated"], true);
        assert_eq!(shown["content"].as_str().unwrap().len(), MAX - 1);
    }
}
