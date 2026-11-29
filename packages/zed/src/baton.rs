//! Pure helpers: finding the baton binary, building its arguments, reading its output.
//! Nothing here touches the Zed host, so it is all unit-tested on the host target.

use serde::Deserialize;

pub const INSTALL_URL: &str = "https://github.com/k6w/baton#install";

pub fn missing_binary_message() -> String {
    format!(
        "Baton CLI not found: `baton` is not on your PATH.\n\
         Install it ({INSTALL_URL}), then restart Zed — or point the extension at it:\n\
         - agent panel: \"context_servers\": {{ \"baton\": {{ \"settings\": {{ \"baton_path\": \"/path/to/baton\" }} }} }}\n\
         - slash commands: set BATON_PATH=/path/to/baton in your shell environment"
    )
}

/// The binary to run: an explicit path wins, then whatever `which` found.
pub fn resolve_binary(custom: Option<&str>, found: Option<String>) -> Result<String, String> {
    if let Some(p) = custom.map(str::trim).filter(|p| !p.is_empty()) {
        return Ok(p.to_string());
    }
    found.filter(|p| !p.trim().is_empty()).ok_or_else(missing_binary_message)
}

/// Extension settings, from `context_servers.baton.settings` in Zed's settings.json.
#[derive(Debug, Default, Deserialize, PartialEq, Eq)]
pub struct BatonSettings {
    /// Path to the baton binary (default: `baton` from PATH).
    pub baton_path: Option<String>,
    /// Project root for `baton mcp` (default: the directory Zed starts the server in).
    pub root: Option<String>,
}

impl BatonSettings {
    pub fn from_json(v: Option<&serde_json::Value>) -> Result<Self, String> {
        match v {
            None | Some(serde_json::Value::Null) => Ok(Self::default()),
            Some(v) => serde_json::from_value(v.clone()).map_err(|e| format!("invalid context_servers.baton.settings: {e}")),
        }
    }
}

fn root_args(root: Option<&str>) -> Vec<String> {
    match root.map(str::trim).filter(|r| !r.is_empty()) {
        Some(r) => vec!["--root".into(), r.into()],
        None => vec![],
    }
}

/// `baton mcp [--root <dir>]`
pub fn mcp_args(root: Option<&str>) -> Vec<String> {
    let mut a = vec!["mcp".to_string()];
    a.extend(root_args(root));
    a
}

/// `baton ps --root <dir> --json`
pub fn ps_args(root: &str) -> Vec<String> {
    let mut a = vec!["ps".to_string()];
    a.extend(root_args(Some(root)));
    a.push("--json".into());
    a
}

/// `baton run --root <dir> --detach -- <task>`: hands the task to the lead and returns at once.
/// `--` keeps a task that starts with `-` from being read as a flag.
pub fn task_args(root: &str, task: &str) -> Result<Vec<String>, String> {
    let task = task.trim();
    if task.is_empty() {
        return Err("usage: /baton-task <what the team should do>".into());
    }
    let mut a = vec!["run".to_string()];
    a.extend(root_args(Some(root)));
    a.push("--detach".into());
    a.push("--".into());
    a.push(task.into());
    Ok(a)
}

/// Slash-command arguments arrive split on whitespace; put the sentence back together.
pub fn join_args(args: &[String]) -> String {
    args.iter().map(|s| s.trim()).filter(|s| !s.is_empty()).collect::<Vec<_>>().join(" ")
}

#[derive(Debug, Deserialize, PartialEq, Eq)]
pub struct Agent {
    pub name: String,
    pub adapter: String,
    pub model: Option<String>,
    pub status: String,
    pub label: Option<String>,
    #[serde(default)]
    pub lead: bool,
}

#[derive(Debug, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Attention {
    pub kind: String,
    pub title: String,
    pub detail: Option<String>,
    pub request_id: Option<String>,
}

