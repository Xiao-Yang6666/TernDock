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

pub(crate) const MAX: usize = 768 * 1024;

pub(crate) fn validate(relative: &str) -> Result<()> {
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
        return json!({"content":content.strip_prefix('\u{feff}').unwrap_or(content),"bom":content.starts_with('\u{feff}'),"truncated":truncated});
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
pub(crate) async fn git(dir: &str, args: &[&str], limit: usize) -> Result<Vec<u8>> {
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
        .env("GIT_NO_LAZY_FETCH", "1")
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
pub async fn create_worktree(dir: &str) -> Result<String> {
    let prefix = git(dir, &["rev-parse", "--show-prefix"], 8192).await?;
    if !prefix.iter().all(|b| matches!(b, b'\r' | b'\n')) {
        return Err("请先打开 Git 仓库根目录，再创建隔离工作区".into());
    }
    let root = Path::new(dir);
    let parent = root.parent().ok_or("无法在项目旁创建目录")?;
    let id = uuid::Uuid::new_v4().simple().to_string();
    let short = &id[..12];
    let dest = parent.join(format!(
        "{}-td-{short}",
        root.file_name().ok_or("无效项目名")?.to_string_lossy()
    ));
    let path = dest.to_str().ok_or("项目路径无法编码")?;
    if dest.try_exists().map_err(err)? {
        return Err("目标目录已存在".into());
    }
    git(
        dir,
        &[
            "worktree",
            "add",
            "--quiet",
            "-b",
            &format!("terndock/{short}"),
            "--",
            path,
            "HEAD",
        ],
        8192,
    )
    .await
    .map_err(|e| format!("创建隔离工作区失败，请检查 git worktree list 和 {path}。{e}"))?;
    Ok(path.to_owned())
}
pub async fn head(dir: &str) -> Option<String> {
    let raw = timeout(
        Duration::from_millis(1200),
        git(dir, &["rev-parse", "--verify", "HEAD"], 128),
    )
    .await
    .ok()?
    .ok()?;
    let rev = String::from_utf8(raw).ok()?.trim().to_string();
    valid_revision(&rev).then_some(rev)
}
pub(crate) fn valid_revision(rev: &str) -> bool {
    matches!(rev.len(), 40 | 64) && rev.bytes().all(|b| b.is_ascii_hexdigit())
}

// This is a project snapshot. Other conversations can use the same directory.
pub async fn archive_snapshot(dir: &str, base: Option<&str>) -> Result<Value> {
    let mut value = status(dir).await?;
    if value["available"] != true {
        return Ok(value);
    }
    let head = head(dir).await;
    let start = base.filter(|s| valid_revision(s)).or(head.as_deref());
    value["head"] = json!(head);
    value["base"] = json!(start);
    value["from_start"] = json!(base.is_some() && base == start);
    let mut args = vec![
        "-c",
        "core.quotePath=false",
        "diff",
        "--src-prefix=a/",
        "--dst-prefix=b/",
        "--no-ext-diff",
        "--no-textconv",
        "--no-color",
        "--no-renames",
        "--relative",
    ];
    if let Some(rev) = start {
        args.push(rev);
    }
    args.extend(["--", "."]);
    const LIMIT: usize = 256 * 1024;
    match git(dir, &args, LIMIT).await {
        Ok(mut raw) => {
            value["patch_truncated"] = json!(raw.len() > LIMIT);
            raw.truncate(LIMIT);
            value["patch"] = json!(String::from_utf8_lossy(&raw));
        }
        Err(reason) => value["patch_error"] = json!(reason),
    }
    Ok(value)
}

// Only compare complete patches against an identical base. A path absent from
// the new diff may have been reverted, so don't label it as a deleted file.
pub fn compare_patches(previous: &Value, current: &Value) -> Option<Value> {
    use std::collections::{BTreeMap, BTreeSet};
    fn files(snapshot: &Value) -> Option<BTreeMap<String, &str>> {
        if snapshot["patch_truncated"] != false || snapshot["truncated"] != false {
            return None;
        }
        let mut files = BTreeMap::new();
        let patch = snapshot["patch"].as_str()?;
        for block in patch
            .strip_prefix("diff --git ")
            .unwrap_or(patch)
            .split("\ndiff --git ")
            .filter(|s| !s.is_empty())
        {
            let header = block.lines().next()?;
            let path = header
                .strip_prefix("a/")
                .and_then(|paths| {
                    paths
                        .match_indices(" b/")
                        .find_map(|(i, _)| (paths[..i] == paths[i + 3..]).then_some(&paths[..i]))
                })
                .unwrap_or(header);
            files.insert(path.to_owned(), block.trim_end_matches('\n'));
        }
        for item in snapshot["entries"].as_array()? {
            if item["xy"] == "??" {
                files.insert(item["path"].as_str()?.to_owned(), "??");
            }
        }
        Some(files)
    }
    if previous["base"].as_str()? != current["base"].as_str()? {
        return None;
    }
    let a = files(previous)?;
    let b = files(current)?;
    let paths: BTreeSet<_> = a.keys().chain(b.keys()).collect();
    let delta: Vec<_> = paths
        .iter()
        .filter_map(|p| {
            let change = match (a.get(*p), b.get(*p)) {
                (None, Some(_)) => "新增差异",
                (Some(_), None) => "差异消失",
                (Some(x), Some(y)) if x != y => "差异更新",
                _ => return None,
            };
            Some(format!("{change}  {p}"))
        })
        .collect();
    Some(json!(delta))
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
// Prefer whole-file context. For large files, re-read a compact patch so
// unchanged lines do not push the actual edit past the preview budget.
pub(crate) async fn single_patch(dir: &str, mut args: Vec<&str>) -> Result<Value> {
    let mut raw = git(dir, &args, MAX).await?;
    let compact = raw.len() > MAX || raw.iter().filter(|b| **b == b'\n').count() >= 10000;
    if compact {
        if let Some(context) = args.iter_mut().find(|a| **a == "--unified=10000") {
            *context = "--unified=5";
        }
        raw = git(dir, &args, MAX).await?;
    }
    let mut value = text_preview(raw);
    value["compact"] = json!(compact);
    Ok(value)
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
                "--unified=10000",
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
            single_patch(dir, args).await
        }
        _ => Err("未知 Git 操作".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn compare_only_compatible_snapshots() {
        let old = json!({"base":"A","patch_truncated":false,"truncated":false,
            "entries":[{"xy":"??","path":"文档.md"}],"patch":"diff --git a/app file.rs b/app file.rs\n+old\ndiff --git a/same b/same\n+same\n"});
        let mut next = old.clone();
        next["patch"] = json!(
            "diff --git a/app file.rs b/app file.rs\n+new\ndiff --git a/same b/same\n+same\n"
        );
        next["entries"] = json!([]);
        assert_eq!(
            compare_patches(&old, &next).unwrap(),
            json!(["差异更新  app file.rs", "差异消失  文档.md"])
        );
        next["patch_truncated"] = json!(true);
        assert!(compare_patches(&old, &next).is_none());
        next["patch_truncated"] = json!(false);
        next["base"] = json!("B");
        assert!(compare_patches(&old, &next).is_none());
    }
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

#[cfg(test)]
mod worktree_tests {
    use super::*;
    #[tokio::test]
    async fn isolated_checkout_uses_only_head() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().join("test project");
        std::fs::create_dir_all(root.join("folder")).unwrap();
        let dir = root.to_str().unwrap();
        git(dir, &["init", "-q"], 1024).await.unwrap();
        std::fs::write(root.join("file"), "original").unwrap();
        git(dir, &["add", "file"], 1024).await.unwrap();
        git(
            dir,
            &[
                "-c",
                "user.name=Test",
                "-c",
                "user.email=test@example.invalid",
                "-c",
                "commit.gpgsign=false",
                "commit",
                "-qm",
                "initial",
            ],
            1024,
        )
        .await
        .unwrap();
        std::fs::write(root.join("file"), "draft").unwrap();
        assert!(
            create_worktree(root.join("folder").to_str().unwrap())
                .await
                .is_err()
        );
        let path = create_worktree(dir).await.unwrap();
        assert_eq!(
            std::fs::read_to_string(Path::new(&path).join("file")).unwrap(),
            "original"
        );
        assert_eq!(std::fs::read_to_string(root.join("file")).unwrap(), "draft");
        assert!(
            git(&path, &["branch", "--show-current"], 1024)
                .await
                .unwrap()
                .starts_with(b"terndock/")
        );
    }
}
