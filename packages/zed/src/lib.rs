//! Baton for Zed.
//!
//! - Context server `baton`: runs `baton mcp` so Zed's agent panel can drive a Baton team.
//! - Slash commands `/baton-status`, `/baton-inbox`, `/baton-task <task>` for the assistant.

pub mod baton;

use std::sync::Mutex;

use zed_extension_api::{
    self as zed, settings::ContextServerSettings, Command, ContextServerConfiguration, ContextServerId, Project, SlashCommand, SlashCommandOutput,
    SlashCommandOutputSection, Worktree,
};

use crate::baton::BatonSettings;

struct BatonExtension {
    /// The last baton found through a worktree's PATH (slash commands see worktrees; context servers don't).
    found: Mutex<Option<String>>,
}

impl BatonExtension {
    fn worktree_binary(&self, worktree: &Worktree) -> Result<String, String> {
        let env_path = worktree.shell_env().into_iter().find(|(k, _)| k == "BATON_PATH").map(|(_, v)| v);
        let bin = baton::resolve_binary(env_path.as_deref(), worktree.which("baton"))?;
        if let Ok(mut f) = self.found.lock() {
            *f = Some(bin.clone());
        }
        Ok(bin)
    }

    fn run_baton(&self, worktree: &Worktree, args: Vec<String>) -> Result<String, String> {
        let bin = self.worktree_binary(worktree)?;
        let what = format!("baton {}", args.first().map(String::as_str).unwrap_or(""));
        let out = zed::process::Command::new(&bin)
            .args(args)
            .envs(worktree.shell_env())
            .output()
            .map_err(|e| format!("could not start {bin}: {e}\n\n{}", baton::missing_binary_message()))?;
        let stdout = String::from_utf8_lossy(&out.stdout).into_owned();
        let stderr = String::from_utf8_lossy(&out.stderr).into_owned();
        if out.status != Some(0) {
            return Err(baton::command_error(&what, out.status, &stdout, &stderr));
        }
        Ok(stdout)
    }
}

fn output(text: String, label: &str) -> SlashCommandOutput {
    SlashCommandOutput {
        sections: vec![SlashCommandOutputSection {
            range: (0..text.len()).into(),
            label: label.into(),
        }],
        text,
    }
}

impl zed::Extension for BatonExtension {
    fn new() -> Self {
        Self { found: Mutex::new(None) }
    }

    fn context_server_command(&mut self, id: &ContextServerId, project: &Project) -> zed::Result<Command> {
        let cs = ContextServerSettings::for_project(id.as_ref(), project).unwrap_or_default();
        let settings = BatonSettings::from_json(cs.settings.as_ref())?;
        let (path, arguments, env) = match cs.command {
            Some(c) => (c.path, c.arguments, c.env),
            None => (None, None, None),
        };
        // an explicit path wins, then a baton seen on a worktree's PATH, then plain `baton` (resolved by Zed's PATH)
        let found = self.found.lock().ok().and_then(|f| f.clone()).or_else(|| Some("baton".into()));
        let command = baton::resolve_binary(path.as_deref().or(settings.baton_path.as_deref()), found)?;
        Ok(Command {
            command,
            args: arguments.unwrap_or_else(|| baton::mcp_args(settings.root.as_deref())),
            env: env.map(|e| e.into_iter().collect()).unwrap_or_default(),
        })
    }

    fn context_server_configuration(&mut self, _id: &ContextServerId, _project: &Project) -> zed::Result<Option<ContextServerConfiguration>> {
        Ok(Some(ContextServerConfiguration {
            installation_instructions: baton::installation_instructions(),
            settings_schema: baton::settings_schema(),
            default_settings: baton::default_settings(),
        }))
    }

    fn run_slash_command(&self, command: SlashCommand, args: Vec<String>, worktree: Option<&Worktree>) -> Result<SlashCommandOutput, String> {
        let worktree = worktree.ok_or("open a project folder first: Baton works on the project's git repository")?;
        let root = worktree.root_path();
        match command.name.as_str() {
            "baton-status" => {
                let ps = baton::parse_ps(&self.run_baton(worktree, baton::ps_args(&root))?)?;
                Ok(output(baton::format_status(&ps), "Baton status"))
            }
            "baton-inbox" => {
                let ps = baton::parse_ps(&self.run_baton(worktree, baton::ps_args(&root))?)?;
                Ok(output(baton::format_inbox(&ps), "Baton inbox"))
            }
            "baton-task" => {
                let task = baton::join_args(&args);
                self.run_baton(worktree, baton::task_args(&root, &task)?)?;
                Ok(output(
                    format!("Sent to the Baton lead: {task}\nFollow it with /baton-status, or run `baton` in a terminal."),
                    "Baton task",
                ))
            }
            other => Err(format!("unknown slash command: {other}")),
        }
    }
}

zed::register_extension!(BatonExtension);
