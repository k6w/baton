# Baton as an ACP agent (`baton acp`)

`baton acp` speaks the [Agent Client Protocol](https://agentclientprotocol.com) on stdio (newline-delimited
JSON-RPC, protocol version 1). Any ACP editor, such as Zed, can add Baton as an agent and drive the whole team
from its agent panel. Your prompt goes to the lead. The lead plans, starts workers and merges their work. You see
all of it in the editor's thread.

## Zed

Add Baton to `settings.json`:

```json
{
  "agent_servers": {
    "Baton": {
      "type": "custom",
      "command": "baton",
      "args": ["acp"],
      "env": {}
    }
  }
}
```

Then pick **Baton** when you start a new thread in the agent panel. Zed starts `baton acp` in the project folder. To
point it somewhere else, add `"--root", "/path/to/project"` to `args`. If something goes wrong, run
`dev: open acp logs` from the command palette to see the traffic.

The first time Baton opens a git repository that has no `.baton/` folder, it sets Baton up there, as `baton init
--yes` would. A folder that is not a git repository is refused unless you add `--init` to `args`.

## What maps to what

| ACP | Baton |
| --- | --- |
| `initialize` | No authentication. Starts opening the project's daemon (`--root`, or the folder it runs in). |
| `session/new` | The project's current run. The session id is the run id. A second thread in the same project starts a fresh conversation, like `/new`. |
| `session/load` | The current run, with the conversation with the lead replayed. A past run is brought back as itself (same id, same conversation). |
| `session/prompt` | Input to the lead (`/commands` work too). The turn ends when the whole team has been idle for a moment. |
| `session/update` | The lead's messages and thoughts as chunks. Every agent's tool calls with their status (a worker's are prefixed with its name). Workers' replies as thoughts. The task plan, or the lead's todo list, as the plan. |
| `session/request_permission` | Approvals the policy left to a person, the lead's proposed plan, and agents' multiple-choice questions. |
| `session/cancel` | Interrupts every agent that is working. The prompt ends with `cancelled`. |

stdout carries only the protocol. Logs go to stderr.

## Stopping

Closing Baton stops everything. When the editor closes the connection (stdin ends):

- **The daemon was started by `baton acp`:** the daemon and every agent are stopped. If `baton acp` itself is
  killed, the daemon stops on its own a few seconds later.
- **The daemon was already running (your TUI):** only the work started by this session's prompts is interrupted.
  The daemon keeps running for the TUI.

## Not supported (yet)

- Audio in prompts. Images in a prompt are passed on as image attachments (the lead, and any agent that takes images,
  gets the picture; others get the saved file's path). Embedded files and file links are passed to the lead as text and `@path`.
- MCP servers sent with `session/new`: agents use the project's own MCP configuration.
- Editor-side file system and terminals: Baton's agents work in their own worktrees and run their own commands.
  Command output reaches the editor as text.
