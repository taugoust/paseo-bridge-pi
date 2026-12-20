# Paseo Pi controls

A Paseo plugin with account controls, native access modes, a Work composer indicator that opens a native workspace tab, and cache metrics in native context/usage. Install from this repository with:

```sh
paseo plugin install github:taugoust/paseo-bridge-pi --path plugin
```

This plugin targets the `pi-integration` branch of `taugoust/paseo`. Its compiler bundles the fork's canonical `@getpaseo/highlight` library and `@getpaseo/plugin/shared` quota, spinner and markdown-metric helpers into the plugin; no vendored grammar bundle or new native-app SDK module is required. Existing native apps need no update. Set `PASEO_PLUGIN_COMPILER` to that fork's compiler for highlighting and compiled-client tests. The `paseo-accounts` plugin owns the Codex account pill; this bridge does not register a competing one.

The pill is registered against each non-archived Pi agent's `agentId` and workspace. The daemon and Pi must run as the same Unix user; Windows daemon hosts are not supported. Changes apply to the selected agent and its children; underlying authorization and sandbox policy remain mandatory. Its label reports `On`, `Off`, `unavailable`, or a checking state. The popover reads current state, disables controls when state is stale/unavailable or an operation is busy, and sends explicit `enabled: true` or `enabled: false` requests. Status failures never imply a mode. No model prompt, chat message, abort, or slash command is used.

## Pi memory pane

The **Memory** workspace panel lists pending facts and lessons, accepted facts
and lessons, and searches accepted memory only. Accept/reject sends the exact
shown value or rule back to Pi's `MemoryStore` for transaction-protected stale
review checks. Forget is restricted to accepted entries. The pane shares Pi's
normal `$XDG_STATE_HOME/pi-memory/memory.db`; it creates no second memory store.

The Nix package pins and loads `pi-agent-extensions/memory/store.ts` and
`storage.ts` directly. Non-Nix installs must set
`PASEO_PI_MEMORY_STORE_MODULE` to the matching checkout's `memory/store.ts`.
The optional `PASEO_PI_MEMORY_DB_PATH` override must be an absolute path and is
intended for isolated copies and tests. The database and SQLite sidecars are
private, and upstream local-filesystem and symlink checks remain in force.

## Subagent provider choice

The bridge relays Pi's subagent provider setting to Paseo. The choice itself is
shown in the `paseo-accounts` pill.

It needs the protocol 1 `__paeSubagentRoutingV1` service from
pi-agent-extensions. With older extensions nothing is published and the choice
stays hidden. Requests use the same private socket and descriptor setup as
workflows, under `~/.pi/paseo-bridge/subagents`, with the `subagent_routing`
wire type. The only operations are `snapshot`, `providers` and `set`.

## Access mode and composer layout

On the patched Paseo server, Pi's existing native mode selector beside thinking displays **Dangerous ask** (approval prompts on) or **Full access** (approval prompts off). Reads reflect the authoritative permission-gate service; only an explicit selection changes it. Existing sandbox/authorization policy stays active. Session/runtime-bound writes are read back, and unsupported runtimes expose no native modes. A renamed plugin control remains as a fallback until the active Pi bridge is reloaded; it disappears once both native modes are advertised.

**Work** is an Explorer panel next to Memory. Its **Open Work** command-center action opens or moves the tab to Explorer. Work follows the focused Pi conversation when available; otherwise its compact source picker defaults to the most recently active Pi conversation and allows an explicit choice. Jobs, Agents, Worktrees, and Goals keep their selected section and scroll position. Closing the tab closes only the view, never the underlying work. The native n/m checklist remains separate. Paseo's native background-work status receives the Pi session's running background jobs and foreground tasks, including tasks waiting for input or permission; waiting-only jobs are omitted.

### Work tab regression

```sh
PASEO_PLUGIN_COMPILER=/path/to/paseo/lib/paseo/packages/server/dist/server/server/plugins/compiler.js \
  npm run test:work-tab
```

This compiles the production plugin with the host compiler and exercises native panel registration, source changes, view-state restoration, delayed scroll hydration, stale navigation and UI-only unmounts. Missing compiler dependencies fail rather than silently skip. The test does not replace a visual client review.

## Goals overview screen

