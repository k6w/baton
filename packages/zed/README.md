# Baton for Zed

Run a Baton team of coding agents from [Zed](https://zed.dev).

- **Context server `baton`**: Zed's agent panel gets Baton's tools (`run_task`, `status`, `wait`, `message`, `answer`, `diff`, `merge`, `set_autonomy`, `interrupt`). The agent can hand work to the Baton lead, follow it and land the changes. Under the hood this is `baton mcp`.
- **Slash commands** for the assistant's text threads:
  - `/baton-status`: the lead, every agent and what it's doing, and what needs a decision
  - `/baton-inbox`: pending approvals, questions and proposed plans (with their `request_id`)
  - `/baton-task <task>`: hands a task to the lead and returns right away (`baton run --detach`)

## Requirements

- The Baton CLI on your `PATH` (`baton --version`). Install it: see [Install](https://github.com/k6w/baton#install).
- The slash commands need Baton with `baton ps --json` and `baton run --detach`.
- Rust through [rustup](https://rustup.rs) with the `wasm32-wasip2` target, because Zed builds dev extensions from source:

  ```sh
  rustup target add wasm32-wasip2
  ```

## Install (dev extension)

1. In Zed, open the command palette and run `zed: install dev extension`. You can also click **Install Dev Extension** on the Extensions page.
2. Pick this folder (`packages/zed`). Zed builds the extension and loads it.
3. Open your project. Then enable the `baton` server under Agent Panel → Settings → Context Servers (MCP).

Zed has no command-line flag for installing a dev extension, so you have to install it from inside Zed.

## Settings

The context server reads its settings from Zed's `settings.json`. Both settings are optional:

```json
{
  "context_servers": {
    "baton": {
      "settings": {
        "baton_path": "/path/to/baton",
        "root": "/path/to/project"
      }
    }
  }
}
```

- `baton_path`: the Baton binary to run. Without it, the extension uses a `baton` it already found on a worktree's PATH (through a slash command), or else plain `baton` resolved through Zed's PATH.
- `root`: the project root, passed as `baton mcp --root`. Without it, Baton starts in the directory Zed launches the server in.

A full `"command": { "path": …, "arguments": […], "env": {…} }` entry overrides everything else.

The slash commands use `worktree.which("baton")`. To use a different binary, set `BATON_PATH` in your shell environment. If no binary is found, the command fails and the error links to the install instructions.

## Develop

```sh
cd packages/zed
cargo test                                         # pure helpers: argument building, output parsing
cargo build --release --target wasm32-wasip2       # what Zed builds
```

On Windows without the Visual Studio Build Tools, use the self-contained GNU toolchain:

```sh
rustup toolchain install stable-x86_64-pc-windows-gnu --target wasm32-wasip2
cargo +stable-x86_64-pc-windows-gnu test
```

This crate stands alone. It isn't part of the Bun workspace or the TypeScript build.

## Notes

- Zed's extension API doesn't give a context server access to a worktree. So the context server can't call `which`, and the binary is resolved as described under Settings.
- Zed's extension process API has no working directory, so the slash commands pass `--root <worktree>` to every `baton` call.
- Zed's extension manifest has no field for an extension icon, so this extension doesn't ship one.

## License

MIT
