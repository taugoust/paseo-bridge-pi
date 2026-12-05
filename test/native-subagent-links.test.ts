import assert from "node:assert/strict";
import test from "node:test";
import {
  NativeSubagentLinks,
  NATIVE_SUBAGENTS_MARKER,
  type NativeSessionSource,
} from "../extension/native-subagent-links.ts";

const taskId = `subagent-task-${"a".repeat(24)}`;
const childId = `subagent-child-${"b".repeat(24)}`;
const source: NativeSessionSource = {
  taskId,
  childId,
  groupId: `subagent-job-${"c".repeat(24)}`,
  attempt: 1,
  runtimeId: "owned-runtime",
  status: "completed",
  sessionFile: "/private/owned/session.jsonl",
};
const args = { task: "inspect", agent: "scout" };
const result = {
  content: [{ type: "text", text: "done" }],
  details: {
    task_id: taskId,
    child_id: childId,
    attempt: 1,
    task: "inspect",
    mode: "single",
    results: [{ agent: "scout", success: true }],
  },
};
const history = () => [
  {
    role: "assistant",
    content: [
      { type: "toolCall", id: "old-call::paseo-child::0", name: "subagent", arguments: args },
    ],
  },
  {
    role: "toolResult",
    toolCallId: "old-call::paseo-child::0",
    toolName: "subagent",
    ...structuredClone(result),
  },
];
const decode = (s: string) => JSON.parse(s.slice(NATIVE_SUBAGENTS_MARKER.length));

test("reconciles historical records with authoritative native status and retained source", async () => {
  const links = new NativeSubagentLinks();
  links.seed(history());
  const [message] = await links.notifications(async (input) => {
    assert.deepEqual(input, { taskId, childId, attempt: 1 });
    return { ...source, operatorCapability: "private" } as any;
  });
  const b = decode(message).bindings[0];
  assert.equal(b.id, "old-call::paseo-child::0");
  assert.equal(b.status, "completed");
  assert.equal(b.sessionFile, source.sessionFile);
  assert.equal(b.runtimeId, source.runtimeId);
  assert.equal("operatorCapability" in b, false);
  assert.deepEqual(await links.notifications(async () => source), []);
  links.resetDelivery();
  assert.equal((await links.notifications(async () => source)).length, 1);
  links.clear();
  assert.deepEqual(await links.notifications(async () => source), []);
});

test("native notification captions use exact canonical names and follow renames without identity changes", async () => {
  let now = 0;
  const links = new NativeSubagentLinks(() => now);
  links.seed(history());
  const [initial] = await links.notifications(async () => ({
    ...source,
    title: "Four Word Child Name",
  }));
  const first = decode(initial).bindings[0];
  assert.equal(first.task, "Four Word Child Name");
  now += 1100;
  const [renamed] = await links.notifications(async () => ({ ...source, title: "Renamed Child" }));
  const next = decode(renamed).bindings[0];
  assert.equal(next.task, "Renamed Child");
  assert.equal(next.taskId, first.taskId);
  assert.equal(next.childId, first.childId);
  assert.equal(next.runtimeId, first.runtimeId);
  now += 1100;
  const [invalid] = await links.notifications(async () => ({
    ...source,
    title: "one two three four five",
  }));
  assert.equal(
    decode(invalid).bindings[0].task,
    args.task,
    "legacy/untrusted title falls back without rewriting history",
  );
});

test("publishes completed status without transcript, then attaches the later validated transcript", async () => {
  let now = 0;
  const links = new NativeSubagentLinks(() => now);
  links.seed(history());
  const statusOnly = { ...source, sessionFile: undefined };
  const [first] = await links.notifications(async () => statusOnly);
  const initial = decode(first).bindings[0];
  assert.equal(initial.status, "completed");
  assert.equal("sessionFile" in initial, false);
  assert.deepEqual(
    await links.notifications(async () => ({ ...source, sessionFile: "/arbitrary/path" })),
    [],
    "refresh respects retry backoff",
  );
  now += 11000;
  const [recovered] = await links.notifications(async () => source);
  assert.equal(decode(recovered).bindings[0].sessionFile, source.sessionFile);
});

test("explicit reap filters only the exact owner/task/child/attempt/runtime binding", async () => {
  const links = new NativeSubagentLinks();
  links.seed(history());
  links.reap({ taskId, childId, attempt: 1, runtimeId: "owned-runtime" });
  const [reaped] = await links.notifications(async () => source);
  assert.equal(decode(reaped!).bindings[0].hidden, true);
  assert.equal(
    decode(reaped!).bindings[0].status,
    "completed",
    "reap is visibility, not execution status",
  );
  const retained = await links.enrichHistory(history(), async () => source);
  assert.equal(
    (retained[1] as any).details.results[0].sessionFile,
    source.sessionFile,
    "reaping does not mutate retained history or block direct history enrichment",
  );
  const wrongWorkerLinks = new NativeSubagentLinks();
  wrongWorkerLinks.seed(history());
  wrongWorkerLinks.reap({ taskId, childId, attempt: 1, runtimeId: "different-runtime" });
  assert.equal(
    (await wrongWorkerLinks.notifications(async () => source)).length,
    1,
    "another worker runtime is not hidden by this reap marker",
  );
  const wrongAttemptLinks = new NativeSubagentLinks();
  wrongAttemptLinks.seed(history());
  wrongAttemptLinks.reap({ taskId, childId, attempt: 2, runtimeId: "owned-runtime" });
  assert.equal(
    (await wrongAttemptLinks.notifications(async () => source)).length,
    1,
    "another attempt is not hidden by this reap marker",
  );
});