**Goals** in the sidebar (badged with the number of Needs-you items), **Open Goals** in
Command Center, and **Work → Goals → Open Goals screen** open the same full-width screen.
It merges saved Goals from all registered Pi conversations on the current host, independently
of Work's selected conversation. Saved registries remain per-owner-session: discovery uses
the background-inclusive Pi catalogue, then each owner's existing workflow query. Cards and
details show conversation-title owner chips; owner and repo filters only change presentation.
Questions, Start/Pause, coordinator links and detail sections use that owner's guarded
agent/workspace/session/runtime/service and entry revisions. Work itself stays owner-scoped.

Unavailable, archived or failed owners are named rather than silently treated as empty.
Last-good Goals remain visible read-only; partial sidebar totals have a `+` (or `?` when no
count is known). No conversation is automatically resumed to discover its Goals. The view
never combines hosts. When two or more hosts have the contribution, Paseo's own header
host picker switches between each host's installed Goals screen. Queries/catalogues use
that installation and `props.host`; changing hosts resets owner/filter/detail state while
Paseo preserves the screen params. An in-screen host switcher is out of scope. No Paseo
plugin API change is needed.

Needs you separates recorded Goal questions, open green-CI PRs awaiting merge, and
blocked/limit-reached decisions. Board groups Running, explicitly authorized Queued,
Paused and bounded recent Done Goals. Repo chips and search filter loaded titles only.
On phones, Needs you comes first; tapping a lane focuses its cards, with a way back to
the inbox and filters. Details reuse the existing Goal document, questions, guarded
Start/Pause/Resume controls, review sections and verified coordinator/worker tree.
Available stamp/cache observations show the last completed coordinator turn and last
prompt token count, bound to that coordinator's own session/runtime. Missing metrics
and worker counts stay unknown; no context percentage is invented, and Goal token
totals are labeled separately.

Graph shows **only inter-Goal `management.depends`**: A → B means A must finish before B
can run. It retains done prerequisites, draws individual cubic SVG edges with separate
ports (including direct layer-skipping curves, detouring only around cards), centres
measured-height layers in parent-barycentre order, highlights the selected path and
explicitly shows unknown dependency IDs. IDs resolve across loaded owners on this host,
not across hosts; editing still uses the owning conversation's existing guarded form.
On narrow screens the graph is a topological
list with tappable After/Blocks links that focus and scroll to the related Goal, not a
horizontal canvas. Wait dates use a short locale date, with time only today/tomorrow.
It does not turn workers or checklist dependencies into Goals. There is no drag-to-start,
auto-start, permission approval, new execution authority or new Goal store.

## Worktree and Goal

**Work → Goals** manages independent goals in a responsive list/detail workspace. **Create** saves paused metadata, even while the parent chat is running; it does not launch a child, send a prompt, or interrupt the parent. **Start** (or **Resume**) requires explicit confirmation and delegates execution to a dedicated child. Each entry has its own objective, checklist, status, limits and child linkage. The parent does not run these goals through its own automatic-continuation engine. Paused entries can be edited or given explicit tasks; changing an objective or clearing an active child still requires pausing. **Edit limits** changes token and response limits for running or paused goals without resetting counters, enforcing exceeded limits at the next safe boundary. Clear retains history and is not successful completion. Completed and cleared goals remain distinct in **History**. The existing per-child Goal engine and `update_progress` remain the execution sources of truth. Dedicated children can inspect `goal_manage` status, but contract-management mutations belong to authenticated parent controls; normal/root Goal tooling is unchanged. Task descriptions must be distinct after trimming, and an exhausted explicit token budget must be raised or removed before Resume. Unassigned goals appear under **Unassigned**; child-linked goals appear under **Delegated**, independently of execution status. An existing singular parent goal is shown separately as **Assigned** and is never migrated, overwritten or copied into a child automatically. All three groups use the same redesigned ticket view. Older runtimes cannot use unsupported mutation controls; existing Pi sessions need reload after a coordinated upgrade.

With the negotiated Goal management capability, saved Goal create/edit also includes the brief.
Taskwarrior Goals have a **Management** section that is collapsed by default. It shows and edits
repositories, priority, dependencies on other session Goals, wait/scheduled dates, linked issue and
pi-auto. The pi-auto value is a stored preference only. It does not change Goal execution or
approval behavior yet. Creation stays paused. A separately authorized start can wait for dependencies or dates,
and the view distinguishes that queued start from a claimed run. Native controls are unchanged
apart from brief editing. Older Pi runtimes retain their existing fields and controls. The bridge
probes the capability with a read-only request and falls back without sending mutation fields an
older producer cannot understand. Pi returns new snapshot fields only to an advertising client.

