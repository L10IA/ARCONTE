# ARCONTE MCP Bridges

[Leer en español](README.md)

Three local MCP servers connect Antigravity Desktop with Codex and Claude Code through their official CLIs. A fourth server, `workers-local`, connects agents with API workers that the user configures. They use standard input and output and Node.js's built-in modules. Install Node.js 24.14 or later and clone the repository, or extract the full distribution ZIP. Delegation also requires the destination CLI to be installed and signed in. If the usual command is a link or a batch file, you can point to the real, trusted executable with `CODEX_BIN`, `CLAUDE_BIN` or `AGY_BIN`.

| Server | Usual client | Destination |
| --- | --- | --- |
| `codex-local` | Antigravity | Codex CLI |
| `claude-code-local` | Antigravity | Claude Code CLI |
| `antigravity-local` | Claude Code or Codex | Antigravity CLI and optional mailbox |
| `workers-local` | Antigravity, Claude Code or Codex | OpenAI-compatible API configured by the user |

Replace `<BRIDGES>` with the folder that contains the bridge's `.mjs` modules (in an installed copy of ARCONTE Desktop, it's `<ARCONTE_FOLDER>\resources\mcp-bridges\src`; in the source repository, it's `app-v8\packages\mcp-bridges\src`) and `<PROJECT>` with an existing, absolute local folder you want to share. The JSON examples work for clients configured with `mcpServers`, such as Antigravity. Each example is a complete, standalone configuration. If the client already has servers, add only the entries you need.

## Language

The bridges included with the installer respond in English or Spanish. They follow the `ARCONTE_LANGUAGE` environment variable (`en` or `es`) or, if it isn't set, the Windows region format. To choose one, add the variable to the server's entry, for example `"env": { "ARCONTE_LANGUAGE": "en" }`. The bridges in the source repository respond in Spanish. The mailbox's field names and message types (`de`, `para`, `asunto`, `encargo`, `acuse`…) are a shared format and stay the same in both languages.

## 1. Check the connection

**Lets you check the local connection.** This configuration only offers `bridge_ping`. Call that tool with `{}`. It returns `ARCONTE_OK` without opening a CLI, reading the project or checking an account.

```json
{
  "mcpServers": {
    "claude-code-local": { "command": "node", "args": ["<BRIDGES>/claude-code-mcp-server.mjs"] }
  }
}
```

To register the Antigravity server in the other two clients, run the following commands.

```powershell
codex mcp add antigravity-local -- node "<BRIDGES>/antigravity-mcp-server.mjs"
claude mcp add -s user antigravity-local -- node "<BRIDGES>/antigravity-mcp-server.mjs"
```

## 2. Delegate in a project with read-only access

**Lets you query and review a project.** This is the recommended configuration for getting started with delegation. The root is fixed at startup, and `read-only` is the default maximum. A call can omit `cwd` or select a real subfolder of that root. The bridge rejects other folders and write requests before starting a CLI.

```json
{
  "mcpServers": {
    "codex-local": { "command": "node", "args": ["<BRIDGES>/codex-mcp-server.mjs", "--allow-project-data", "--project-root", "<PROJECT>", "--access", "read-only"] },
    "claude-code-local": { "command": "node", "args": ["<BRIDGES>/claude-code-mcp-server.mjs", "--allow-project-data", "--project-root", "<PROJECT>", "--access", "read-only"] }
  }
}
```

For example, call `codex_ask` with `{"prompt":"Summarize the files in this sample project."}`. Codex and Claude support reviews. Antigravity uses `antigravity_ask` in `plan` mode. Each provider keeps its own authentication and its own file access limits.

## 3. Enable writing and coordination

**Lets you request edits, send messages and archive deliveries under the chosen identity.** The instance keeps using the default query mode until a call explicitly requests an edit. The `--mailbox-as` value identifies the sending client. In this example, the client is Codex.

```json
{
  "mcpServers": {
    "antigravity-local": { "command": "node", "args": ["<BRIDGES>/antigravity-mcp-server.mjs", "--allow-project-data", "--project-root", "<PROJECT>", "--access", "read-write", "--mailbox-as", "codex"] }
  }
}
```

Codex and Claude Code accept the same startup arguments after the server file. To give Claude Code its own inbox, use `--mailbox-as claude-code` in its entry. OpenCode uses `--mailbox-as opencode`, and its inbox is `para-opencode`. In `codex-local` and `claude-code-local`, the write option is `--access read-write`; the mailbox identity is only available in `antigravity-local`.

| Operation | Requirement |
| --- | --- |
| Query, review, list or resume the project's sessions | Delegation and an authorized root. The sessions must have been recorded by this bridge and provider for that root. |
| Request write access to the project | `--access read-write` and the call's option: `workspace-write` in Codex, `edit` in Claude or `accept-edits` in Antigravity. |
| Check your own inbox and archive | A local identity: `antigravity`, `claude-code`, `codex` or `opencode`. |
| Send to another agent or archive one of your own deliveries | A local identity and `--access read-write`. The optional `de` argument must match the configured identity. |

