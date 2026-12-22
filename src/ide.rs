use crate::{Result, Store, err, project, workspace};
use ignore::WalkBuilder;
use regex::RegexBuilder;
use serde::Deserialize;
use serde_json::{Value, json};
use std::{
    fs,
    io::{Read, Write},
    path::Path,
    sync::atomic::{AtomicU64, Ordering},
};
use tauri::State;

#[derive(Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Mode {
    Text,
    File,
    Symbol,
}

#[derive(Deserialize)]
pub struct Search {
    mode: Mode,
    query: String,
    #[serde(default)]
    case_sensitive: bool,
    #[serde(default)]
    regex: bool,
    #[serde(default)]
    file_filter: String,
}

static CURRENT: AtomicU64 = AtomicU64::new(0);
#[tauri::command]
pub async fn ide_search(state: State<'_, Store>, id: String, request: Search) -> Result<Value> {
    let dir = project(&state, &id)?;
    let serial = CURRENT.fetch_add(1, Ordering::Relaxed) + 1;
    tauri::async_runtime::spawn_blocking(move || search(Path::new(&dir), request, serial))
        .await
        .map_err(err)?
}

fn search(root: &Path, s: Search, serial: u64) -> Result<Value> {
    if s.query.len() > 512 || s.file_filter.len() > 256 {
        return Err("搜索条件过长".into());
    }
    if matches!(s.mode, Mode::Text) && s.query.is_empty() {
        return Ok(json!({"rows":[]}));
    }
    let root = root.canonicalize().map_err(err)?;
    let mut walk = WalkBuilder::new(&root);
    walk.hidden(false)
        .follow_links(false)
        .require_git(false)
        .sort_by_file_path(|a, b| a.cmp(b))
        .filter_entry(|e| {
            e.depth() == 0
                || !(e.file_type().is_some_and(|t| t.is_symlink())
                    || matches!(
                        e.file_name().to_str(),
                        Some(
                            ".git"
                                | ".svn"
                                | ".hg"
                                | "node_modules"
                                | "target"
                                | "dist"
                                | ".next"
                                | ".venv"
                                | ".idea"
                                | "__pycache__"
                        )
                    ))
        });
    let pattern = if s.regex && matches!(s.mode, Mode::Text) {
        s.query.clone()
    } else {
        regex::escape(&s.query)
    };
    let re = RegexBuilder::new(&pattern)
        .case_insensitive(!s.case_sensitive)
        .size_limit(2_000_000)
        .build()
        .map_err(err)?;
    let declarations=regex::Regex::new(r"(?x)^\s*(?:(?:pub(?:\([^)]*\))?|export|default|public|protected|private|static|final|abstract|async|unsafe|extern|open|override|internal|inline|declare|virtual|suspend)\s+)*(?:(?:fn|struct|trait|enum|mod|impl|type|class|record|interface|object|function|def|fun|const|let|var|namespace|class|func(?:\s+\([^)]+\))?)\s+([$\w]+)|(?:[\w.<>\[\]?]+)\s+([$\w]+)\s*\([^;]*\)\s*(?:throws\s+[\w.,\s]+)?\s*\{)").unwrap();
    let filter = s.file_filter.to_lowercase();
    let mut rows = Vec::new();
    let mut skipped = 0;
    let mut bytes = 0u64;
    let mut limited = false;
    let mut scanned = 0;
    'files: for entry in walk.build() {
        if serial != 0 && CURRENT.load(Ordering::Relaxed) != serial {
            return Err("搜索已取消".into());
        }
        let Ok(entry) = entry else {
            skipped += 1;
            continue;
        };
        if !entry.file_type().is_some_and(|f| f.is_file()) {
            continue;
        }
        let file = entry.path();
        let Some(path) = file.strip_prefix(&root).ok().and_then(Path::to_str) else {
            continue;
        };
        let path = path.replace(std::path::MAIN_SEPARATOR, "/");
        if workspace::validate(&path).is_err() || !path.to_lowercase().contains(&filter) {
            continue;
        }
        scanned += 1;
        if scanned > 80000 || bytes > 256 * 1024 * 1024 {
            limited = true;
            break;
        }
        if matches!(s.mode, Mode::File) {
            let mut chars = s
                .query
                .chars()
                .filter(|c| !c.is_whitespace())
                .flat_map(char::to_lowercase)
                .peekable();
            for c in path.chars().flat_map(char::to_lowercase) {
                if Some(&c) == chars.peek() {
                    chars.next();
                }
            }
            if chars.peek().is_none() {
                rows.push(json!({"path":path,"line":1,"text":""}))
            }
        } else {
            if !entry
                .metadata()
                .is_ok_and(|m| m.len() <= workspace::MAX as u64)
            {
                skipped += 1;
                continue;
            }
            let Ok(f) = fs::File::open(file) else {
                skipped += 1;
                continue;
            };
            let mut content = String::new();
            if f.take(workspace::MAX as u64 + 1)
                .read_to_string(&mut content)
                .is_err()
                || content.len() > workspace::MAX
                || content.contains('\0')
            {
                skipped += 1;
                continue;
            }
            bytes += content.len() as u64;
            for (i, line) in content.trim_start_matches('\u{feff}').lines().enumerate() {
                if i >= 10000 {
                    skipped += 1;
                    break;
                }
                let (start, end) = if matches!(s.mode, Mode::Symbol) {
                    let Some(cap) = declarations.captures(line) else {
                        continue;
                    };
                    let name = cap.get(1).or_else(|| cap.get(2)).unwrap();
                    if !re.is_match(name.as_str()) {
                        continue;
                    }
                    (name.start(), name.end())
                } else {
                    let Some(hit) = re.find(line) else { continue };
                    (hit.start(), hit.end())
                };
                let column = line[..start].encode_utf16().count();
                let length = line[start..end].encode_utf16().count();
                let clip = line[..start]
                    .char_indices()
                    .rev()
                    .nth(54)
                    .map(|x| x.0)
                    .unwrap_or(0);
                let text: String = line[clip..].chars().take(200).collect();
                rows.push(json!({"path":path,"line":i+1,"column":column,"length":length,"text":text,"offset":line[clip..start].encode_utf16().count()}));
                if rows.len() >= 300 {
                    limited = true;
                    break 'files;
                }
            }
        }
        if rows.len() >= 300 {
            limited = true;
            break;
        }
    }
    if matches!(s.mode, Mode::File | Mode::Symbol) && !s.query.is_empty() {
        let q = s.query.to_lowercase();
        rows.sort_by_cached_key(|v| {
            let name = if matches!(s.mode, Mode::File) {
                v["path"]
                    .as_str()
                    .unwrap()
                    .rsplit('/')
                    .next()
                    .unwrap()
                    .to_lowercase()
            } else {
                let t = v["text"].as_str().unwrap();
                let start = v["offset"].as_u64().unwrap() as usize;
                let len = v["length"].as_u64().unwrap() as usize;
                String::from_utf16_lossy(
                    &t.encode_utf16().skip(start).take(len).collect::<Vec<_>>(),
                )
                .to_lowercase()
            };
            (
                name != q,
                !name.starts_with(&q),
                !name.contains(&q),
                name.len(),
            )
        });
    }
    Ok(json!({"rows":rows,"skipped":skipped,"limited":limited}))
}

