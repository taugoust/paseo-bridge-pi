import assert from "node:assert/strict";
import test from "node:test";
import {
  batchNativeBindings,
  canonicalNativeBindings,
  NativeSubagentDelivery,
  type NativeBinding,
} from "../extension/native-subagent-inventory.ts";

const task = {
  taskId: "task-a",
  childId: "child-a",
  runtimeId: "runtime-a",
  attempt: 1,
  status: "running" as const,
  title: "Worker",
};
const binding = (i: number, task = "Worker"): NativeBinding => ({
  taskId: `task-${i}`,
  childId: `child-${i}`,
  runtimeId: `runtime-${i}`,
  attempt: 1,
  status: "running",
  agent: "Worker",
  task,
});

test("coalesces resumes, retains status on source failure, and delivers changes exactly once", async () => {
  const resumed = { ...task, childId: "child-b", runtimeId: "runtime-b", attempt: 2 };
  const [current] = await canonicalNativeBindings(
    [task, resumed],
    async (identity) => ({
      ...identity,
      status: "waiting",
      sessionFile: "/retained/session.jsonl",
    }),
    () => assert.fail("source should resolve"),
  );
  assert.equal(current.attempt, 2);
  assert.equal(current.status, "running");
  assert.equal(current.sessionFile, "/retained/session.jsonl");
  const errors: string[] = [];
  const [unavailable] = await canonicalNativeBindings(
    [task],
    async () => {
      throw new Error("manifest unavailable");
    },
    (error, taskId) => errors.push(`${taskId}: ${String(error)}`),
  );
  assert.equal(unavailable.status, "running");
  assert.equal(unavailable.sessionFile, undefined);
  assert.equal(errors.length, 1);

  const delivery = new NativeSubagentDelivery();
  assert.equal(delivery.changed([current]).length, 1);
  assert.equal(delivery.changed([current]).length, 1); // Failed send remains eligible.
  delivery.markSent([current]);
  assert.equal(delivery.changed([current]).length, 0);
  delivery.reset();
  assert.equal(delivery.changed([current]).length, 1);
  const reap = { ...current, status: "completed" as const };
  assert.equal(delivery.changed([reap]).length, 1);
  delivery.markSent([reap]);
  assert.equal(delivery.changed([reap]).length, 0);
});

test("normalizes text and omits an empty optional task", async () => {
  const taskText = ` \tline\twith\nnewline\u0000 ${"x".repeat(4100)}`;
  const [safe] = await canonicalNativeBindings(
    [{ ...task, title: taskText }],
    async () => ({ status: "running", title: ` \u0001${"A".repeat(300)}\u007f ` }),
    () => assert.fail("source should resolve"),
  );
  assert.equal(safe.agent, "A".repeat(256));
  assert.ok(safe.task!.length <= 4096);
  assert.match(safe.task!, /line\twith\nnewline/);
  assert.doesNotMatch(safe.task!, /\u0000/);
  const [empty] = await canonicalNativeBindings(
    [{ ...task, title: " \u0000 " }],
    async () => ({ status: "running", title: "\u0007 " }),
    () => assert.fail("source should resolve"),
  );
  assert.equal(empty.agent, "Worker");
  assert.equal(empty.task, undefined);
});

test("splits native batches at both wire limits", () => {
  assert.deepEqual(
    batchNativeBindings(Array.from({ length: 129 }, (_, i) => binding(i))).map((b) => b.length),
    [128, 1],
  );
  assert.deepEqual(
    batchNativeBindings([binding(1, "x".repeat(26 * 1024)), binding(2, "y".repeat(26 * 1024))]).map(
      (b) => b.length,
    ),
    [1, 1],
  );
});
