//! Read-only Git history plugin. Only typed requests, scoped file paths and validated revisions.
use crate::{
    Result, Store, err, project,
    workspace::{self, git, valid_revision, validate},
};
use serde::Deserialize;
use serde_json::{Value, json};
use std::path::Path;
use tauri::State;

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum Request {
    Refs,
    Log {
        scope: String,
        path: String,
        query: String,
        author: String,
        skip: u32,
        line: Option<u32>,
    },
    Blame {
        path: String,
        line: Option<u32>,
    },
    Detail {
        sha: String,
        parent: usize,
    },
    Patch {
        sha: String,
        parent: usize,
        path: String,
    },
}

#[tauri::command]
pub async fn git_history(state: State<'_, Store>, id: String, request: Request) -> Result<Value> {
    if !state.lock().map_err(err)?.settings.git_history {
        return Err("Git 历史插件已停用".into());
    }
    run(&project(&state, &id)?, request).await
}

async fn read(dir: &str, args: &[&str]) -> Result<String> {
    const LIMIT: usize = 8 * 1024 * 1024;
    let raw = git(dir, args, LIMIT).await?;
    if raw.len() > LIMIT {
        return Err("Git 返回的记录过大，请缩小查询范围".into());
    }
    Ok(String::from_utf8_lossy(&raw).into_owned())
}
fn revision(sha: &str) -> Result<()> {
    if !valid_revision(sha) {
        return Err("无效的提交 ID".into());
    }
    Ok(())
}

fn blame_rows(data: &str) -> Result<Value> {
    let mut commits = serde_json::Map::new();
    let mut lines = Vec::new();
    let mut sha = "";
    for line in data.lines() {
        if line.starts_with('\t') {
            if sha.is_empty() {
                return Err("无法解析 Git 行记录".into());
            }
            lines.push(sha);
            sha = "";
        } else if sha.is_empty() {
            sha = line.split_whitespace().next().unwrap_or_default();
            revision(sha)?;
            commits.entry(sha).or_insert(json!({}));
        } else if let Some((key, val)) = line.split_once(' ') {
            match key {
                "author" | "summary" => commits[sha][key] = json!(val),
                "author-time" => commits[sha]["time"] = json!(val.parse::<i64>().unwrap_or(0)),
                _ => {}
            }
        }
    }
    Ok(json!({"lines":lines,"commits":commits}))
}

