import assert from "node:assert/strict";
import test from "node:test";
import { harnessTaskLabels } from "../extension/harness-parent.ts";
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
const binding = (i: number): NativeBinding => ({
  taskId: `task-${i}`,
  childId: `child-${i}`,
  runtimeId: `runtime-${i}`,
  attempt: 1,
  status: "running",
  agent: "Worker",
});

test("reconciles task identity, reconnect, resume, reap, and source failure", async () => {
  assert.deepEqual(harnessTaskLabels(task.taskId), [`paseo.harness-task-id=${task.taskId}`]);
  const delivery = new NativeSubagentDelivery();
  const source = async (identity: {
    taskId: string;
    childId: string;
    attempt: number;
    runtimeId: string | null;
  }) => ({
    ...identity,
    status: "running" as const,
    sessionFile: "/retained/session.jsonl",
  });
  const [first] = await canonicalNativeBindings([task], source, () =>
    assert.fail("source should resolve"),
  );
  assert.deepEqual(delivery.changed([first]), [first]);
  assert.deepEqual(delivery.changed([first]), [first]); // Failed send remains eligible.
  delivery.markSent([first]);
  assert.deepEqual(delivery.changed([first]), []);
  delivery.reset();
  assert.deepEqual(delivery.changed([first]), [first]);
  const resumed = { ...task, childId: "child-b", runtimeId: "runtime-b", attempt: 2 };
  const [current] = await canonicalNativeBindings([task, resumed], source, () =>
    assert.fail("source should resolve"),
  );
  assert.equal(current.attempt, 2);
  assert.deepEqual(delivery.changed([current]), [current]);
  delivery.markSent([current]);
  const [reaped] = await canonicalNativeBindings(
    [{ ...resumed, status: "completed" }],
    async (identity) => ({
      ...identity,
      status: "completed",
      sessionFile: "/retained/session.jsonl",
    }),
    () => assert.fail("source should resolve"),
  );
  assert.deepEqual(delivery.changed([reaped]), [reaped]);
  delivery.markSent([reaped]);
  assert.deepEqual(delivery.changed([reaped]), []);
  let sourceErrorLogged = false;
  const [unavailable] = await canonicalNativeBindings(
    [task],
    async () => {
      throw new Error("manifest unavailable");
    },
    (error) => {
      sourceErrorLogged = error instanceof Error;
    },
  );
  assert.equal(sourceErrorLogged, true);
  assert.equal(unavailable.status, "running");
  assert.equal(unavailable.sessionFile, undefined);
});

test("splits native batches at both wire limits", () => {
  assert.deepEqual(
    batchNativeBindings(Array.from({ length: 129 }, (_, i) => binding(i))).map((b) => b.length),
    [128, 1],
  );
  const large = [
    { ...binding(1), agent: "x".repeat(26 * 1024) },
    { ...binding(2), agent: "y".repeat(26 * 1024) },
  ];
  assert.deepEqual(
    batchNativeBindings(large).map((b) => b.length),
    [1, 1],
  );
});