### Call Codex or Claude from the command line (`mcp-call-cli`)

`mcp-call-cli.mjs` starts one of the two bridges for a single call and applies the same rules:

```
node "<BRIDGES>/mcp-call-cli.mjs" <codex|claude> <tool> [JSON arguments, file or -] --project-root "<WORKTREE>" [--access read-write] [--auto-reset|--no-auto-reset] [--auto-reset-used-percent <1..99>]
```

- `--project-root` is required and must be the root of a worktree, that is, the folder that contains `.git`. The folder that groups several worktrees is rejected. You can also set it with the `ARCONTE_MCP_PROJECT_ROOT` variable.
- Access is read-only. Write access is requested with `--access read-write` on each call; no environment variable grants it.
- Automatic Codex quota reset is **off by default** (`enabled: false`, threshold `99`% used = `1`% left). The user can turn it on and adjust the usage percentage in Settings in ARCONTE Desktop (`preferences/user-preferences-v1.json`), or override it for a single call with `--auto-reset` / `--no-auto-reset` and `--auto-reset-used-percent <1..99>` (or `ARCONTE_AUTO_QUOTA_RESET` / `ARCONTE_AUTO_QUOTA_RESET_USED_PERCENT`).
- `serviceTier` and `multiAgent` are only sent to Codex if the call's arguments include them.
- The Codex executable comes from `CODEX_BIN` or from the installation declared in the user's configuration. You can change the log folder with `ARCONTE_DIAGNOSTICS_DIR`.

## 4. API workers (`workers-local`)

**Lets you delegate narrowly scoped tasks to a model through an API, using the user's own key.** The server works with any OpenAI-compatible API: `POST <base>/chat/completions` and `GET <base>/models`. It offers `worker_status`, `worker_models`, `worker_ask` and `worker_batch`. Without startup options, it only offers `bridge_ping`, like the others. It isn't included in the installer yet. To use it, point `<BRIDGES>` to `app-v8\packages\mcp-bridges\src` in the repository.

**ARCONTE doesn't include keys, URLs or models.** Everything is configured through the MCP client's environment variables:

| Variable | Use |
| --- | --- |
| `ARCONTE_WORKER_BASE_URL` | Required. The API's base URL, for example `https://<HOST>/v1`. `https` only, except for `127.0.0.1`, `::1` and `localhost`, which also accept `http`. Usernames, passwords, queries and fragments aren't accepted. |
| `ARCONTE_WORKER_API_KEY_FILE` | Absolute path to a file containing the key, outside the project. The first non-empty line that doesn't start with `#` is used. |
| `ARCONTE_WORKER_API_KEY` | Alternative: the key in the variable itself. Set only one of the two. |
| `ARCONTE_WORKER_PROFILES` | Optional. Fallback chains in JSON, for example `{"coder":["<MODEL_A>","<MODEL_B>"]}`. |
| `ARCONTE_WORKER_TIMEOUT_SEC` | Optional. Time limit per request, between 5 and 600. Default: 300. |
| `ARCONTE_WORKER_MAX_RETRIES` | Optional. Retries per model, between 0 and 5. Default: 3. |

If the URL or the key is missing, the tools respond that the bridge isn't configured. `worker_status` shows `configured: false` without calling the provider. When there is a configuration, it reports the host, whether the key comes from `env` or `file`, the profiles and the limits. It never shows the key or the file path.

Register the server in each client with its own key. Profiles are added like the other variables; the JSON example shows one. Replace `<KEY_FILE>` with an absolute path outside the project, such as `<PRIVATE_FOLDER>\worker-key.txt`.

```powershell
claude mcp add -s user workers-local -e ARCONTE_WORKER_BASE_URL=https://<HOST>/v1 -e ARCONTE_WORKER_API_KEY_FILE=<KEY_FILE> -- node "<BRIDGES>/workers-mcp-server.mjs" --allow-project-data --project-root "<PROJECT>" --access read-only
codex mcp add workers-local --env ARCONTE_WORKER_BASE_URL=https://<HOST>/v1 --env ARCONTE_WORKER_API_KEY_FILE=<KEY_FILE> -- node "<BRIDGES>/workers-mcp-server.mjs" --allow-project-data --project-root "<PROJECT>" --access read-only
```

```json
{
  "mcpServers": {
    "workers-local": {
      "command": "node",
      "args": ["<BRIDGES>/workers-mcp-server.mjs", "--allow-project-data", "--project-root", "<PROJECT>", "--access", "read-only"],
      "env": { "ARCONTE_WORKER_BASE_URL": "https://<HOST>/v1", "ARCONTE_WORKER_API_KEY_FILE": "<KEY_FILE>",
        "ARCONTE_WORKER_PROFILES": "{\"coder\":[\"<MODEL_A>\",\"<MODEL_B>\"]}" }
    }
  }
}
```

