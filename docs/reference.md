# Bridge reference

Detailed behavior, commands, protocols and operational limitations. Start with
[the package overview](../README.md) for installation and composition.

Start `pi` in a terminal and have that live session automatically appear in
[Paseo](https://paseo.sh) — readable and steerable from your phone — while the
TUI stays fully usable at your desk. Basic bridging uses native Paseo APIs;
optional integration features can require matching Paseo patches.

## Install

1. Install the pi extension:

   ```
   pi install git:github.com/taugoust/paseo-bridge-pi
   ```

2. Inside pi, set up the Paseo side (points Paseo's pi provider at the bridge
   shim):

   ```
   /paseo-bridge install
   ```

3. Restart the Paseo daemon (`paseo restart`, or restart the desktop app).

That's it. Every new terminal pi session now shows up in Paseo automatically
(auto-connect is on by default). Make sure the `paseo` CLI is reachable:
either on `PATH`, or set `PASEO_CLI` to its full path (the desktop app
bundles it at `.../Paseo/resources/bin/paseo.cmd` on Windows).

## Slash commands

| Command                      | Effect                                                                                                 |
| ---------------------------- | ------------------------------------------------------------------------------------------------------ |
| `/paseo-bridge install`      | Register the shim as Paseo's pi provider command (`~/.paseo/config.json`).                             |
| `/paseo-bridge uninstall`    | Remove the shim registration (only if it points at this package).                                      |
| `/paseo-bridge auto on\|off` | Whether new TUI sessions connect to Paseo automatically (default: on).                                 |
| `/paseo-bridge connect`      | Connect the current session to Paseo now.                                                              |
| `/paseo-bridge disconnect`   | Stop bridging the current session.                                                                     |
| `/paseo-bridge status`       | Show shim / auto-connect / session state.                                                              |
| `/reload`                    | Pi's built-in terminal-only reload; unsupported through the Paseo bridge.                              |
| `/remote-reload`             | Reload Pi extensions and resources while idle, from Paseo or native RPC when this extension is loaded. |

## What you get

- Terminal sessions appear in Paseo within seconds, with live streaming
  tokens; prompts sent from the app run in the TUI (which stays usable).
- Bridge-owned `/paseo-bridge` operations and `/remote-reload` have explicit
  remote routes on stock Pi. Skill commands and prompt templates follow Pi's
  normal input path. Arbitrary extension slash commands require an observable
  command-outcome API; stock Pi does not expose one to extensions, so those
  commands fail explicitly with terminal guidance rather than becoming model input.
- Model and effort changes sync both ways. Import/reconnect echoes of the
  already-selected model preserve the live thinking level instead of restoring
  Pi's saved startup default. Selecting a different model and explicitly changing
  thinking still use Pi's normal semantics. WebSocket sync waits for Paseo's
  `status.server_info` admission acknowledgment before sending session requests.
- Foreground Pi `subagent` fan-outs appear as one structured Paseo task card per
  child. Each card keeps a stable identity across live updates/history replay.
  Task ID, attempt, and delivery outcome metadata are preserved separately from
  execution success; partial reports say **Needs continuation**, not delivered.
  With the matching Paseo server mapper patch, these labels appear in card titles
  and job/watch operations render readable text instead of nested JSON.
- Native task cards obtain retained conversations through an owner-validated
  task/child/attempt/runtime binding, not a guessed session path. The matching
  Paseo consumer loads the real worker JSONL and reconciles existing pill entries
  on bridge reload/reattach without restarting Pi. References travel only over a
  private structured bridge channel, never model history or ordinary notification
  text. Reaped workers retain their execution outcome; reaping is not success.
- With the task-enabled Pi harness installed, `/tasks`, `/watches`, and
  `/background-jobs` expose human controls through the existing mirrored choice
  UI. Background launches retain their real group/job handles; the task dashboard
  groups attempts, builds and alerts without fabricating separate provider sessions.
- After your first message, a session title is generated with the current
  model and applied to the Paseo agent, the workspace (without a prefix), and
  pi's session list.
- Closing the TUI mid-conversation leaves a helpful error in Paseo with the
  exact `pi --session <id>` command to resume, and Paseo's Fork keeps working.
- Reopening a session in a terminal reattaches the existing Paseo agent
  instead of creating a duplicate. If the Paseo daemon restarts while the TUI
  remains alive, the extension reloads that agent with bounded backoff until
  its provider reconnects.
- Paseo cancellation remains compatible with terminal-attached sessions even
  though Pi's extension API cannot clear queued messages directly: the bridge
  returns Pi's native `Unknown command: clear_queue` response so Paseo 0.7.2's
  documented fallback proceeds to `abort`.

## Reloading Pi from Paseo

Send `/remote-reload` without arguments or attachments. The old `/paseo-reload`
alias has been removed. Pi's built-in `/reload` remains terminal-only: the bridge
does not register it, and rejects it from Paseo with an unsupported-command error
instead of reloading or sending a model prompt. `/remote-reload` also works in
native RPC sessions when this extension is loaded. The bridge
rejects reload while the parent is running, compacting, has queued messages, or
has a pending UI/control request. It does not abort the parent or cancel its
background work to make reload possible.

For terminal-attached sessions, the prompt response acknowledges acceptance;
`Pi runtime reloaded` confirms that the replacement extension has started. The
existing RPC socket is retained and rebound to the new extension context, so the
shim does not mistake reload for Pi exiting. Requests arriving during the reload
gap receive an explicit retry error. If the controller disconnects independently,
normal provider reconnection still applies. A retained bridge that is not adopted
within 90 seconds is closed rather than left suspended indefinitely.

This reloads extensions, skills, prompts, themes, and context files—not the Pi
executable or the Paseo daemon. Existing child processes retain the code and
settings they launched with; extensions supporting same-session hot reload keep
their background jobs. This bridge version must already be loaded before the
remote command is available, so the first upgrade still needs a terminal reload
or a fresh Pi session. No terminal keystrokes or model prompts are used to emulate
built-in commands.

## Paseo controls for Pi sessions

The optional [Paseo plugin](../plugin/README.md) adds a **Prompts · On/Off** control,
read-only **Jobs** and **Pi subagents** panels, and a **Codex** account and usage section. These
controls use private bridge APIs
rather than slash commands, so they do not interrupt the parent chat or turn.
The plugin requires Paseo 0.11.4 or newer and a matching bridge runtime. Install the plugin on
the daemon host, as the same user running Pi:

```sh
paseo plugin install github:taugoust/paseo-bridge-pi --path plugin
```

No custom desktop/mobile app build is needed. The backend currently targets
Unix daemon hosts. Only live, bridged, guard-only Permission Gate sessions are
controllable through the permission toggle; other Pi sessions show an unavailable
state there. The Jobs/Subagents read-only API is separate and does not require
guard-only authority, but requires matching updated `pi-agent-extensions` APIs. Unsupported task
backends are labeled explicitly. Viewing output never consumes completion
notifications. Command enumeration does not guarantee remote execution support; see the stock-Pi limitations below.

## Permission prompt mode operator API

Paseo plugins may expose an agent-specific control for AgentSH Permission Gate
prompt mode. This API is available only while the current attached Pi session
has the existing guard-only Permission Gate operator service; it changes prompt
mode only and never sends a prompt, slash command, abort, or turn-control request.
The gate's authorization remains mandatory when prompts are disabled.

For a Paseo agent ID, read the private descriptor at
`~/.pi/paseo-bridge/operators/<sha256(agentId)>.json`, where the filename is the
lowercase hex SHA-256 of the UTF-8 agent ID. The descriptor directory is mode
`0700`, the descriptor is mode `0600`, and its fields are exactly:

```json
{
  "version": 1,
  "socketPath": "/path/to/bridge.sock.operator",
  "capability": "<64 lowercase hex characters>",
  "agentId": "<exact Paseo agent ID>",
  "sessionId": "<exact Pi session ID>",
  "runtimeEpoch": "<current bridge runtime UUID>"
}
```

Connect to `socketPath`, send one UTF-8 JSONL request (maximum 4096 bytes before
newline), then read one JSONL response and close the connection. Each request
uses a new connection. Status:

```json
{
  "v": 1,
  "type": "permission_gate_mode",
  "id": "request-1",
  "capability": "...",
  "agentId": "...",
  "sessionId": "...",
  "runtimeEpoch": "...",
  "action": "status"
}
```

Set mode by adding `"action":"set","enabled":true` (or `false`). Success:

```json
{
  "v": 1,
  "type": "permission_gate_mode",
  "id": "request-1",
  "success": true,
  "data": { "agentId": "...", "sessionId": "...", "runtimeEpoch": "...", "enabled": true }
}
```

Failure uses the same envelope with `"success":false,"error":"..."`. The
plugin must use the descriptor's exact identity fields, discard stale descriptors,
and treat a missing descriptor or any error as unavailable. The descriptor is
removed when the Paseo controller disconnects or the Pi runtime shuts down;
`runtimeEpoch` rotates on disconnect/reload so retained requests become stale.
It is not part of public bridge RPC state or the runtime registry record.

**Trust limitation:** this is a trusted-local desktop integration, not an OS
security boundary. The capability and socket are protected against accidental
cross-session use and stale requests, but malicious same-UID code (including
model-executed shell in `pi-unsafe`) can read the descriptor or contact the
socket. Do not describe mode `0600` as protecting it from same-UID code. This
operator surface is not a model-callable tool and must remain in the trusted
Paseo plugin/backend path.

## How it works

Two components:

1. **Extension** (`extension/index.ts`) — loaded by every terminal pi. On
   session start it opens a named pipe (Windows) / unix socket keyed on the
   session file path, speaks pi's RPC JSONL dialect over it, and registers the
   session with the Paseo daemon via `paseo import`. It also keeps Paseo's
   view in sync (model/effort/titles) over the daemon's WS API.
2. **Shim** (`shim/pi-paseo-shim.js`) — configured as Paseo's pi provider
   command. When Paseo resumes a session, the shim checks whether that session
   has a live TUI (bridge pipe present). If yes, it pumps bytes between
   Paseo's stdio and the pipe. If no, it spawns the real `pi` with unchanged
   arguments, so Paseo-native sessions behave exactly as before. If the TUI
   dies while attached, the shim stays alive and answers further requests
   with a resume hint instead of a bare error.

The TUI process remains the **only writer** of the session `.jsonl` file.

```
TERMINAL                                    PASEO DAEMON
────────                                    ────────────
pi (TUI)                                    paseo import --provider pi <session-file>
 └─ paseo-bridge-pi (extension)                      │
     ├─ pipe: \\.\pipe\pi-paseo-bridge-<hash>        ▼
     │        (or $XDG_RUNTIME_DIR/pi-paseo/*.sock)  spawns provider command
     ├─ speaks pi RPC JSONL over it                  │
     └─ runs `paseo import` on session_start    pi-paseo-shim
                                                     ├─ session file from argv --session
         ◄───────── pipe/socket ───────────────────  ├─ pipe alive? bridge stdio<->pipe
                                                     └─ no pipe?   spawn real pi
```

## Uninstall

Inside pi:

```
/paseo-bridge uninstall
pi remove git:github.com/taugoust/paseo-bridge-pi
```

Then restart the Paseo daemon.

## Development install

Working from a checkout instead of a pi package:

```
git clone https://github.com/taugoust/paseo-bridge-pi
cd paseo-bridge-pi
npm install
npm run dev-install    # registers the checkout's extension path + shim
```

`npm run dev-uninstall` reverses it. Both registrations reference the
checkout by absolute path, so re-run it if you move the checkout. This is
for development only — the supported install is the pi package flow above.

## Environment variables

| Variable                         | Effect                                                                                                                                                                      |
| -------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PI_PASEO_BRIDGE=off`            | Disable the extension entirely.                                                                                                                                             |
| `PI_PASEO_BRIDGE_NO_IMPORT=1`    | Open the bridge pipe but skip `paseo import` (session won't auto-appear).                                                                                                   |
| `PI_PASEO_BRIDGE_NO_TITLE=1`     | Skip LLM title generation after the first user message.                                                                                                                     |
| `PI_PASEO_BRIDGE_DEBUG=1`        | Log to `~/.pi/paseo-bridge/debug.log`.                                                                                                                                      |
| `PI_PASEO_BRIDGE_FORCE=1`        | Activate even when pi is not in TUI mode (testing only).                                                                                                                    |
| `PASEO_CLI`                      | Path to the paseo CLI used for registration.                                                                                                                                |
| `PASEO_HOST`                     | Forwarded to `paseo import --host`.                                                                                                                                         |
| `PASEO_TERMINAL_TOPOLOGY=1`      | Paseo server setting: project tmux, Herdr and hc panes. The bridge reads the server's `terminalTopology` feature to select workspace imports.                               |
| `PI_REAL_BIN`                    | Shim: path to the real pi binary (or its `cli.js`).                                                                                                                         |
| `PI_PASEO_TUI_BIN`               | Supervised interactive `pi` launcher used for forks whose source session is supervised.                                                                                     |
| `PI_PASEO_UNSAFE_TUI_BIN`        | Interactive `pi-unsafe` launcher used for forks whose source session is unsafe. When neither TUI launcher is configured, Paseo keeps its native text-history fork behavior. |
| `PI_PASEO_FORK_START_TIMEOUT_MS` | Bounded TUI bridge startup allowance in milliseconds (default `120000`, range `1000`–`600000`) for large session files.                                                     |

## Paseo forks in tmux and Herdr

When a TUI launcher is configured, the provider shim recognizes the chat-history attachment on the first prompt of a Paseo fork. It resolves that history against a live attached Pi session, creates a real Pi JSONL branch at the selected assistant response (or the current native branch for whole-agent histories ending in tools), and replaces the temporary RPC backend with an interactive TUI. The source runtime record selects the matching trust mode: a supervised `pi` source launches supervised `pi`, while a `pi-unsafe` source launches `pi-unsafe`. During that conversion the shim removes Paseo's generated RPC-only integration extension; the package bridge remains loaded and prevents internal capture markers from appearing as TUI notifications.

- **Fork in new tab** creates a pane in the source agent's tmux window or Herdr tab because Paseo assigns both agents to the same workspace.
- **Fork in new workspace** creates a window in the source agent's tmux session, or a tab in its Herdr workspace, because Paseo assigns a different workspace.
- **Archiving** a fork, or a root in a terminal workspace Paseo projects, asks that Pi to quit normally through its private `<bridge socket>.archive` endpoint, after the plugin verified the exact recorded pane and owner. tmux owners are verified by their own pane tags, Herdr owners by the registry PID/start token at the exact observed placement. Once the process has exited, a pane that is still open, such as the shell a root was started from, is closed. Harness-managed runtimes use their parent's native reap path instead, as described below. Paseo daemon downtime or restart leaves the pane running and reconnectable.

The fork is created when the draft is submitted, not when the Fork menu item is clicked. The bridge removes Paseo's text history from the forwarded prompt because the native Pi branch already contains that context. An attachment-only submission creates an idle fork; a submitted message starts the new branch with that message.

Source and boundary resolution is deliberately fail-closed. The source title, cwd, and terminal assistant text must resolve to exactly one bridged session entry. Histories ending at an assistant response retain that exact checkpoint, even if the source has progressed. Whole-agent histories with trailing tool entries use that exact assistant text as an anchor: it must be unique and an ancestor of the **current native branch at submission**. The bridge reads the running session's cursor through a separate read-only socket (without disconnecting Paseo), then snapshots its JSONL ancestry; it never selects the last historical entry or an unrelated branch. Later source activity is not included. Older source bridges without the snapshot endpoint must be updated before these forks can resolve.

If the native context ends midway through a tool-call batch, the snapshot rolls back only that unfinished assistant batch and its partial results, preserving earlier completed tool turns. The shim reports this trim on stderr. No tool results are invented and no source tools are restarted. Invalid tool context, missing anchors, and ambiguous or stale matches return an error rather than guessing. The source session is never rewritten. Conversation state is forked, but both agents continue to share the current filesystem.

## Harness-owned interactive children

A harness-owned child uses the normal **interactive Pi TUI bridge**, not a second
RPC Pi or a terminal-console agent. The harness's control extension uses its own
socket; Paseo retains the bridge's single controller socket. Completing a turn
leaves the TUI alive and idle. Archiving a child or closing its own terminal tab
awaits its direct parent's exact-child native reap through a separate private,
capability-authenticated endpoint. Existing cleanup blockers refuse the archive.
The parent retains graceful shutdown, session saving, flock death checks, systemd
scope cleanup and guarded viewer removal on tmux and Herdr. The bridge never
sends a managed child the ordinary owner-exit request or kills its pane directly.
Hiding a view or disconnecting Paseo does not reap a worker. Normal exit retains
the unresolved managed launch identity without claiming reap or a cleanup seal.
Archive makes one parent request. A failed request requires an explicit retry.
Missing parent control or epoch identity requires updating/reloading the parent
and relaunching the child rather than falling back to direct pane removal.

Trusted launchers may supply `PI_HARNESS_RUNTIME_ID`,
`PI_HARNESS_PARENT_SESSION_ID`, `PI_HARNESS_TASK_ID`, `PI_HARNESS_GROUP_ID`,
`PI_HARNESS_CHILD_ID`, `PI_HARNESS_ATTEMPT`, `PI_HARNESS_WORKER_EPOCH`, and
`PI_HARNESS_CONTROL_SOCKET`.
The bridge publishes only these allowlisted harness fields (never control tokens)
in its private version-2 runtime records. Records also carry a Linux boot/start
identity when available and the shared `@taugoust/pi-terminal` `presentation` of
the hosting tmux pane, Herdr pane or hc terminal. A tmux pane tagged
`@pi_infrastructure 1` is not imported. Every two seconds the bridge checks placement: clearing that tag imports
the existing TUI automatically, and moving the pane refreshes its native IDs.
Staging launchers must not set `PI_PASEO_BRIDGE_NO_IMPORT`, which remains an
unconditional operator override.

When Paseo advertises `server_info.features.terminalTopology`, every tmux, Herdr
and hc import resolves the live pane's canonical socket path, server incarnation,
and window or tab ID and sends `--workspace-id wks_<backend>_<hash>`. Workers do
not need the server's environment setting or a visible terminal tab. With server
topology disabled, imports do not name a projected workspace.
The hash is the first 24 hex characters of SHA-256 over
`JSON.stringify([socket, serverId, windowId])`, matching the server. A Herdr
server's identity is its socket inode.
Inherited `PI_PASEO_TMUX_TARGET` is not used for import placement after moving a
pane. Workspace/projection rejections retry up to five times with bounded backoff,
even if the pane does not move again; each retry resolves live placement anew.
Missing native identity fails closed instead of importing into an inferred
workspace. Successful-but-ambiguous responses are not retried automatically.
Immediately after import/adoption, the Linux bridge tags the actual tmux pane with
`@paseo_agent_id`, `@paseo_pi_agent_pid`, and `@paseo_pi_agent_start_token`
(`bootId:startTicks`) together, allowing the server to suppress a duplicate
terminal entry and relocate the same agent when its pane moves. Normal Pi exit
clears these tags only if the entire owner tuple still matches, leaving a returned
shell visible and preserving any successor Pi's tags. It does not kill the shell
or pane. Reload retains the tags; explicit-reap registry tombstones remain intact.

The shim discovers recorded bridge endpoints and refuses to spawn another Pi
when a matching runtime process may still be alive, even if its socket is
unavailable. It does not delete sockets on connection failure. Old records
without process-start identity and stale managed ownership are treated
conservatively. This protects shim fallback; it is not a system-wide session lock
against independently launched Pi processes. Ordinary `session_shutdown` removes
the registry entry; completion, disconnect, generic quit, and failure do not
create reaped tombstones.

For an irrevocably sealed explicit reap, the trusted harness control extension
emits `pi.events.emit("harness-runtime-reaping", { runtimeId, childId, workerEpoch })`
before shutdown. The bridge matches runtime/child IDs against its captured trusted
`PI_HARNESS_*` launch identity and validates the public worker epoch. It preserves
an atomic registry tombstone with `lifecycle: "reaped"`, `workerEpoch`, and
`reapSealedAt`, even after `session_shutdown`. No model message is injected.
Existing bridge commands and subsequent shim reconnections receive an explicit
reaped-runtime error instead of attaching or starting a replacement Pi. A reload
or placement refresh cannot erase the tombstone. The harness still owns graceful
Pi shutdown and verified pane removal: this retirement marker is not independent
proof that those resources have already exited. Continuation requires a new
runtime/session, not automatic revival of the retired one.

### Server-directed topology

The provider may supply `PI_PASEO_TMUX_TARGET` as JSON:

```json
{
  "version": 1,
  "backend": "tmux",
  "tmuxSocket": "/run/user/1000/tmux.sock",
  "tmuxServerId": "123:456:789",
  "tmuxSessionId": "$1",
  "tmuxWindowId": "@2",
  "projectId": "project-id",
  "workspaceId": "workspace-id"
}
```

`backend` is a shared topology kind (`tmux` or `herdr`); the `tmux*` fields then
name that backend's socket, server incarnation, session (Herdr workspace) and
window (Herdr tab). The server owns project → session and workspace → window
mappings. Before allocating a pane, the shim verifies the server incarnation and
that the exact window belongs to the exact session.
Placement never uses cwd or tmux display names. Both root agents and history forks
allocate a pane in the supplied window, overriding legacy source-window placement.
After allocation, Linux launches best-effort tile the new pane's window so repeated
splits do not continually halve the same pane. A layout failure does not invalidate
or kill an otherwise successfully launched TUI.

Roots require `PI_PASEO_ROOT_TUI_KIND=unsafe` and
`PI_PASEO_UNSAFE_TUI_BIN` pointing to the trusted fresh interactive launcher.
With a topology target there is **no raw RPC fallback**. Provider metadata comes
from an actual idle bootstrap TUI. If the first prompt contains a native fork,
the shim verifies and closes that unused bootstrap pane, waits for its Pi process
to exit, then starts the real branch with the source-trust-matched launcher. No
source session is rewritten, and attachment-only forks stay idle. The launcher
receives the existing Paseo agent ID, so no second terminal agent is imported.

Topology allocation uses exclusive per-agent launch claims. A launcher crash or
uncertain startup leaves a claim in `~/.pi/paseo-bridge/launches`; do not remove it
until the pane/process is reconciled. A successful bridge connection releases the
claim. Provider disconnect or daemon restart does not close the underlying TUI.

## Quiet supervisor activity

Runs initiated by hidden custom messages (including harness state updates) are
projected as background activity, not new foreground start/finish cycles. Tool,
reasoning, and text updates still stream, but a silent internal finish cannot
trigger Paseo's stale-last-message completion notification. A real user message
or a new visible final reply promotes the run to a foreground turn. Terminal
errors remain visible; permission requests use their unchanged immediate path.

The bridge waits for Pi's `agent_settled` boundary before emitting one compatible
completion event, avoiding premature completion during retries. Actual
`get_state.isStreaming` and prompt dispatch are unchanged. Paseo's foreground
badge does not track otherwise-silent internal supervision cycles. No Paseo
provider or notification-policy patch is required for this behavior.

## Native interaction contract

These integrations use existing Paseo client components. No client changes or app rebuilds are required.

- Matching Pi runtimes expose `dispatchExtensionCommand` for actual command outcomes and scoped notifications, and `submitUserMessage` for real `handled`/`queued`/`started` admission receipts. Generation remains asynchronous. Extension reload cannot add these runtime APIs; upgrading a running Pi process requires a deliberate restart. Older runtimes retain ordinary fire-and-forget submission without an invented admission flag; unsupported extension-command dispatch fails explicitly.
- Prompt, steering and follow-up paths preserve ordinary images. `/paseo-bridge` management has shared explicit routes on all three channels; command images are rejected. Successful management responses report the real synchronous operation result, including errors writing config. `connect` starts connection/import work, not proof of a connected Paseo agent. `disconnectAccepted: true` acknowledges requested teardown before the transport closes, not completed teardown. `/remote-reload` is ordinary-prompt-only and retains its separate acceptance/replacement-start completion protocol.
- On stock Pi, ordinary input submission is delivery-only: `agentInvoked` is omitted because `sendUserMessage()` does not expose whether input hooks consumed the message. Model work completion must still be observed separately.
- `get_commands` retains Pi's command metadata and additionally returns `bridgeCommandSupport`: owned routes, intentionally unsupported commands, whether arbitrary extension-command outcomes are available, and acceptance-only reload/disconnect receipts. A listed third-party command is not an execution guarantee.
- Stock Pi cannot expose arbitrary extension-command completion, failure, or command-only contexts through its public extension API. Such remote commands fail explicitly without executing. With an outcome-capable runtime, existing awaited results and notifications remain supported; Stop cancels observation and never claims arbitrary underlying command work stopped. Local-only dialogs fail explicitly rather than waiting invisibly in the terminal.
- Remote dialog adoption is explicit through `__piPaseoRemoteUiV1`. Select, input and confirmation use stock native forms. Editor prefill uses a non-destructive **Keep existing text / Write replacement** flow, not a native code editor.
- Compatible questionnaires use one native multi-question form, with a separate text-input step for each Other answer. Private tool/phase correlation preserves duplicate labels and custom-answer provenance; older peers retain sequential selects. Terminal answers dismiss pending native forms. Provider disconnection leaves the terminal questionnaire usable.
- Replay uses Pi's canonical projection and preserves source identities, visible notices and context edits. Compaction acknowledges actual callbacks and preserves manual/automatic reason and failure/cancellation semantics. Unknown live auto-compaction state is omitted and unavailable control is rejected.
- Awaited replies and notifications remain bound to their controller/runtime epoch. Reload closes outstanding requests with an explicit unknown-outcome error before retaining the socket; it never sends a stale success into a replacement binding.

## Known limitations (v1)

- Built-in interactive-only commands are not part of pi's RPC command list and
  do not execute as commands when sent as prompts. The bridge explicitly rejects
  `/reload`; use `/remote-reload` for remote reloads. Use Paseo's native controls for model and thinking changes; extension
  commands such as `/slow-mode` require the outcome-capable runtime or an explicit owner-provided operator route; otherwise use the terminal.
- Arbitrary extension `ctx.ui` dialogs are not globally intercepted. Remote commands requiring those local-only dialogs are rejected with terminal guidance; extensions can explicitly adopt the remote dialog adapter.
- Timeline rewind from Paseo is rejected for terminal-attached sessions
  (use Fork instead).
- Paseo's MCP tool injection (`pi-mcp-adapter`) does not apply to adopted
  sessions.
- Relay / pairing-URL daemon setups (`PASEO_HOST` with a URL) skip the WS
  state sync; import still works via the CLI.
- If the TUI exits and Paseo later resumes the session itself, do not start a
  second TUI on the same session file while that Paseo agent is running — the
  two processes would both own the session file.

## Verification

Run unit tests with `npm test` and type checking with `npm run typecheck` using
the development tools supplied by your environment. Setting `TEST_PI_BIN` to an
installed Pi executable also enables the real-process reload tests (no model
calls or running user sessions are involved). They verify both native RPC and
terminal-bridge dispatch, single acknowledgement, stable process/socket identity,
and continued RPC operation after repeated reloads.

- During a remote-driven turn, exactly one process (the TUI) has the session
  `.jsonl` open for writing.
- With the shim installed but no terminal session running, launching a pi
  agent from Paseo behaves exactly as stock.