// Convert a working-tree line to its HEAD line, accounting for both staged
// and unstaged edits. Git log -L only accepts committed line numbers.
fn head_line(patch: &str, line: u32) -> Result<u32> {
    fn span(raw: &str) -> Option<(u32, u32)> {
        let mut parts = raw.get(1..)?.split(',');
        Some((
            parts.next()?.parse().ok()?,
            parts.next().unwrap_or("1").parse().ok()?,
        ))
    }
    let mut offset = 0i64;
    for header in patch.lines().filter(|s| s.starts_with("@@ ")) {
        let mut fields = header.split_whitespace().skip(1);
        let Some(((_, old), (start, new))) = fields
            .next()
            .and_then(span)
            .zip(fields.next().and_then(span))
        else {
            return Err("无法定位行号".into());
        };
        if line < start || (new == 0 && line == start) {
            break;
        }
        if line < start.saturating_add(new) {
            return Err("该行有未提交的修改，请查看文件历史或工作区差异".into());
        }
        offset += i64::from(old) - i64::from(new);
    }
    u32::try_from(i64::from(line) + offset).map_err(err)
}
async fn run(dir: &str, request: Request) -> Result<Value> {
    match request {
        Request::Refs => {
            let raw = read(
                dir,
                &[
                    "for-each-ref",
                    "--sort=refname",
                    "--format=%(refname)%00%(HEAD)%00%(objectname)",
                    "refs/heads",
                    "refs/remotes",
                    "refs/tags",
                ],
            )
            .await?;
            let refs: Vec<_> = raw
                .lines()
                .filter_map(|l| {
                    let mut fields = l.split('\0');
                    let name = fields.next()?;
                    let current = fields.next()? == "*";
                    let sha = fields.next()?;
                    Some(json!({"name":name,"current":current,"sha":sha}))
                })
                .collect();
            Ok(json!(refs))
        }
        Request::Log {
            scope,
            path,
            query,
            author,
            skip,
            line,
        } => {
            validate(&path)?;
            if query.len() > 512 || author.len() > 512 {
                return Err("搜索文本过长".into());
            }
            let offset = format!("--skip={skip}");
            let grep = format!("--grep={query}");
            let by = format!("--author={author}");
            let mut args = vec![
                "log",
                "--topo-order",
                "--parents",
                "--no-show-signature",
                "--no-color",
                "--decorate=short",
                "--max-count=101",
                &offset,
                "-z",
                "--format=%H%x00%P%x00%an%x00%at%x00%D%x00%s",
                "--fixed-strings",
                "-i",
            ];
            if !query.is_empty() {
                args.push(&grep)
            }
            if !author.is_empty() {
                args.push(&by)
            }
            let range;
            if let Some(n) = line {
                if !(1..=10000).contains(&n) || path.is_empty() {
                    return Err("无效的行号".into());
                }
                let patch = read(
                    dir,
                    &[
                        "diff",
                        "--no-ext-diff",
                        "--no-textconv",
                        "--no-color",
                        "--no-renames",
                        "--unified=0",
                        "HEAD",
                        "--",
                        &path,
                    ],
                )
                .await?;
                let n = head_line(&patch, n)?;
                range = format!("-L{n},{n}:{path}");
                args.extend(["--no-patch", &range, "HEAD"]);
            } else {
                if !path.is_empty() {
                    args.push("--follow")
                }
                if scope.is_empty() {
                    args.push("--all")
                } else if scope == "HEAD"
                    || valid_revision(&scope)
                    || ["refs/heads/", "refs/remotes/", "refs/tags/"]
                        .iter()
                        .any(|p| scope.starts_with(p))
                        && !scope.contains([':', '^', '~', ' ', '*', '?', '[', '\\'])
                        && !scope.contains("..")
                        && !scope.contains("@{")
                {
                    args.push(&scope)
                } else {
                    return Err("无效的分支".into());
                }
                args.push("--");
                if !path.is_empty() {
                    args.push(&path)
                } else if !read(dir, &["rev-parse", "--show-prefix"])
                    .await?
                    .trim()
                    .is_empty()
                {
                    args.push(".")
                }
            }
            let raw = read(dir, &args).await?;
            let fields: Vec<_> = raw.split_terminator('\0').collect();
            let mut rows = Vec::new();
            for row in fields.chunks_exact(6) {
                revision(row[0])?;
                rows.push(json!({"sha":row[0],"parents":row[1].split_whitespace().collect::<Vec<_>>(),"author":row[2],"time":row[3].parse::<i64>().unwrap_or(0),"refs":row[4],"subject":row[5]}));
            }
            let more = rows.len() > 100;
            rows.truncate(100);
            Ok(json!({"rows":rows,"more":more}))
        }
        Request::Blame { path, line } => {
            validate(&path)?;
            if !workspace::resolve(Path::new(dir), &path)?.is_file() {
                return Err("请选择普通文件".into());
            }
            let range = match line {
                None => "1,10000".to_owned(),
                Some(n @ 1..=10000) => format!("{n},{n}"),
                _ => return Err("无效的行号".into()),
            };
            let raw = read(
                dir,
                &[
                    "blame",
                    "--porcelain",
                    "--no-textconv",
                    "-L",
                    &range,
                    "--",
                    &path,
                ],
            )
            .await
            .map_err(|e| {
                if e.contains("no such path")
                    || e.contains("no such ref")
                    || e.contains("no such commit")
                    || e.contains("bad revision")
                {
                    "此文件还没有可追溯的提交".to_owned()
                } else {
                    e
                }
            })?;
            blame_rows(&raw)
        }
        Request::Detail { sha, parent } => {
            revision(&sha)?;
            let raw = read(
                dir,
                &[
                    "show",
                    "-s",
                    "--no-show-signature",
                    "--no-color",
                    "--format=%P%x00%an%x00%ae%x00%at%x00%B",
                    &sha,
                    "--",
                ],
            )
            .await?;
            let fields: Vec<_> = raw.splitn(5, '\0').collect();
            if fields.len() != 5 {
                return Err("无法读取提交".into());
            }
            let parents: Vec<_> = fields[0].split_whitespace().collect();
            let mut args = vec![
                "diff-tree",
                "--root",
                "-r",
                "--no-commit-id",
                "--no-renames",
                "--no-ext-diff",
                "--no-textconv",
                "--name-status",
                "--relative",
                "-z",
            ];
            if let Some(base) = parents.get(parent) {
                revision(base)?;
                args.push(*base)
            } else if parent != 0 {
                return Err("父提交不存在".into());
            }
            args.extend([&sha, "--", "."]);
            let data = read(dir, &args).await?;
            let names: Vec<_> = data.split_terminator('\0').collect();
            let files: Vec<_> = names
                .chunks_exact(2)
                .filter(|pair| validate(pair[1]).is_ok())
                .map(|pair| json!({"code":pair[0],"path":pair[1]}))
                .collect();
            Ok(
                json!({"sha":sha,"parents":parents,"author":fields[1],"email":fields[2],"time":fields[3].parse::<i64>().unwrap_or(0),"message":fields[4].trim_end(),"files":files}),
            )
        }
        Request::Patch { sha, parent, path } => {
            revision(&sha)?;
            validate(&path)?;
            if path.is_empty() {
                return Err("请选择要对比的文件".into());
            }
            let mut args = vec![
                "diff-tree",
                "--root",
                "-r",
                "--no-commit-id",
                "--no-renames",
                "--no-ext-diff",
                "--no-textconv",
                "--relative",
                "--no-color",
                "-p",
                "--unified=10000",
            ];
            let base = format!("{sha}^{}", parent.saturating_add(1));
            // A root commit has no parent. For a merge, compare with the chosen parent.
            if parent > 0
                || !read(
                    dir,
                    &[
                        "show",
                        "--no-show-signature",
                        "-s",
                        "--format=%P",
                        &sha,
                        "--",
                    ],
                )
                .await?
                .trim()
                .is_empty()
            {
                args.push(&base)
            }
            args.extend([&sha, "--", &path]);
            workspace::single_patch(dir, args).await
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn map_line_across_worktree_edits() {
        let patch = "@@ -1,0 +2,3 @@\n@@ -4,2 +6,0 @@\n@@ -9 +10 @@";
        assert_eq!(head_line(patch, 1).unwrap(), 1);
        assert!(head_line(patch, 4).is_err());
        assert_eq!(head_line(patch, 6).unwrap(), 3);
        assert_eq!(head_line(patch, 7).unwrap(), 6);
        assert!(head_line(patch, 10).is_err());
    }
    #[test]
    fn groups_blame_without_interpreting_source_as_metadata() {
        let sha = "a".repeat(40);
        let raw = format!(
            "{sha} 3 1 2\nauthor 张三\nauthor-time 77\nsummary 添加界面\nfilename t\n\tauthor Other\n{sha} 4 2\n\tcode\n"
        );
        let parsed = blame_rows(&raw).unwrap();
        assert_eq!(parsed["lines"].as_array().unwrap().len(), 2);
        assert_eq!(parsed["commits"][&sha]["author"], "张三");
        assert_eq!(parsed["commits"][&sha]["time"], 77);
        assert!(revision("HEAD~1").is_err());
    }
}