/// What `baton ps --json` prints.
#[derive(Debug, Deserialize, PartialEq, Eq)]
pub struct Ps {
    pub running: bool,
    pub root: Option<String>,
    pub project: Option<String>,
    pub autonomy: Option<String>,
    #[serde(default)]
    pub agents: Vec<Agent>,
    #[serde(default)]
    pub attention: Vec<Attention>,
}

/// Parse `baton ps --json`, tolerating noise before the JSON line (e.g. setup output).
pub fn parse_ps(stdout: &str) -> Result<Ps, String> {
    let line = stdout
        .lines()
        .rev()
        .map(str::trim)
        .find(|l| l.starts_with('{'))
        .ok_or_else(|| format!("unexpected output from `baton ps --json`: {}", first_line(stdout)))?;
    serde_json::from_str(line).map_err(|e| format!("could not read `baton ps --json` output ({e}) — is your baton up to date? (`baton update`)"))
}

fn first_line(s: &str) -> &str {
    let l = s.trim().lines().next().unwrap_or("");
    if l.is_empty() {
        "(nothing)"
    } else {
        l
    }
}

const NOT_RUNNING: &str = "Baton is not running in this project.\nStart it with `baton` in a terminal, or use /baton-task <task> to start a team.";

fn agent_line(a: &Agent) -> String {
    let mut s = format!("- **{}** ({}", a.name, a.adapter);
    if let Some(m) = a.model.as_deref().filter(|m| !m.is_empty()) {
        s.push('/');
        s.push_str(m);
    }
    s.push_str(") ");
    s.push_str(&a.status);
    if let Some(l) = a.label.as_deref().filter(|l| !l.is_empty() && *l != a.name) {
        s.push_str(" · ");
        s.push_str(l);
    }
    s
}

fn attention_line(a: &Attention) -> String {
    let mut s = format!("- [{}] {}", a.kind, a.title);
    if let Some(d) = a.detail.as_deref().filter(|d| !d.is_empty()) {
        s.push_str(" — ");
        s.push_str(d);
    }
    if let Some(id) = a.request_id.as_deref() {
        s.push_str(&format!(" (request_id: `{id}`)"));
    }
    s
}

pub fn format_status(ps: &Ps) -> String {
    if !ps.running {
        return NOT_RUNNING.into();
    }
    let mut out = vec![format!(
        "## Baton · {}{}",
        ps.project.as_deref().unwrap_or("project"),
        ps.autonomy.as_deref().map(|a| format!(" · autonomy {a}")).unwrap_or_default()
    )];
    let (lead, workers): (Vec<&Agent>, Vec<&Agent>) = ps.agents.iter().partition(|a| a.lead);
    if let Some(l) = lead.first() {
        out.push(format!("Lead: {} ({}) {}", l.name, l.adapter, l.status));
    }
    if workers.is_empty() {
        out.push("No workers running.".into());
    } else {
        out.push(String::new());
        out.push("Agents:".into());
        out.extend(workers.iter().map(|a| agent_line(a)));
    }
    if !ps.attention.is_empty() {
        out.push(String::new());
        out.push(format!("Needs attention ({}):", ps.attention.len()));
        out.extend(ps.attention.iter().map(attention_line));
    }
    out.join("\n")
}

pub fn format_inbox(ps: &Ps) -> String {
    if !ps.running {
        return NOT_RUNNING.into();
    }
    if ps.attention.is_empty() {
        return "## Baton inbox\nNothing needs a decision.".into();
    }
    let mut out = vec![format!("## Baton inbox ({})", ps.attention.len())];
    out.extend(ps.attention.iter().map(attention_line));
    out.push(String::new());
    out.push("Answer approvals in the Baton TUI, `baton web`, or with the Baton `answer` tool in the agent panel.".into());
    out.join("\n")
}

/// Remove ANSI escape sequences (CSI `ESC [ … letter` and OSC `ESC ] … BEL|ESC \`).
pub fn strip_ansi(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut it = s.chars().peekable();
    while let Some(c) = it.next() {
        if c != '\u{1b}' {
            out.push(c);
            continue;
        }
        match it.next() {
            Some('[') => {
                for c in it.by_ref() {
                    if ('@'..='~').contains(&c) {
                        break;
                    }
                }
            }
            Some(']') => {
                while let Some(c) = it.next() {
                    if c == '\u{7}' {
                        break;
                    }
                    if c == '\u{1b}' && it.peek() == Some(&'\\') {
                        it.next();
                        break;
                    }
                }
            }
            _ => {}
        }
    }
    out
}