test("enriches daemon history without modifying model-visible messages", async () => {
  const links = new NativeSubagentLinks();
  const messages = history();
  const enriched = await links.enrichHistory(messages, async () => source);
  assert.equal((enriched[1] as any).details.results[0].sessionFile, source.sessionFile);
  assert.equal("sessionFile" in (messages[1] as any).details.results[0], false);
});

for (const bad of [
  { childId: `subagent-child-${"d".repeat(24)}` },
  { taskId: `subagent-task-${"d".repeat(24)}` },
  { attempt: 2 },
  { sessionFile: "relative/session.jsonl" },
  { status: "reaped" },
  { runtimeId: 3 },
])
  test(`rejects an invalid or mismatched source: ${JSON.stringify(bad)}`, async () => {
    const links = new NativeSubagentLinks();
    links.seed(history());
    assert.deepEqual(await links.notifications(async () => ({ ...source, ...bad }) as any), []);
  });

test("does not guess paths or bind lifecycle calls, missing IDs, or foreign source failures", async () => {
  const links = new NativeSubagentLinks();
  links.seed([
    {
      role: "assistant",
      content: [
        {
          type: "toolCall",
          id: "lifecycle",
          name: "subagent",
          arguments: { ...args, operation: "result" },
        },
      ],
    },
    { role: "toolResult", toolName: "subagent", toolCallId: "lifecycle", ...result },
  ]);
  let calls = 0;
  assert.deepEqual(
    await links.notifications(async () => {
      calls++;
      return source;
    }),
    [],
  );
  assert.equal(calls, 0);
  links.seed(history());
  assert.deepEqual(
    await links.notifications(async () => {
      throw Error("wrong owner");
    }),
    [],
  );
});

test("live foreground and single-child background sources use their existing stable IDs", async () => {
  for (const background of [false, true]) {
    const links = new NativeSubagentLinks();
    links.observe({
      type: "tool_execution_start",
      toolName: "subagent",
      toolCallId: "existing",
      args: { ...args, background },
    });
    links.observe({
      type: "tool_execution_end",
      toolName: "subagent",
      toolCallId: "existing",
      result: background
        ? {
            details: {
              tui_subagent: true,
              group: { children: [{ task_id: taskId, child_id: childId, attempt: 1 }] },
            },
          }
        : result,
    });
    assert.equal(
      decode((await links.notifications(async () => source))[0]).bindings[0].id,
      "existing",
    );
  }
});

test("notification batches remain bounded and do not reject ordinary multiline task descriptions", async () => {
  const links = new NativeSubagentLinks();
  for (let i = 0; i < 150; i++) {
    const id = `call-${i}`;
    links.observe({
      type: "tool_execution_start",
      toolName: "subagent",
      toolCallId: id,
      args: { agent: "scout", task: "\ninspect\n" },
    });
    links.observe({ type: "tool_execution_end", toolName: "subagent", toolCallId: id, result });
  }
  const messages = await links.notifications(async () => source);
  assert(messages.length >= 2);
  assert.equal(messages.flatMap((m) => decode(m).bindings).length, 150);
  for (const message of messages) {
    assert(Buffer.byteLength(message) < 49 * 1024);
    assert(decode(message).bindings.length <= 128);
    assert(decode(message).bindings.every((b: any) => b.task === "inspect"));
  }
});

test("a connection/owner epoch change discards in-flight reconciliation and allows fresh delivery", async () => {
  const links = new NativeSubagentLinks();
  links.seed(history());
  let release!: (s: NativeSessionSource) => void;
  const pending = links.notifications(
    () =>
      new Promise((resolve) => {
        release = resolve;
      }),
  );
  links.resetDelivery();
  release(source);
  assert.deepEqual(await pending, []);
  assert.equal((await links.notifications(async () => source)).length, 1);
});

test("reconnect reconciliation waits for an obsolete in-flight publication and retries", async () => {
  const links = new NativeSubagentLinks();
  links.seed(history());
  let release!: (s: NativeSessionSource) => void;
  const previousConnection = links.notifications(
    () =>
      new Promise((resolve) => {
        release = resolve;
      }),
  );
  await Promise.resolve();
  links.resetDelivery();
  const reconnected = links.notifications(async () => source);
  release(source);
  assert.deepEqual(await previousConnection, [], "old connection epoch must not publish");
  const [message] = await reconnected;
  assert.equal(
    decode(message).bindings[0].status,
    "completed",
    "new connection must replay authoritative state",
  );
});

test("source lookup recovers after prolonged unavailability without a reload", async () => {
  let now = 0;
  const links = new NativeSubagentLinks(() => now);
  links.seed(history());
  for (let i = 0; i < 20; i++) {
    assert.deepEqual(
      await links.notifications(async () => {
        throw Error("manifest not ready");
      }),
      [],
    );
    now += 11000;
  }
  assert.equal((await links.notifications(async () => source)).length, 1);
});

test("history revalidates a previously cached source rather than blindly reusing its path", async () => {
  const links = new NativeSubagentLinks();
  links.seed(history());
  await links.notifications(async () => source);
  const output = await links.enrichHistory(history(), async () => {
    throw Error("source no longer owned");
  });
  assert.equal("sessionFile" in (output[1] as any).details.results[0], false);
});
