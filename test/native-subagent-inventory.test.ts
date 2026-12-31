import assert from "node:assert/strict";
import test from "node:test";
import { harnessAgentUpdateArgs } from "../extension/harness-parent.ts";
import {
  batchNativeBindings,
  reconcileNativeSubagentsOnce,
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

test("reconciles pagination, unchanged, reconnect, resume, reap, and task labeling", async () => {
  const parentArgs = harnessAgentUpdateArgs("agent-a", null, task.taskId, []);
  assert.ok(parentArgs.includes(`paseo.harness-task-id=${task.taskId}`));
  const pages: any[] = [];
  const listInputs: any[] = [];
  const sent: NativeBinding[][] = [];
  let failNextSend = true;
  const sourceCalls: string[] = [];
  let status: "running" | "completed" = "running";
  const service = {
    list: async (input: any) => {
      listInputs.push(input);
      return pages.shift();
    },
    sessionSource: async (identity: any) => {
      sourceCalls.push(identity.taskId);
      if (identity.taskId === "task-cancelled") throw new Error("manifest unavailable");
      return { ...identity, status, sessionFile: "/retained/session.jsonl" };
    },
  };
  const delivery = new Map<string, string>();
  const reconcile = (previousRevision?: string) =>
    reconcileNativeSubagentsOnce(
      "session-a",
      previousRevision,
      service,
      delivery,
      () => true,
      (batch) => {
        if (failNextSend) {
          failNextSend = false;
          throw new Error("send rejected");
        }
        sent.push(batch);
      },
      () => {},
    );

  const resumed = { ...task, childId: "child-b", runtimeId: "runtime-b", attempt: 2 };
  pages.push(
    { revision: "r1", items: [task], nextCursor: "50" },
    { revision: "r1", items: [resumed] },
  );
  await assert.rejects(reconcile(), /send rejected/);
  assert.equal(listInputs[1].cursor, "50");
  pages.push({ revision: "r1", items: [task, resumed] });
  assert.equal(await reconcile(), "r1");
  assert.equal(sent[0].length, 1);
  assert.deepEqual([sent[0][0].taskId, sent[0][0].attempt], [task.taskId, 2]);

  pages.push({ unchanged: true });
  await reconcile("r1");
  assert.equal(sent.length, 1);
  delivery.clear();
  pages.push({ revision: "r1", items: [task, resumed] });
  await reconcile();
  assert.equal(sent.length, 2);
  assert.equal(sent[1][0].attempt, 2);

  status = "completed";
  pages.push({ revision: "r2", items: [{ ...resumed, status: "completed" }] });
  await reconcile("r1");
  assert.equal(sent[2][0].status, "completed");
  const sourceCallsAfterStatusChange = sourceCalls.length;
  pages.push({ revision: "r3", items: [{ ...resumed, status: "completed" }] });
  await reconcile("r2");
  assert.equal(sourceCalls.length, sourceCallsAfterStatusChange);
  assert.equal(sent.length, 3);

  pages.push({
    revision: "r4",
    items: [{ ...task, taskId: "task-cancelled", status: "cancelled", reaped: true }],
  });
  await reconcile("r3");
  assert.deepEqual(
    [sent[3].length, sent[3][0].status, sent[3][0].sessionFile],
    [1, "cancelled", undefined],
  );
});

test("splits native batches at both wire limits", () => {
  assert.deepEqual(
    batchNativeBindings(Array.from({ length: 129 }, (_, i) => binding(i))).map((b) => b.length),
    [128, 1],
  );
  const large = Array.from({ length: 128 }, (_, i) => ({
    ...binding(i),
    taskId: `${"t".repeat(200)}${i}`,
    childId: "c".repeat(200),
    runtimeId: "r".repeat(200),
    agent: "a".repeat(256),
  }));
  const largeBatches = batchNativeBindings(large);
  assert.ok(largeBatches.length > 1);
  assert.ok(
    largeBatches.every(
      (batch) => JSON.stringify({ version: 2, bindings: batch }).length <= 48 * 1024,
    ),
  );
});
