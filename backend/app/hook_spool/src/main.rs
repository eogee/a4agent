//! a4agent 文件事件发射器（被宿主 hook 调用）。
//!
//! 输入：stdin 的 hook JSON（Claude/Qoder/WorkBuddy/ZCode/Codex 形态）。
//! 输出：向 spool 目录追加一行任务文件事件；除此之外零输出、零副作用。
//!
//! 纪律：
//! - 无 `A4AGENT_TASK_ID` → 立即退出 0（交互会话零感知）；
//! - 只保留路径元数据，Write 的 content / apply_patch 正文一律丢弃；
//! - 任何异常退出 0，绝不卡宿主。

use serde_json::Value;
use std::env;
use std::fs::{create_dir_all, OpenOptions};
use std::io::{Read, Write};
use std::time::{SystemTime, UNIX_EPOCH};

fn main() {
    let _ = run();
}

fn run() -> Option<()> {
    let mut raw = String::new();
    std::io::stdin().read_to_string(&mut raw).ok()?;

    let task_id = env::var("A4AGENT_TASK_ID").ok()?;
    let task_id = task_id.trim().to_string();
    if task_id.is_empty() || !task_id.chars().all(|c| c.is_ascii_digit()) {
        return None;
    }

    let payload: Value = serde_json::from_str(&raw).ok()?;
    let agent = env::args().nth(1).unwrap_or_default();
    let record = build_record(&task_id, &payload, &agent)?;

    let spool_dir = env::var("A4AGENT_HOOK_SPOOL")
        .ok()
        .filter(|s| !s.trim().is_empty())
        .or_else(default_spool_dir)?;
    create_dir_all(&spool_dir).ok()?;
    let path = std::path::Path::new(&spool_dir).join(format!("{task_id}.jsonl"));

    let line = serde_json::to_string(&record).ok()?;
    let mut file = OpenOptions::new().create(true).append(true).open(path).ok()?;
    file.write_all(line.as_bytes()).ok()?;
    file.write_all(b"\n").ok()?;
    Some(())
}

fn default_spool_dir() -> Option<String> {
    let appdata = env::var("APPDATA").ok()?;
    Some(format!("{appdata}\\a4agent\\hooks_spool"))
}

fn build_record(task_id: &str, payload: &Value, agent: &str) -> Option<Value> {
    let event = payload.get("hook_event_name")?.as_str().unwrap_or("");
    if event != "PostToolUse" {
        return None;
    }
    let tool = payload
        .get("tool_name")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let input = payload.get("tool_input").cloned().unwrap_or(Value::Null);

    let mut paths = extract_paths(&input);
    if paths.is_empty() {
        paths = extract_patch_paths(&input);
    }
    paths.sort();
    paths.dedup();
    if paths.is_empty() {
        return None;
    }

    let ts = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);

    Some(serde_json::json!({
        "task_id": task_id,
        "session_id": payload.get("session_id").and_then(|v| v.as_str()).unwrap_or(""),
        "agent": agent,
        "tool": tool,
        "paths": paths,
        "cwd": payload.get("cwd").and_then(|v| v.as_str()).unwrap_or(""),
        "ts": ts,
    }))
}

fn extract_paths(input: &Value) -> Vec<String> {
    let mut out = Vec::new();
    let obj = match input.as_object() {
        Some(o) => o,
        None => return out,
    };
    for key in ["file_path", "notebook_path", "path"] {
        if let Some(v) = obj.get(key).and_then(|v| v.as_str()) {
            if !v.trim().is_empty() {
                out.push(v.trim().to_string());
            }
        }
    }
    if let Some(arr) = obj.get("file_paths").and_then(|v| v.as_array()) {
        for v in arr {
            if let Some(s) = v.as_str() {
                if !s.trim().is_empty() {
                    out.push(s.trim().to_string());
                }
            }
        }
    }
    out
}

/// Codex/apply_patch 形态：从补丁正文的 `*** Add File:` / `*** Update File:` /
/// `+++ b/` 行提取路径；正文其余内容立即丢弃。
fn extract_patch_paths(input: &Value) -> Vec<String> {
    let mut out = Vec::new();
    let text = match input.as_str() {
        Some(s) => s.to_string(),
        None => match input.as_object() {
            Some(o) => o
                .values()
                .filter_map(|v| v.as_str())
                .filter(|s| s.contains("*** ") || s.contains("+++ b/"))
                .collect::<Vec<_>>()
                .join("\n"),
            None => return out,
        },
    };
    for line in text.lines() {
        let line = line.trim();
        for prefix in ["*** Add File:", "*** Update File:", "*** Move to:"] {
            if let Some(rest) = line.strip_prefix(prefix) {
                let p = rest.trim();
                if !p.is_empty() {
                    out.push(p.to_string());
                }
            }
        }
        if let Some(rest) = line.strip_prefix("+++ b/") {
            let p = rest.trim();
            if !p.is_empty() && p != "/dev/null" {
                out.push(p.to_string());
            }
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ignores_non_posttooluse() {
        let payload: Value = serde_json::from_str(r#"{"hook_event_name":"Stop"}"#).unwrap();
        assert!(build_record("7", &payload, "claude").is_none());
    }

    #[test]
    fn extracts_file_path_and_notebook_path() {
        let payload: Value = serde_json::from_str(
            r#"{"hook_event_name":"PostToolUse","session_id":"s1","cwd":"C:\\w",
                "tool_name":"Write","tool_input":{"file_path":"C:\\w\\a.txt","content":"SECRET"}}"#,
        )
        .unwrap();
        let rec = build_record("7", &payload, "claude").unwrap();
        assert_eq!(rec["paths"][0], "C:\\w\\a.txt");
        let dumped = serde_json::to_string(&rec).unwrap();
        assert!(!dumped.contains("SECRET"), "content must never be spooled");
    }

    #[test]
    fn extracts_notebook_path() {
        let payload: Value = serde_json::from_str(
            r#"{"hook_event_name":"PostToolUse","tool_name":"NotebookEdit",
                "tool_input":{"notebook_path":"C:\\w\\n.ipynb"}}"#,
        )
        .unwrap();
        let rec = build_record("7", &payload, "claude").unwrap();
        assert_eq!(rec["paths"][0], "C:\\w\\n.ipynb");
    }

    #[test]
    fn extracts_patch_paths_and_drops_body() {
        let patch = "*** Add File: src/a.rs\n+fn main(){}\n*** Update File: src/b.rs\n*** Move to: src/c.rs\n";
        let payload: Value = serde_json::from_str(&format!(
            r#"{{"hook_event_name":"PostToolUse","tool_name":"apply_patch","tool_input":{{"patch":"{}"}}}}"#,
            patch.replace('\n', "\\n")
        ))
        .unwrap();
        let rec = build_record("7", &payload, "codex").unwrap();
        let paths = rec["paths"].as_array().unwrap();
        assert!(paths.iter().any(|p| p == "src/a.rs"));
        assert!(paths.iter().any(|p| p == "src/b.rs"));
        assert!(paths.iter().any(|p| p == "src/c.rs"));
        assert!(!serde_json::to_string(&rec).unwrap().contains("fn main"));
    }

    #[test]
    fn no_paths_means_no_record() {
        let payload: Value =
            serde_json::from_str(r#"{"hook_event_name":"PostToolUse","tool_name":"Bash","tool_input":{"command":"ls"}}"#)
                .unwrap();
        assert!(build_record("7", &payload, "claude").is_none());
    }
}