`worker_ask` takes a `prompt` and, optionally, `instructions`, `mode` (`code`, `test`, `refactor`, `second-opinion` or `docs`), `model` or `profile` (one of the two is required), `inputFiles`, `outputFile`, `cwd`, `maxTokens` and `temperature`. `mode` applies instructions limited to the scope it receives and a conservative temperature (`0.1` or `0.2`, which `temperature` can override). `inputFiles` and `outputFile` paths are relative to the authorized `cwd`. `inputFiles` accepts up to 8 UTF-8 text files, 256 KiB each and 1 MiB in total. `worker_batch` runs up to 8 tasks with a concurrency of 1 to 4 and validates all of them before the first call.

**For drafts, use `outputFile`.** It requires `--access read-write`. The bridge strips `<think>...</think>` blocks from reasoning models, extracts a single outer code fence if there is one, **blocks the write if the response was truncated (`finish_reason=length`) or if a `.json` file isn't valid JSON**, writes the file while holding the project's write lock, and returns only a receipt with the bytes, lines, model and truncation status. Without `outputFile`, the draft comes back as an MCP result, capped at 256 KiB. That result goes through the privacy filter, which blocks the entire draft if it contains an email address, a personal path or something that looks like a secret. This is deliberate. The worker's output is a proposal: review it before integrating it.

## Migrate from the previous configuration

An entry with only `--allow-project-data` now **fails at startup**. In the startup arguments, replace the old standalone option with `--allow-project-data --project-root "<PROJECT>" --access read-only` as separate arguments. To go back to the basic check, leave only the file. Unknown, repeated, incomplete or incompatible options stop the server. Reload the MCP connection in the client. Earlier sessions without a verifiable origin, and messages from the old global mailbox, fall outside the new scope. Start a new session in the chosen root. To migrate an instance with write access, stop all the previous version's writers and check their pending locks before enabling version 1.0. Writers on the same project must use the same root and the same local system profile. Version 1.0 keeps sessions, the mailbox and temporary responses separate for each installation folder. Updating in the same location preserves the new state. If you move a copy or migrate from the previous format, start new sessions and keep the old mailbox for local reference.

## What reaches the provider

A delegated assignment can send the prompt, project instructions and any content the CLI reads to the signed-in provider. The bridge validates the starting folder, the modes and the local origin of sessions. **File access depends on the CLI and on operating system permissions.** Codex requests its sandbox, Claude limits the read tools to `Read, Grep, Glob`, and Antigravity requests planning. The root the bridge accepts only sets the working folder. With `workers-local`, the prompt, the instructions and the contents of `inputFiles` reach the host in `ARCONTE_WORKER_BASE_URL`, which may bill the call to the user's account. For details, see [Security and privacy](SECURITY.en.md).

The Antigravity desktop app and its CLI have separate histories. The mailbox coordinates agents in the same project that use the same installation. Two copies in different folders keep their messages and sessions separate, even under the same user and project. The MCP server discards messages larger than 256 KiB and accepts up to four simultaneous tools per process. When a request is rejected because the server is busy, the client can try again later.

## Local copy for desktop clients

**Fixes to the bridges don't reach the computer on their own.** When an MCP entry points to a copy of the bridges outside the repository (for example `%LOCALAPPDATA%\ARCONTE\mcp-bridges\src`), the client runs that copy, not the code in `app-v8`. The copy isn't updated when a change is integrated.

Check whether it's up to date:

```powershell
node packages/mcp-bridges/tools/install-local-copy.mjs --check
```

It exits with `0` if it matches the repository and `1` if it doesn't, and tells you which files are missing or different. It doesn't write anything. Line endings don't count as a difference.

Update it:

```powershell
node packages/mcp-bridges/tools/install-local-copy.mjs --apply
```

- It backs up the previous copy to `mcp-bridges-respaldos\<date>-<time>`, next to the installed folder, and verifies the backup byte by byte before replacing anything. If the backup fails, nothing is replaced.
- It copies `README.md`, `SECURITY.md`, `LICENSE` and the `.mjs` files in `src`, and records the source commit and the date in `instalacion.json`.
- It leaves any files in the folder that it doesn't manage untouched and lists them.
- It refuses to install if the bridges have uncommitted changes. `--allow-dirty` explicitly allows it and records it in `instalacion.json`.
- It doesn't change any MCP entry.

**After updating, restart the bridges in each client** (or restart the client). Bridges that were already open keep running the old code until they restart.

`--target <folder>` selects a different copy, and `--backup-root <folder>` a different backup folder. The tool rejects a destination that is inside the repository or is a link.

## Test

Run `npm test`. The suite uses temporary folders, Node processes for the transport, stand-ins for the CLIs and a fake HTTP provider on `127.0.0.1` for `workers-local`. It doesn't need any accounts. [MIT License](../../LICENSE).