#[derive(Deserialize)]
pub struct Edit {
    path: String,
    original: Option<String>,
    content: String,
    bom: bool,
}

fn save(root: &Path, edit: Edit) -> Result<()> {
    use tempfile::NamedTempFile;
    if edit.path.is_empty()
        || edit.content.contains('\0')
        || edit.content.len() + usize::from(edit.bom) * 3 > workspace::MAX
        || edit.content.split('\n').count() > 10000
    {
        return Err("只支持 768 KiB、10,000 行以内的 UTF-8 文本".into());
    }
    workspace::validate(&edit.path)?;
    let rel = Path::new(&edit.path);
    let folder = workspace::resolve(root, rel.parent().and_then(Path::to_str).unwrap_or(""))?;
    let target = folder.join(rel.file_name().ok_or("无效文件名")?);
    let mut tmp = NamedTempFile::new_in(&folder).map_err(err)?;
    if edit.bom {
        tmp.write_all(b"\xef\xbb\xbf").map_err(err)?;
    }
    tmp.write_all(edit.content.as_bytes()).map_err(err)?;
    tmp.as_file().sync_all().map_err(err)?;
    if let Some(old) = edit.original {
        let path = workspace::resolve(root, &edit.path)?;
        let meta = fs::metadata(&path).map_err(err)?;
        if !meta.is_file() || meta.permissions().readonly() {
            return Err("文件不可写".into());
        }
        let expected = if edit.bom {
            format!("\u{feff}{old}")
        } else {
            old
        };
        if meta.len() != expected.len() as u64
            || fs::read(&path).map_err(err)? != expected.as_bytes()
        {
            return Err("磁盘文件已变化，未覆盖。请保留草稿或重新读取。".into());
        }
        tmp.as_file()
            .set_permissions(meta.permissions())
            .map_err(err)?;
        tmp.persist(path).map_err(err)?;
    } else {
        tmp.persist_noclobber(target).map_err(|e| {
            if e.error.kind() == std::io::ErrorKind::AlreadyExists {
                "同名文件已存在".to_string()
            } else {
                err(e)
            }
        })?;
    }
    Ok(())
}
#[tauri::command]
pub async fn ide_save(state: State<'_, Store>, id: String, edit: Edit) -> Result<()> {
    let dir = project(&state, &id)?;
    tauri::async_runtime::spawn_blocking(move || save(Path::new(&dir), edit))
        .await
        .map_err(err)?
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn save_conflict_and_scoped_search() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let edit = |old: Option<&str>, path: &str| Edit {
            path: path.into(),
            original: old.map(str::to_owned),
            content: "fn hello() {}\r\n".into(),
            bom: true,
        };
        save(root, edit(None, "demo.rs")).unwrap();
        assert!(save(root, edit(None, "demo.rs")).is_err());
        assert!(save(root, edit(None, "../outside.rs")).is_err());
        assert!(save(root, edit(Some("stale"), "demo.rs")).is_err());
        save(root, edit(Some("fn hello() {}\r\n"), "demo.rs")).unwrap();
        assert_eq!(
            fs::read(root.join("demo.rs")).unwrap(),
            b"\xef\xbb\xbffn hello() {}\r\n"
        );
        fs::write(root.join(".gitignore"), "ignore.rs\n").unwrap();
        fs::write(root.join("ignore.rs"), "fn hello(){}").unwrap();
        let q = |mode| Search {
            mode,
            query: "hello".into(),
            case_sensitive: false,
            regex: false,
            file_filter: "".into(),
        };
        for mode in [Mode::Text, Mode::Symbol] {
            let result = search(root, q(mode), 0).unwrap();
            assert_eq!(result["rows"].as_array().unwrap().len(), 1);
            assert_eq!(result["rows"][0]["column"], 3);
        }
    }
}