/// A readable error for a failed baton run.
pub fn command_error(what: &str, status: Option<i32>, stdout: &str, stderr: &str) -> String {
    let err = strip_ansi(stderr);
    let out = strip_ansi(stdout);
    let msg = [err.trim(), out.trim()].into_iter().find(|s| !s.is_empty()).unwrap_or("no output");
    let tail: Vec<&str> = msg.lines().rev().take(12).collect::<Vec<_>>().into_iter().rev().collect();
    let code = status.map(|c| format!("exit code {c}")).unwrap_or_else(|| "killed".into());
    format!("`{what}` failed ({code}):\n{}", tail.join("\n"))
}

pub fn installation_instructions() -> String {
    format!(
        "Baton runs a team of coding agents (Claude Code, Codex, OpenCode, Gemini…) on this project, each in its own git worktree, \
         coordinated by a lead agent. This server exposes Baton's tools (run_task, status, wait, answer, diff, merge, …) to Zed's agent.\n\n\
         1. Install the Baton CLI: {INSTALL_URL}\n\
         2. Check it works: `baton doctor` in your project.\n\
         3. If `baton` is not on the PATH Zed sees, set `baton_path` below. Set `root` if Zed opens the project elsewhere than its root.\n"
    )
}

pub fn settings_schema() -> String {
    serde_json::json!({
        "type": "object",
        "properties": {
            "baton_path": { "type": "string", "description": "Path to the baton binary (default: `baton` on PATH)" },
            "root": { "type": "string", "description": "Project root for `baton mcp --root` (default: the project Zed opened)" }
        },
        "additionalProperties": false
    })
    .to_string()
}

