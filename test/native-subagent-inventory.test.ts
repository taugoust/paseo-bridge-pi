import assert from "node:assert/strict";
import test from "node:test";
import {
  batchNativeBindings,
  canonicalNativeBindings,
  createSerializedRefresh,
  nativeRevisionCanCommit,
  HARNESS_SUBAGENTS_PREFIX,
  NativeSubagentDelivery,
  serializeNativeBindings,
} from "../extension/native-subagent-inventory.ts";

const row = (attempt: number, taskId = "task-a") => ({
  taskId,
  childId: `child-${attempt}`,
  groupId: "group",
  runtimeId: `runtime-${attempt}`,
  attempt,
  status: "completed",
  title: `Worker ${attempt}`,
});

test("coalesces task history and rejects stale source while retaining the current transcript", async () => {
  const rows = [row(1), row(2), row(1, "task-b")];
  const bindings = await canonicalNativeBindings(rows, async (id) => ({
    ...id,
    groupId: "group",
    status: "completed",
    sessionFile: "/retained/current.jsonl",
  }));
  assert.deepEqual(
    bindings.map(({ taskId, childId, attempt }) => [taskId, childId, attempt]),
    [
      ["task-a", "child-2", 2],
      ["task-b", "child-1", 1],
    ],
  );
  assert.equal(bindings[0].sessionFile, "/retained/current.jsonl");
  assert.deepEqual(
    await canonicalNativeBindings(rows, async (id) => ({
      ...id,
      groupId: "group",
      runtimeId: "stale",
    })),
    [],
  );
});

test("V2 wire batches and delivers one stable task row across reconnect, resume and reap", () => {
  const item = (index: number) => ({
    taskId: `subagent-task-${String(index).padStart(24, "0")}`,
    childId: `subagent-child-${String(index).padStart(24, "0")}`,
    attempt: 1,
    runtimeId: null,
    status: "running",
    agent: "Worker",
    task: "Inspect",
    sessionFile: "/retained/session.jsonl",
  });
  const batches = batchNativeBindings(Array.from({ length: 130 }, (_, i) => item(i)));
  assert.equal(batches.length, 2);
  assert.ok(batches.every((batch) => batch.length <= 128));
  assert.ok(
    batches.every(
      (batch) => Buffer.byteLength(JSON.stringify({ version: 2, bindings: batch })) <= 48 * 1024,
    ),
  );
  const message = serializeNativeBindings([item(0)]);
  assert.equal(message.startsWith(HARNESS_SUBAGENTS_PREFIX), true);
  assert.equal(JSON.parse(message.slice(HARNESS_SUBAGENTS_PREFIX.length)).version, 2);

  const delivery = new NativeSubagentDelivery();
  assert.deepEqual(delivery.changed([item(0)]), [item(0)]);
  assert.deepEqual(delivery.changed([item(0)]), []);
  delivery.reset();
  assert.equal(delivery.changed([item(0)]).length, 1);
  const resumed = { ...item(0), childId: "next", attempt: 2 };
  assert.equal(delivery.changed([resumed]).length, 1);
  const terminal = { ...resumed, status: "completed" };
  assert.deepEqual(delivery.changed([terminal]), [terminal]);
  assert.deepEqual(delivery.changed([terminal]), []);
});

test("retries an unchanged inventory until its exact transcript is ready", async () => {
  const rows = [row(1)];
  const statusOnly = await canonicalNativeBindings(rows, async (id) => ({
    ...id,
    groupId: "group",
    status: "running",
  }));
  assert.equal(nativeRevisionCanCommit(rows, statusOnly), false);
  const ready = await canonicalNativeBindings(rows, async (id) => ({
    ...id,
    groupId: "group",
    status: "running",
    sessionFile: "/retained/ready.jsonl",
  }));
  assert.equal(nativeRevisionCanCommit(rows, ready), true);
});

test("serialized refresh reruns after an in-flight inventory read", async () => {
  let release!: () => void;
  let calls = 0;
  const refresh = createSerializedRefresh(async () => {
    calls++;
    if (calls === 1) await new Promise<void>((resolve) => (release = resolve));
  });
  const first = refresh();
  const second = refresh();
  assert.equal(calls, 1);
  release();
  await Promise.all([first, second]);
  assert.equal(calls, 2);
});
