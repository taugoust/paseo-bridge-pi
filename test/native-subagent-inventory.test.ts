import assert from "node:assert/strict";
import test from "node:test";
import { harnessAgentUpdateArgs } from "../extension/harness-parent.ts";
import {
  batchNativeBindings,
  NativeSubagentDelivery,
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
  assert.ok(
    harnessAgentUpdateArgs("agent-a", null, task.taskId, []).includes(
      `paseo.harness-task-id=${task.taskId}`,
    ),
  );
  const pages: any[] = [];
  const listInputs: any[] = [];
  const sent: NativeBinding[][] = [];
  const errors: string[] = [];
  let failNextSend = true;
  let status: "running" | "completed" = "running";
  const service = {
    list: async (input: any) => {
      listInputs.push(input);
      return pages.shift();
    },
    sessionSource: async (identity: any) => {
      if (identity.taskId === "task-error") throw new Error("manifest unavailable");
      return { ...identity, status, sessionFile: "/retained/session.jsonl" };
    },
  };
  const delivery = new NativeSubagentDelivery();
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
      (error, taskId) => errors.push(`${taskId}: ${String(error)}`),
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
  delivery.reset();
  pages.push({ revision: "r1", items: [task, resumed] });
  await reconcile();
  assert.equal(sent.length, 2);
  assert.equal(sent[1][0].attempt, 2);

  status = "completed";
  pages.push({ revision: "r2", items: [{ ...resumed, status: "completed" }] });
  await reconcile("r1");
  assert.equal(sent[2][0].status, "completed");

  status = "running";
  pages.push({ revision: "r3", items: [{ ...task, taskId: "task-error" }] });
  await reconcile("r2");
  assert.equal(sent[3][0].sessionFile, undefined);
  assert.equal(errors.length, 1);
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