pub fn default_settings() -> String {
    "{}".into()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resolve_prefers_custom_path() {
        assert_eq!(resolve_binary(Some(" /opt/baton "), Some("/usr/bin/baton".into())).unwrap(), "/opt/baton");
        assert_eq!(resolve_binary(Some(""), Some("/usr/bin/baton".into())).unwrap(), "/usr/bin/baton");
        assert_eq!(resolve_binary(None, Some("C:\\baton\\baton.exe".into())).unwrap(), "C:\\baton\\baton.exe");
    }

    #[test]
    fn resolve_missing_explains_install() {
        let e = resolve_binary(None, None).unwrap_err();
        assert!(e.contains("not on your PATH"));
        assert!(e.contains(INSTALL_URL));
        assert!(e.contains("baton_path"));
        assert!(resolve_binary(Some("  "), Some(" ".into())).is_err());
    }

    #[test]
    fn settings_parse() {
        assert_eq!(BatonSettings::from_json(None).unwrap(), BatonSettings::default());
        assert_eq!(BatonSettings::from_json(Some(&serde_json::Value::Null)).unwrap(), BatonSettings::default());
        let s = BatonSettings::from_json(Some(&serde_json::json!({ "baton_path": "/b", "root": "/p" }))).unwrap();
        assert_eq!(s.baton_path.as_deref(), Some("/b"));
        assert_eq!(s.root.as_deref(), Some("/p"));
        assert!(BatonSettings::from_json(Some(&serde_json::json!({ "baton_path": 3 }))).is_err());
    }

    #[test]
    fn builds_arguments() {
        assert_eq!(mcp_args(None), vec!["mcp"]);
        assert_eq!(mcp_args(Some(" ")), vec!["mcp"]);
        assert_eq!(mcp_args(Some("/p")), vec!["mcp", "--root", "/p"]);
        assert_eq!(ps_args("/p"), vec!["ps", "--root", "/p", "--json"]);
        assert_eq!(
            task_args("/p", " fix the tests ").unwrap(),
            vec!["run", "--root", "/p", "--detach", "--", "fix the tests"]
        );
        assert_eq!(task_args("/p", "--yolo").unwrap().last().unwrap(), "--yolo");
        assert!(task_args("/p", "   ").is_err());
    }

    #[test]
    fn joins_slash_args() {
        let a: Vec<String> = ["add", " tests", "", "for  auth"].iter().map(|s| s.to_string()).collect();
        assert_eq!(join_args(&a), "add tests for  auth");
        assert_eq!(join_args(&[]), "");
    }

    const SAMPLE: &str = r#"{"running":true,"root":"/p","pid":1,"project":"demo","autonomy":"normal","agents":[{"name":"orchestrator","adapter":"claude","model":null,"status":"ready","label":"orchestrator","lead":true},{"name":"codex-1","adapter":"codex","model":"gpt-5","status":"awaiting_approval","label":"verify fix","lead":false}],"attention":[{"kind":"approval","title":"codex-1: Ran git diff --stat","detail":null,"requestId":"perm_1"}]}"#;

    #[test]
    fn parses_ps_json() {
        let ps = parse_ps(&format!("setting up…\n{SAMPLE}\n")).unwrap();
        assert!(ps.running);
        assert_eq!(ps.agents.len(), 2);
        assert!(ps.agents[0].lead);
        assert_eq!(ps.attention[0].request_id.as_deref(), Some("perm_1"));
        let off = parse_ps(r#"{"running":false,"root":"/p"}"#).unwrap();
        assert!(!off.running && off.agents.is_empty());
        assert!(parse_ps("no daemon running").unwrap_err().contains("no daemon running"));
        assert!(parse_ps("{nope").unwrap_err().contains("baton update"));
    }

    #[test]
    fn formats_status_and_inbox() {
        let ps = parse_ps(SAMPLE).unwrap();
        let s = format_status(&ps);
        assert!(s.starts_with("## Baton · demo · autonomy normal"));
        assert!(s.contains("Lead: orchestrator (claude) ready"));
        assert!(s.contains("- **codex-1** (codex/gpt-5) awaiting_approval · verify fix"));
        assert!(s.contains("Needs attention (1):"));
        let i = format_inbox(&ps);
        assert!(i.contains("## Baton inbox (1)"));
        assert!(i.contains("- [approval] codex-1: Ran git diff --stat (request_id: `perm_1`)"));
        let off = parse_ps(r#"{"running":false}"#).unwrap();
        assert!(format_status(&off).contains("not running"));
        assert!(format_inbox(&off).contains("not running"));
        let quiet = parse_ps(r#"{"running":true,"project":"p","agents":[],"attention":[]}"#).unwrap();
        assert!(format_inbox(&quiet).contains("Nothing needs a decision"));
        assert!(format_status(&quiet).contains("No workers running"));
    }

    #[test]
    fn strips_ansi() {
        assert_eq!(strip_ansi("\u{1b}[1mbatond\u{1b}[0m pid \u{1b}[38;5;2m●\u{1b}[m"), "batond pid ●");
        assert_eq!(strip_ansi("a\u{1b}]8;;http://x\u{7}link\u{1b}]8;;\u{1b}\\b"), "alinkb");
        assert_eq!(strip_ansi("plain"), "plain");
    }

    #[test]
    fn command_errors_are_readable() {
        let e = command_error("baton ps", Some(1), "", "\u{1b}[31merror:\u{1b}[0m no daemon\n");
        assert_eq!(e, "`baton ps` failed (exit code 1):\nerror: no daemon");
        assert!(command_error("baton run", None, "out", "").contains("killed"));
        assert!(command_error("baton run", Some(2), "", "").ends_with("no output"));
    }

    #[test]
    fn config_json_is_valid() {
        let v: serde_json::Value = serde_json::from_str(&settings_schema()).unwrap();
        assert!(v["properties"]["baton_path"].is_object());
        let _: BatonSettings = serde_json::from_str(&default_settings()).unwrap();
        assert!(installation_instructions().contains(INSTALL_URL));
    }
}