The selected goal uses the adapted Progress ticket presentation: **Write-up**, **Timeline**, **Activity**, and **Questions**, plus its verified agent link and existing lifecycle/limit controls. The segmented bar counts equal checklist tasks, not time or estimated percentages: completed is green, in-progress blue, explicitly blocked coral, pending muted. Timeline and activity use recorded producer events; questions resolve real goal-bound questionnaires through exact revision/worker checks, never chat-text inference or permission approval. When provided by Pi, **Questions** also shows persisted questionnaire, guidance and legacy-notification events read-only: question/answer text, asking/answering actor identities, destinations/escalation links and timestamps. Older events expand on demand; missing attribution stays unknown. This history never creates answer controls or inbox attention. Existing path-1 questionnaires remain inline and actionable as before. Legacy goals show empty history rather than fabricated events. See [source attribution](../docs/goals-progress-provenance.md).

**Work → Worktrees** follows the Jobs, Agents and Goals layout: a quiet count beside a small scope switch, then each repository (or goal) as a small label above one bordered list of checkout rows. A validated canonical recorded-owner name is the primary label when supplied; otherwise the exact Git branch remains the label. The branch and working-copy state remain visible, while repetitive absolute paths move into the expanded row's facts (Path, Branch, Changes, State, Agent). The path there is a link that opens the worktree's workspace, with a copy icon beside it. **This chat · By goal · All** selects one of three views; **This chat** remains the default. **By goal** is limited to this session and its authenticated coordinator descendants, grouped by stable Goal identity, with repository context on each row. Session-created trees without a verifiable Goal association appear under **No goal**, after all Goal groups. Attribution uses physically verified ownership and authenticated ancestry, never matching names, branches or paths; older runtimes retain direct session-created trees under No goal. **This chat** and **All** retain repository grouping and their existing scopes (direct session-created trees or the complete current inventory). Each row shows plain +/− text, never a button, with only native server-reported comparison statistics (including genuine +0/−0). On updated hosts, bounded read-only checkout inspection obtains counts even before a worktree has a Paseo workspace; results are cached briefly and bound to the current session/service and physical directory. Older hosts use exact current-project workspace descriptors, including background workspaces. Missing counts remain unavailable, never derived from changed-file counts or obtained by allocating workspaces. Both the path link and the **Open workspace** button in the expanded row open the exact worktree workspace in the current project, after which the user selects native **Changes** (or opens Explorer on an empty workspace). They do not claim to select the native diff automatically, create an agent, or send a prompt. Expanding a checkout shows its verified **Agent**, when available, with a short canonical name and an Open chat action only when the current exact runtime can be resolved. A recorded owner is not an exhaustive list of assignments or proof that a worker is running; old task instructions never become display names. Non-Git workspace folders discover child repositories up to two directory levels down; their main checkouts are labeled and cannot be removed. Inside a repository, the existing additional-worktree view is retained. Session-owned trees outside the workspace remain included. Scans skip hidden/dependency/build directories and directory symlinks, and are bounded/cached rather than recursive on every refresh. A container with no repositories gets a neutral empty state, not a `git rev-parse` failure. An empty scope offers **Show all worktrees**. Expanded rows end with **Open workspace** and **Remove…**; only the main or current checkout is blocked, with the reason shown. Working-copy clean does not imply merged or safe to delete. Models create isolated native Linux workers with the `subagent` worktree option: clean checkouts may omit the changes choice; staged, unstaged or untracked changes require explicit include/exclude, and ignored files are not copied. Worktrees survive completion/reap. Removal preserves branches. Users can confirm removal after reviewing changed and untracked file counts, unpushed commit subjects and active worker names; a fingerprint prevents stale previews from authorizing removal. Agents retain the safe removal path. Main and current checkouts cannot be removed. Open reuses an explicit existing workspace ID only when its physical directory and project both match; otherwise it creates an empty workspace in the parent project without moving or interrupting the original conversation.

A delegated goal starts only after explicit confirmation showing the child model (`gpt-6.1-sol`), workspace and limits. Registry mutations bind the parent session/runtime/service identities and entry revisions; retained child attempts keep their stable task identity. The panel supports pause, explicit resume, objective/budget updates and clear, and retains completed/cleared goal history. Create/Edit provides automatic-response and no-progress limits. Blank fields inherit the parent's configured defaults (both unlimited by default); positive integers override the selected goal only. Clearing an override restores inheritance. Start/Resume confirms and installs the resolved policy in the child, without changing other goals or inheriting unrelated child settings. Token budgets are unlimited unless explicitly requested; the final request may exceed an explicit token budget. Existing tool permissions and model policies remain in force. Goal state persists in Pi; setup dialogs are invalidated on reload.

