# Security and privacy

[Leer en español](SECURITY.md)

## Local authority

Whoever installs the bridge chooses the project root, the maximum permission and the mailbox identity when the process starts. With no arguments, only `bridge_ping` exists. An invalid delegation configuration prevents the bridge from starting. Calls can't change these decisions.

Before running a project tool, the bridge validates the root and its identity in the file system. It checks each path component, rejects symbolic links and junctions, and compares canonical paths component by component. On Windows it also rejects UNC paths, drive-relative paths, device paths and ambiguous alternate names. The root and its subfolders must belong to a trusted user. Other processes with permission to replace files or folders between validation and the operation fall outside this guarantee.

## CLI limits

| CLI | Limit the bridge applies | Access that still depends on the CLI or the computer |
| --- | --- | --- |
| Codex | Requests a `read-only` sandbox for read queries and reviews. Only accepts `workspace-write` when authorized at startup. | The probe, project or managed configurations and MCP servers may have additional access. The sandbox doesn't confine reads to the root. |
| Claude Code | Selects `Read, Grep, Glob` for reading and planning. Requires authorization for `edit`. | In `edit`, the account check and the turn can load the project's settings, hooks and MCP servers. `edit` mode isn't a shell sandbox: the `--disallowedTools` rules limit the `Edit` tool, not the commands the CLI runs by other means; confining the shell depends on the process's permissions and the user's configuration. For reading and planning, user settings, managed policies and the installed version still have an effect. The process's permissions apply in every mode. |
| Antigravity | Requests `plan` for reading. `accept-edits` requires write permission. | Plan mode isn't an operating system boundary. The CLI can load its plugins, MCP servers and settings. Its prompt travels as a process argument. |

The binaries the three bridges discover must be installed outside the project. Keep provider installations and configuration under the operator's control.

The environment variables passed to the CLIs are limited to system paths, profile, temporary folders and language. The CLI uses its own credentials. The content filters recognize certain secrets, authorization headers, email addresses and personal paths. A confidential document can look like ordinary text. A file read directly by a CLI can reach the provider without going through those filters. Share only projects that are authorized for that destination.

## Sessions, mailbox and direct access

- The bridge records the IDs of successful sessions, by provider and canonical root, in a private user store outside the project. The installation's subfolder is identified by a hash of its canonical path. Queries and resumed sessions only use that installation's records. On Windows it uses `%LOCALAPPDATA%/ARCONTE/mcp-state`. On other systems, it uses the user's state folder under `~/.local/state/ARCONTE/mcp-state` when `LOCALAPPDATA` isn't set. The markers contain only IDs and their association with the project. Before a persistent query, the bridge checks that it can write the markers. If recording fails after the CLI has run, it reports that the turn finished and withholds the response and the ID. Check the changes before repeating the assignment. The CLI and the client may keep their own histories.
- The conversation list uses those local markers. Resuming requires a marker from the same project and provider, even if the client supplies a valid UUID. The CLI's older session files don't prove that origin. The check applies to the authorized project, which can include several subfolders.
- The mailbox is organized by project, with an inbox and an archive for each recipient. The startup identity determines who sends and who can read or archive a delivery. Omit `--mailbox-as` to turn the mailbox off. Agents that need to communicate must use the same installation and mailbox base. You can set a local base outside the project with `ARCONTE_BUZON_DIR`. Within it, each installation keeps its own mailbox. Copies in different folders don't share Codex's temporary responses either. Installing an update in the same location preserves the state in the new format. Files in the previous format stay on disk for local reference.
- Archiving reads at most 256 KiB from a verified descriptor, publishes an exclusive copy and checks the original's identity again before removing it. An interruption can leave a copy, a temporary file or a pending delivery. If the original changed or the bridge couldn't remove it, the response includes `sourceCleanupPending`. If publishing is interrupted, a temporary file can remain linked to the final delivery and hide it from the list. To recover it, stop the instances that use the mailbox and keep a backup. Check locally that the temporary file and the final message are the two links to the same file before removing only the temporary name. If you see `sourceCleanupPending`, compare the inbox and the archive before deciding which one to keep. Each delivery reserves its ID exclusively before checking the inboxes and publishing. If the process ends in between, an empty `.envio-…` folder can be left in the project's mailbox. The reservation only affects that combination of sender, minute and subject. Check first whether the delivery arrived. Messages are stored as local text, with a shortened subject in the file name. Operating system ACLs protect the session state and the mailbox. Processes with direct access to these folders can read or alter them. Don't use folders shared with untrusted users or processes.

## API workers (`workers-local`)

The bridge doesn't include keys, URLs or models. Without `ARCONTE_WORKER_BASE_URL` and a key supplied by the user, it makes no calls. The key is read from the environment, or from a file outside the project, on every call. It never appears in responses, errors or stderr. `worker_status` only says whether it comes from `env` or `file`, without the file path. If the provider repeats the key in its response, the bridge discards it.

The configured host receives the prompt, the instructions, the model, the parameters and the contents of the selected `inputFiles`. The provider may keep them or bill for the call, depending on its policy. The bridge doesn't send absolute paths or other files.

- **Destination.** `https` only, except for `127.0.0.1`, `::1` and `localhost`. Requests go to two fixed paths under the configured URL. Any redirect is rejected without being followed.
- **Files.** The bridge authorizes the containing folder with the root policy and validates the final name. It rejects `..`, absolute paths, UNC paths, symbolic links, junctions and files with more than one hard link. It accepts up to 8 UTF-8 text files, 256 KiB each and 1 MiB in total.
- **Filter.** The contents of each of the `inputFiles` go through the same filter as the arguments before leaving the computer. A single match blocks the entire assignment. The filter doesn't recognize every provider's keys: a confidential document can look like ordinary text.
- **Limits.** The provider's response is capped at 2 MiB and the MCP result at 256 KiB. Each request has a time limit. Codes 429, 500, 502, 503 and 504, and timeouts, are retried with exponential backoff and `Retry-After`. After that, the next model in the user's chain takes over.
- **Writing.** `outputFile` requires `--access read-write` and is rejected before calling the provider in read-only mode. The draft is written to an exclusive temporary file in the same folder and renamed while holding the project's write lock. The response contains only a receipt.
- **Untrusted output.** The worker's response is a proposal. The bridge doesn't run anything it contains. Without `outputFile`, the draft goes through the results filter and may be blocked if it contains an email address or a path.

## Availability and errors

Each JSON-RPC frame can be up to 262,144 bytes before the LF, including spaces and any CR. The server discards the excess as it arrives, responds once and resynchronizes at the next LF. It uses code `-32001` with a null ID for frames that are too large, and `-32002` when it is saturated. It accepts four simultaneous tool calls per process. Each process keeps its own counters. System and provider quotas apply separately.

Errors returned to the client use the bridge's own diagnostics. Writers on the same root share a lock even when they work from different installations, subfolders or nested Git repositories with the same base user state. Locks are kept in `locks`. Codex's temporary responses are stored in `output` within each installation's state. The bridge creates these folders with access restricted to the user and deletes the response file when it finishes. An abrupt exit can leave it pending cleanup. If you find a pending lock, check locally whether the CLI or its child processes are still running before removing it. During a migration, the previous version's locks remain in `arconte-mcp-bridges-locks` under the system's temporary folder. On POSIX, ending the direct child leaves the process tree unconfirmed. The MCP message omits the lock's path and the contents of stderr.

To report a problem, describe the version, the starting conditions and the effect using a made-up example. Keep credentials, personal paths, histories and real logs private.
