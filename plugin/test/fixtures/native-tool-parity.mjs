// Inputs/results, never preformatted presentation. Shared by targeted compiler
// parity checks and real-app browser WS fixtures.
const text = (value) => ({ content: [{ type: "text", text: value }] });
const jobId = "job-2083c71f9e35e537555f2506";
const command =
  "cd /home/theo/.worktrees/paseo/web-plugin-surface-focus && node .dev/verify-accounts.cjs > .dev/repaired-browser.log 2>&1";
const jobName = "Ready repaired Accounts repeat proof";
const rawStart = `${jobId}  Running  0s  ${jobName}\ncwd: /home/theo/.worktrees/paseo/web-plugin-surface-focus\ncommand: ${command}\nStarted in a new tmux pane.`;
export const exactBackgroundStart = {
  name: "background_job",
  input: { action: "start", command, name: jobName },
  raw: rawStart,
  typed: {
    ...text(rawStart),
    details: {
      job_id: jobId,
      name: jobName,
      status: "running",
      action: "start",
      command,
      cwd: "/home/theo/.worktrees/paseo/web-plugin-surface-focus",
    },
  },
};
export const structuredToolNames = [
  "goal_manage",
  "background_job",
  "subagent",
  "update_progress",
  "questionnaire",
  "fetch",
  "notify_parent",
  "task_outcome",
  "sandbox_allow_path",
  "sandbox_allow_read_path",
  "sandbox_allow_domain",
  "sandbox_allow_unix_socket",
  "goal_complete",
  "goal_blocked",
  "goal_wait",
];
export function nativeToolParityCases(paseoNames = []) {
  const cases = [
    {
      id: "bash",
      family: "shell",
      name: "bash",
      input: { command: "printf hello" },
      output: text("hello"),
    },
    {
      id: "large-command",
      family: "shell",
      name: "bash",
      input: { command: "printf " + "safe ".repeat(900) },
      output: text("Large command remains a Shell"),
    },
    {
      id: "read-offset",
      family: "file-read",
      name: "read",
      input: { path: "/fixture/example.ts", offset: 41, limit: 2 },
      output: text("const first = 1;\nconst second = 2;\n"),
    },
    {
      id: "read-null-options",
      family: "file-read",
      name: "read",
      input: { path: "/fixture/example.ts", offset: null, limit: null },
      output: text("const value = 1;"),
    },
    {
      id: "write",
      family: "file-write",
      name: "write",
      input: { path: "/fixture/example.ts", content: "const value = 2;\n" },
      output: text("Wrote file"),
    },
    {
      id: "edit-fragments",
      family: "file-edit",
      name: "edit",
      input: {
        path: "/fixture/example.ts",
        edits: [{ oldText: "const value = 1;", newText: "const value = 2;" }],
      },
      output: text("Edit applied"),
    },
    {
      id: "diff",
      family: "file-diff",
      name: "edit",
      input: {
        path: "/fixture/example.ts",
        edits: [{ oldText: "const value = 1;", newText: "const value = 2;" }],
      },
      output: {
        ...text("Edit applied"),
        details: { diff: "@@ -41,1 +41,1 @@\n-const value = 1;\n+const value = 2;" },
      },
    },
    {
      id: "find",
      family: "search-files",
      name: "find",
      input: { pattern: "*.ts", path: "/fixture" },
      output: text("first.ts\nsecond.ts"),
    },
    {
      id: "grep",
      family: "search-content",
      name: "grep",
      input: { pattern: "value", path: "/fixture" },
      output: text("example.ts:41:const value = 1;"),
    },
    {
      id: "ls",
      family: "directory",
      name: "ls",
      input: { path: "/fixture" },
      output: text("example.ts\nREADME.md"),
    },
    {
      id: "web-search",
      family: "web-search",
      name: "web_search",
      input: { query: "canonical reuse" },
      output: text("Native search result"),
    },
    {
      id: "prose",
      family: "fetch",
      name: "fetch",
      input: { url: "https://example.test", method: "GET" },
      output: text("Readable fetched prose — same source result."),
    },
    {
      id: "bg-start-typed",
      family: "background-job",
      name: exactBackgroundStart.name,
      input: exactBackgroundStart.input,
      output: exactBackgroundStart.typed,
    },
    {
      id: "bg-failed-stderr",
      family: "background-error",
      name: "background_job",
      input: { action: "wait", job_id: jobId },
      output: {
        ...text("Combined stdout\nUseful independent stderr"),
        details: {
          job_id: jobId,
          name: jobName,
          status: "failed",
          action: "wait",
          exit_code: 2,
          streams: { available: true, stderr: "Useful independent stderr" },
        },
      },
      status: "failed",
    },
    {
      id: "bg-failed-code",
      family: "background-error",
      name: "background_job",
      input: { action: "status", job_id: jobId },
      output: {
        ...text("Original combined terminal log"),
        details: {
          job_id: jobId,
          name: jobName,
          status: "failed",
          action: "status",
          exit_code: 2,
          streams: { available: false },
        },
      },
      status: "failed",
    },
    {
      id: "bg-managed-pane",
      family: "background-job",
      name: "background_job",
      input: { action: "adopt", pane_id: "%1", name: "Managed pane" },
      output: {
        ...text("Managed existing tmux pane"),
        details: {
          job_id: jobId,
          name: "Managed pane",
          status: "running",
          action: "adopt",
          tracking_kind: "tmux-pane",
          observation_only: false,
        },
      },
    },
    {
      id: "bg-observed-process",
      family: "background-job",
      name: "background_job",
      input: { action: "adopt", pid: 123, name: "Observed process" },
      output: {
        ...text("Read-only observation"),
        details: {
          job_id: jobId,
          name: "Observed process",
          status: "running",
          action: "adopt",
          observation_only: true,
        },
      },
    },
    {
      id: "bg-start-raw",
      family: "legacy-raw",
      name: exactBackgroundStart.name,
      input: exactBackgroundStart.input,
      output: exactBackgroundStart.raw,
    },
    {
      id: "prompt",
      family: "subagent-control",
      name: "subagent",
      input: {
        operation: "prompt",
        child_id: "subagent-child-" + "2".repeat(24),
        message: "Review the actual output; do not send anything.",
      },
      output: { ...text("Instruction accepted"), details: { receipt: "accepted" } },
    },
    {
      id: "display-name",
      family: "subagent-status",
      name: "subagent",
      input: { operation: "status" },
      output: {
        ...text("Worker status"),
        details: {
          group: {
            job_id: "subagent-job-" + "1".repeat(24),
            status: "completed",
            children: [
              { displayName: "Readable Worker", name: "legacy-worker", status: "completed" },
            ],
          },
        },
      },
    },
    {
      id: "subagent-overview",
      family: "subagent-overview",
      name: "subagent",
      input: { operation: "tasks" },
      output: {
        ...text("Original diagnostic report"),
        details: {
          tasks: [
            {
              task_id: "stable-task",
              attempt: 1,
              title: "Stable task",
              execution: "completed",
              outcome: "partial",
            },
            {
              task_id: "stable-task",
              attempt: 2,
              title: "Stable task",
              execution: "completed",
              outcome: "delivered",
              accepted_delivery: true,
              verification: { status: "passed" },
            },
            {
              task_id: "follow-up",
              attempt: 1,
              title: "Follow-up task",
              execution: "completed",
              outcome: "checkpointed",
            },
            {
              task_id: "reported",
              attempt: 1,
              title: "Reported task",
              execution: "completed",
              outcome: "delivered",
            },
            { task_id: "running", attempt: 1, title: "Running task", execution: "running" },
            { task_id: "unknown", attempt: 1, title: "Unknown task" },
            {
              task_id: "cancelled-task",
              attempt: 1,
              title: "Cancelled task",
              execution: "cancelled",
            },
          ],
        },
      },
    },
    {
      id: "subagent-launch",
      family: "subagent-launch",
      name: "subagent",
      input: { agent: "worker", displayName: "Readable Worker", task: "Review the fixture" },
      output: {
        ...text("Worker launched"),
        details: {
          tui_subagent: true,
          operation: "start",
          background_subagent: true,
          group: {
            job_id: "subagent-job-" + "1".repeat(24),
            status: "running",
            children: [{ displayName: "Readable Worker", status: "running" }],
          },
        },
      },
    },
    {
      id: "goal-manage",
      family: "goal",
      name: "goal_manage",
      input: { action: "status" },
      output: {
        ...text("machine goal metadata"),
        details: {
          presentation: {
            version: 1,
            tool: "goal_manage",
            action: "status",
            objective: "Review complete native reuse",
          },
        },
      },
    },
    {
      id: "progress",
      family: "progress",
      name: "update_progress",
      input: { steps: [{ text: "Check real outputs", status: "in_progress" }] },
      output: null,
    },
    {
      id: "questionnaire",
      family: "questionnaire",
      name: "questionnaire",
      input: { questions: [{ id: "scope", prompt: "Choose scope" }] },
      output: {
        ...text("Answered"),
        details: {
          questions: [{ id: "scope", prompt: "Choose scope" }],
          answers: [{ id: "scope", label: "Current repository" }],
        },
      },
    },
    {
      id: "outcome",
      family: "task-outcome",
      name: "task_outcome",
      input: {
        version: 1,
        state: "partial",
        summary: "Review required",
        acceptance: [{ criterion: "Same input", status: "passed" }],
        remaining: ["Browser verification"],
        next_action: "Review screenshot",
      },
      output: {
        ...text("Recorded partial"),
        details: {
          task_outcome: {
            version: 1,
            state: "partial",
            summary: "Review required",
            acceptance: [{ criterion: "Same input", status: "passed" }],
            remaining: ["Browser verification"],
            next_action: "Review screenshot",
          },
        },
      },
    },
    {
      id: "notify",
      family: "notify-parent",
      name: "notify_parent",
      input: { message: "Useful finding" },
      output: text("Queued for the parent; no reply yet."),
    },
    {
      id: "paseo-fields",
      family: "paseo-catalog",
      name: "mcp__paseo__send_agent_prompt",
      input: { agentId: "fixture-agent", prompt: "Hello fixture" },
      output: text("Sent"),
    },
    {
      id: "unknown-fields",
      family: "unknown",
      name: "custom_tool",
      input: { enabled: true, itemCount: 2 },
      output: { status: "ready", items: ["one", "two"], note: "Canonical field values" },
    },
    {
      id: "literal-json",
      family: "literal",
      name: "custom_tool",
      input: { query: "literal JSON response" },
      output: text('{"content":[{"type":"text","text":"THIS MUST STAY JSON"}]}'),
    },
    {
      id: "failed",
      family: "error",
      name: "bash",
      input: { command: "false" },
      output: text("Permission denied by fixture policy"),
      status: "failed",
    },
    {
      id: "cancelled-execution",
      family: "cancel",
      name: "bash",
      input: { command: "interrupted command" },
      output: text("Cancelled by user before completion"),
      status: "failed",
      execution: "cancelled",
    },
    {
      id: "canceled",
      family: "cancel",
      name: "bash",
      input: { command: "long command" },
      output: text("Canceled by user"),
      status: "canceled",
    },
    {
      id: "running",
      family: "live-running",
      name: "bash",
      input: { command: "running command" },
      output: undefined,
      status: "running",
    },
    {
      id: "malformed-known",
      family: "validation-fallback",
      name: "read",
      input: { path: 42 },
      output: text("Bad arguments"),
    },
    {
      id: "namespaced-unknown",
      family: "unknown",
      name: "functions.read",
      input: { path: "/fixture/literal" },
      output: text("Not a native Read alias"),
    },
  ];
  for (const name of [
    "web_search",
    "websearch",
    "web_search_exa",
    "brave_web_search",
    "tavily_search",
    "mcp__search__web_search",
  ])
    cases.push({
      id: `web-alias-${name}`,
      family: "web-search",
      name,
      input: { query: "Canonical search" },
      output: {
        ...text("Search result context"),
        structuredContent: {
          query: "Canonical search",
          results: [
            {
              tool_use_id: "visible-search-group",
              content: [{ title: "Native search hit", url: "https://example.test/result" }],
            },
            "Native search annotation",
          ],
          durationSeconds: 0.25,
        },
      },
    });
  for (const input of [
    { q: "query alias" },
    { search_term: "term alias" },
    { queries: ["first query", "second query"] },
  ])
    cases.push({
      id: `web-query-${Object.keys(input)[0]}`,
      family: "web-search",
      name: "web_search",
      input,
      output: text("Search response"),
    });
  for (const name of ["web", "web.run"])
    cases.push({
      id: `web-batch-${name}`,
      family: "web-search",
      name,
      input: { search_query: [{ q: "first query" }, { q: "second query" }] },
      output: {
        ...text("Search response"),
        structuredContent: {
          results: [
            { title: "Flat search hit", url: "https://example.test/hit", snippet: "Human snippet" },
          ],
        },
      },
    });
  cases.push({
    id: "failed-goal",
    family: "error",
    name: "goal_manage",
    input: { action: "status" },
    output: { ...text("Goal permission denied"), isError: true },
    status: "failed",
  });
  cases.push({
    id: "failed-generic",
    family: "error",
    name: "custom_tool",
    input: { action: "probe" },
    output: {
      ...text("Preserve structured error diagnostics"),
      isError: true,
      details: { reason: "Useful failure" },
    },
    status: "failed",
  });
  for (const action of [
    "start",
    "status",
    "output",
    "wait",
    "list",
    "adopt",
    "signal",
    "cancel",
    "reap",
    "watch",
    "watches",
    "events",
    "ack",
    "unwatch",
  ])
    cases.push({
      id: `background-${action}`,
      family: "background-job",
      name: "background_job",
      input: { action, name: jobName, command },
      output: {
        ...text(`User-visible ${action} report`),
        details: {
          job_id: jobId,
          name: jobName,
          status: action === "cancel" ? "cancelled" : "running",
          action,
        },
      },
    });
  for (const operation of [
    "list",
    "status",
    "output",
    "result",
    "prompt",
    "resume",
    "tasks",
    "wait",
    "wait_group",
    "wait_any",
    "wait_all",
    "reap",
    "cancel",
    "promote",
    "idle_decision",
  ])
    cases.push({
      id: `subagent-${operation}`,
      family: "subagent-control",
      name: "subagent",
      input: {
        operation,
        message: "A child instruction",
        task_id: "subagent-task-" + "1".repeat(24),
        choice: "ignore",
      },
      output: { ...text(`User-visible ${operation} report`), details: { operation } },
    });
  for (const action of ["create", "update", "status", "pause", "resume", "clear"])
    cases.push({
      id: `goal-${action}`,
      family: "goal",
      name: "goal_manage",
      input: { action, objective: "Readable objective" },
      output: {
        ...text("Native goal report"),
        details: {
          presentation: {
            version: 1,
            tool: "goal_manage",
            action,
            objective: "Readable objective",
          },
        },
      },
    });
  for (const name of [
    "goal_complete",
    "goal_blocked",
    "goal_wait",
    "sandbox_allow_path",
    "sandbox_allow_read_path",
    "sandbox_allow_domain",
    "sandbox_allow_unix_socket",
  ])
    cases.push({
      id: name,
      family: name.startsWith("goal_") ? "goal" : "sandbox",
      name,
      input: {
        reason: "User-visible reason",
        evidence: "User-visible evidence",
        path: "/fixture/path",
        domain: "example.test",
      },
      output: text("User-visible tool report"),
    });
  const subscription = {
    agentId: "fixture-agent",
    serverId: "fixture-host",
    boundToParent: false,
    createdAt: "2026-12-19T10:00:00.000Z",
  };
  for (const [leaf, input, result] of [
    [
      "subscribe_agent",
      { agentId: subscription.agentId, serverId: subscription.serverId },
      {
        subscription,
        targetStatus: "idle",
        targetWaitingOn: 0,
        guidance: "Subscribed to future turns.",
      },
    ],
    [
      "unsubscribe_agent",
      { agentId: subscription.agentId, serverId: subscription.serverId },
      {
        unsubscribed: true,
        agentId: subscription.agentId,
        serverId: subscription.serverId,
      },
    ],
    ["list_agent_subscriptions", {}, { subscriptions: [subscription] }],
    [
      "create_agent",
      { initialPrompt: "Fixture", detached: true, subscribe: false },
      {
        agentId: subscription.agentId,
        status: "idle",
        detached: true,
        subscribed: false,
      },
    ],
  ]) {
    // Native Pi normalizes structured-only MCP replies to typed text content.
    cases.push({
      id: `subscriptions-${leaf}`,
      family: "paseo-catalog",
      name: `mcp__paseo__${leaf}`,
      input,
      output: { ...text(JSON.stringify(result)), structuredContent: result },
    });
  }
  for (const leaf of paseoNames)
    cases.push({
      id: `paseo-${leaf}`,
      family: "paseo-catalog",
      name: `mcp__paseo__${leaf}`,
      input: {
        agentId: "fixture-agent",
        workspaceId: "fixture-workspace",
        name: "Fixture",
        prompt: "Fixture prose",
        initialPrompt: "Fixture initial prose",
      },
      output: text("Native Paseo result"),
    });
  return cases;
}