No raw chat-command injection is used for these controls. Requests and dialog responses bind session/runtime/service/operation identities and idempotency keys. Lost replies lock client mutations until refreshed state is reviewed. An uncertain cross-process goal delivery also retains a durable intent journal: affected-entry mutations and new child starts remain blocked until authoritative child/task ownership is reconciled; a refresh never silently retries or clears that journal. Unrelated paused metadata remains available. There is no automatic journal-repair operation in this version. The native iOS visual/gesture check remains a user-review step.

## BTW side conversations

The agent-bound **BTW** composer pill opens a native workspace panel. It adapts the candidate's side-thread engine through a separate private controller: model/context selection, streamed text, follow-ups, Stop, explicit deletion, and temporary reconnectable history. Main conversation state is untouched. **Copy answer** uses the native client clipboard for explicit paste; the public plugin SDK cannot directly edit the main draft.

Pi must have the `btw` extension from `pi-agent-extensions` loaded. Reloading Pi clears side history and cancels owned responses. Session/runtime/service identity and idempotency checks protect every mutation; uncertain delivery requires a fresh status review before another action. The default side model is separate from the main model, with no fallback. Native iOS verification is pending user review.

## Accounts header popover

Each Pi chat has a **Codex** composer pill targeting that exact chat, including background children. Its account choice governs that chat and inheriting descendants only; it never aliases the workspace's selected root chat. **Use Pi built-in login** creates an explicit local default choice; **Follow parent account** clears a child override. The server validates both agent and workspace identities before dispatch. Work and BTW registrations also include background chats without promoting them.

Work and btw share one installation-local, background-inclusive agent directory. Repeated contributions retain the same registrations; the last disposer releases them. Reconnect snapshots and older inventory pages reconcile before removing controls, and stale pages cannot undo newer renames or removals. Failed discovery retries without promoting any background session.

Composer ownership is explicit: `paseo-accounts` owns the Pi Codex account pill. The bridge retains account RPCs and its explicit chat-account contribution, but does not automatically register its chat account pill. The legacy workspace **Accounts** header button has been removed entirely, regardless of whether the separate accounts plugin is enabled or available. No `paseo-accounts` configuration lookup is needed for account UI registration.

Only the `openai-codex` provider has managed accounts. Every account-controls request names `providerId: "openai-codex"`; requests for any other provider are rejected. The built-in `openai` provider is plain Pi: no named accounts, session selection or usage from this plugin. Add named Codex accounts using Pi `/accounts`; credentials are never copied or entered in Paseo.

Account controls use a separate capability-authenticated private socket and descriptor, bound to agent, session, bridge runtime epoch, and account-service epoch. The read-only harness API is unchanged. Switch requests include a stable request ID and expected selection revision; uncertain outcomes are not automatically replayed, and require refreshing status before another action. Missing account-controls service is shown as unavailable.

Codex quota appears in Paseo's native context/usage cards as the **Codex** source, only for Pi sessions on an `openai-codex/` model. Sessions on `openai/` or any other model get no source from this plugin. The source reads the session's selected Codex login (named account or Pi built-in login), checks that its identity matches the runtime's `usage.accountKey`, and rechecks the selection around the quota request. Pending, mismatched or unavailable bindings fail closed; usage reads never switch or refresh credentials.

### Managed authentication files

The context quota reader supports direct private files and managed `auth.json` / `pi-accounts.json` link chains, including Home Manager links through `/nix/store` to the user's private credential file. User-owned links and root-owned immutable store links are supported; root-owned system directory links are allowed for platform paths. The agent directory must be absolute, free of dot segments, and a real user-owned directory; a trailing slash cannot disguise a directory symlink. Traversed directories must be root/user owned and not group/world writable (root-owned sticky temporary directories are permitted). Targets must be regular, user-owned, private files.

Resolution is bounded to 32 links, with a final no-follow/nonblocking open and a bounded 1 MiB read. Link/directory identities and link targets are rechecked before and after reading; the opened file's identity, permissions, size and modification metadata must remain stable. A changed/replaced chain fails closed. These are trusted-local defenses, not protection against hostile same-UID code: Node lacks a directory-fd `openat` walk. Account selection, descriptor epoch and account-key checks still run before/after access and quota requests. A local-file rejection, unavailable account service and changed selection get distinct sanitized explanations. There is no alternate-login fallback, refresh or account-switch operation.

## Native context/usage

Activity is no longer registered as a pill or panel. Completed-prompt history has no replacement in normal UI. Task progress stays in the native checklist and Work → Goals, not in another diagnostics dashboard. Existing observability data and terminal commands remain available.

The context-window details show **Prompt cache** through Paseo's native usage cards: last-request and session hit rates, cached/fresh input tokens, and cache-write tokens when applicable. These are details, not quota windows, and stay out of the global account list. Unknown hit rates are reported as unknown, not zero. Local cache reads do not call the provider, and a five-second sample locator avoids inheriting the quota source's five-minute report cache.

Requires Paseo 0.11.4 with the nix-config session-usage patch and Pi's `cache-hit-monitor` extension. Cache snapshots use the authenticated private read-only harness transport, bind the agent/session/runtime, validate output schemas, and reject stale results. No credentials, message content, tool arguments or tool output are exported.

The shared Nix Paseo package also maps successful `update_progress` version-5 results into native conversation task cards, including persisted-history replay. Paseo's task protocol has no blocked state, so blocked rows retain `completed: false` and an explicit “Blocked” label. Failed, running, malformed, and unsupported results retain ordinary tool rendering. This mapper needs the corresponding daemon package update; the iOS application uses its existing task-card renderer.

Native context usage refreshes while mounted; provider quota retains its own cache and native manual refresh. Context cards are delivered together in deterministic source/account order, so Codex stays above Prompt cache regardless of request completion timing. Plan labels and relative resets use native window rendering; duplicate app reset windows are omitted, and distinct app resets use native rows without exposing app percentages. There are no mutations, approvals or prompt dispatch from usage cards. Use Pi's `/stamp`, `/progress`, and `/cache-hit-monitor` commands for terminal settings/display. Live visual and identity confirmation remains a user-review step.

## Interactive foreground tasks

The **Jobs** section in **Work** stacks Foreground and Background active jobs, or shows `No active jobs`. A bottom `Completed` button switches to retained, non-active jobs. Category tabs, Close/Refresh buttons, the background-panel shortcut, and background snapshot timestamps are omitted; status refreshes automatically, and output refreshes only while its card is expanded. Jobs use the same compact name/status headers and disclosure affordance as Agents; expanding a header keeps the output and available actions inside that card without hiding sibling jobs. Background output is selectable and scroll-bounded, with an explicit Copy action. Merely refreshing status does not retrieve output or change its retention. It lists foreground helpers owned directly by the selected parent Pi session, streams their conversation, and supports explicit user prompts, individual permission/questionnaire answers, and Stop. Closing or dismissing the surface only hides it; it does not stop the helper. Unsent prompt drafts and questionnaire selections are retained client-side across close/reopen for that host, agent, parent session, and task.

Foreground control requires the `pi-agent-extensions` runtime to publish `__paeForegroundTasksV1` protocol 1. Control uses its own private socket and capability descriptor; it is not added to the read-only Jobs/Subagents transport or permission-mode operator. Requests bind the Paseo agent, parent session, bridge runtime epoch, service epoch, and task/worker epoch. Request IDs are stable across uncertain outcomes; nothing is automatically replayed or approved. Stale worker interactions are disabled. Background workers may start foreground helpers, but those helpers do not delegate, so the view is the parent's direct task list rather than a recursive tree. No per-helper tmux object, Paseo agent, workspace tab, or nested Modal is created for this UI.

## Read-only Jobs and Pi subagents

The Jobs and Agents views in **Work** are agent-bound, with compact active lists and a native Completed toggle. Worktrees provide an inventory and native workspace navigation directly from the Work tab. Data refreshes automatically while its view is mounted. Jobs and Agents show up to 50 direct session-owned records, not a recursive tree.

- Jobs: status, elapsed time, observation-only labels, and bounded output.
- Native subagents: status, attempt, bounded answer-only report, and **Open child chat** only when the backend verifies an exact live Paseo runtime match.
- Agents retain their existing rows and trace chevrons in verified parent–child order. Child rows have a shared right edge, with visual indentation capped at three levels; accessibility labels retain the actual level. Previous attempts remain inside the expanded current row, not separate peers. Readonly descent follows exact owner session/task/child/group/attempt/runtime matches through live PID-start-token-verified Paseo routes and revalidates source session/epoch. Each page has a 2.5-second overall request deadline; subtree traversal has a 1.2-second wall-clock/12-list-request budget, at most 8 descendant levels, 200 rows and 4 pages per child, plus a 300ms after-read validation budget. Socket requests use the remaining deadline, and exact owner/session/epoch/cursor requests are single-flight (never cached after completion). Traversal reuses one initial trusted registry snapshot and one final snapshot. The client additionally bounds the entire paginated inventory to 3.5 seconds and 10 continuation pages/2,000 rows, preserving already verified rows with a partial explanation on pagination deadline/limits; React Query shares the in-flight source inventory query rather than overlapping polling. Missing, stale, cyclic or over-budget relationships are omitted with a visible partial/unavailable explanation, not inferred from names or workspaces. An exited ancestor without a live verified route cannot expose further descendants; the UI explicitly discloses that historical ancestry is unavailable.
- Retained data is labeled as a snapshot, with its update time when known. Reloading or replacing the Pi session invalidates an old detail selection.
- No cancel, reap, resume, messaging, or notification-consumption actions are exposed. Job output does not mark a completion notification read.

Both the bridge and `pi-agent-extensions` must include the version-1 read-only harness API and be loaded in the Pi session. This read-only interface does not require permission-gate authority. Unsupported backends (including AgentSH-backed task snapshots in this first version) show an explanation rather than pretending their task list is empty. To inspect a child's local jobs, open that child's Pi chat and its Jobs view.

## Trust scope

The plugin is designed for the trusted-local Paseo model, including ordinary guard-only Pi sessions. The operator capability and descriptor remain in daemon-side plugin code and are never returned to the frontend. The descriptor is read from `~/.pi/paseo-bridge/operators/<sha256(agentId)>.json`; the private local socket receives the v1 `permission_gate_mode` protocol and binds requests/responses to agent, session, and runtime epoch. Filesystem owner/mode checks are defense in depth, not protection against malicious same-UID shell code in an unsafe Pi session. Do not treat this as a sandbox bypass or as protection from malicious same-user processes.

The plugin uses only Paseo host libraries at runtime and has no preparation/build step or added runtime dependencies. Pure wire, socket, UI-state, and lifecycle tests can be run with:

```sh
node --experimental-strip-types --test plugin/test/*.test.ts
```

Compile using the installed Paseo 0.10 host compiler (no package installation):

```sh
PASEO_PLUGIN_COMPILER=/path/to/paseo/packages/server/dist/server/server/plugins/compiler.js \
  node plugin/test/compile.mjs
PASEO_PLUGIN_COMPILER=/path/to/paseo/packages/server/dist/server/server/plugins/compiler.js \
  node --experimental-strip-types --test plugin/test/compiled-*.test.mjs
```

The tests verify closed-state task attention, explicit permission/questionnaire decisions, stale worker disabling, retained drafts/answers, close/reopen mutation locking, and private transport identity races. Compiled-bundle tests exercise the Paseo SDK plugin backend against the real private bridge socket. An opt-in integration test launches real `HeadlessForegroundManager` workers under Pi's RPC runtime and drives permission, questionnaire, fresh prompt, and Stop through that socket using a temporary deterministic provider (no model/network calls):

```sh
PAE_FOREGROUND_RUNTIME_TEST=1 \
PI_AGENT_EXTENSIONS_SOURCE=/path/to/pi-agent-extensions \
PI_TUI_TEST_PI=/nix/store/.../raw-pi/bin/pi \
PASEO_PLUGIN_COMPILER=/path/to/paseo/packages/server/dist/server/server/plugins/compiler.js \
  node --experimental-strip-types --test plugin/test/compiled-foreground-tasks-real-runtime.test.mjs
```

Set `PI_TUI_TEST_PI` to the raw immutable Pi executable, not an AgentSH/permission-gate wrapper. The test never inherits or reuses `PI_TUI_WORKER_LAUNCHER`; it explicitly binds the selected raw test Pi to the native `none` launch mode. The test creates no tmux panes, Paseo agents, workspaces, or persistent configuration. Its external runtime source is read-only.

Automated validation passes with Paseo 0.11.4. Mobile/desktop visual confirmation after installation remains pending. Full plugin TypeScript declaration checking is not yet configured (the installed server SDK omits frontend type dependencies). Bridge TypeScript checking is covered by the root `npm run typecheck`.
