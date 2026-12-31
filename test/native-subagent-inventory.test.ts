import assert from "node:assert/strict";
import test from "node:test";
import { harnessAgentUpdateArgs } from "../extension/harness-parent.ts";
import {
  batchNativeBindings,
  reconcileNativeSubagentsOnce,
  serializeNativeBindings,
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
    items: [{ ...task, taskId: "task-cancelled", status: "cancelled" }],
  });
  await reconcile("r3");
  assert.deepEqual(
    [sent[3].length, sent[3][0].status, sent[3][0].sessionFile],
    [1, "cancelled", undefined],
  );
});

test("never publishes reaped tasks and names each once per attachment", async () => {
  const pages: any[] = [];
  const sent: Array<{ bindings: NativeBinding[]; reaped: string[] }> = [];
  const sourceCalls: string[] = [];
  const service = {
    list: async () => pages.shift(),
    sessionSource: async (identity: any) => {
      sourceCalls.push(identity.taskId);
      return { ...identity, status: "running", sessionFile: `/retained/${identity.taskId}` };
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
      (bindings, reaped) => sent.push({ bindings, reaped }),
      () => {},
    );
  const summary = () =>
    sent
      .splice(0)
      .map(({ bindings, reaped }) => [bindings.map((b) => `${b.taskId}:${b.status}`), reaped]);
  const live = { ...task, taskId: "task-live" };
  const reaped = { ...task, taskId: "task-reaped", status: "completed" as const, reaped: true };
  const rescued = { ...task, taskId: "task-rescued", status: "completed" as const, reaped: true };
  const rescuedRetry = {
    ...rescued,
    childId: "child-r",
    attempt: 2,
    status: "running" as const,
    reaped: false,
  };
  const liveReaped = { ...live, status: "completed" as const, reaped: true };

  pages.push({
    revision: "r1",
    items: [live, reaped, rescued, { ...rescuedRetry, reaped: false }],
  });
  await reconcile();
  assert.deepEqual(summary(), [
    [["task-live:running", "task-rescued:running"], []],
    [[], ["task-reaped"]],
  ]);
  assert.deepEqual(sourceCalls, ["task-live", "task-rescued"]);
  assert.equal(
    serializeNativeBindings([], ["task-reaped"]),
    'PI_HARNESS_SUBAGENTS_V2:{"version":2,"bindings":[],"reaped":["task-reaped"]}',
  );
  assert.equal(serializeNativeBindings([]), 'PI_HARNESS_SUBAGENTS_V2:{"version":2,"bindings":[]}');

  // A published task that finished and was reaped between two reconciliations keeps its final
  // status, then is named once and never republished.
  pages.push({ revision: "r2", items: [liveReaped, reaped, rescued, rescuedRetry] });
  await reconcile("r1");
  pages.push({ revision: "r3", items: [liveReaped, reaped, rescued, rescuedRetry] });
  await reconcile("r2");
  assert.deepEqual(summary(), [
    [["task-live:completed"], []],
    [[], ["task-live"]],
  ]);
  assert.equal(sourceCalls.length, 2);

  // A new attachment starts with an empty delivery map and names every reaped task again,
  // because Paseo keeps rows across reconnects and daemon restarts.
  delivery.clear();
  pages.push({ revision: "r3", items: [liveReaped, reaped, rescued, rescuedRetry] });
  await reconcile();
  assert.deepEqual(summary(), [
    [["task-rescued:running"], []],
    [[], ["task-live", "task-reaped"]],
  ]);

  // Reaped names respect the per-message bound.
  delivery.clear();
  pages.push({
    revision: "r4",
    items: Array.from({ length: 129 }, (_, i) => ({ ...reaped, taskId: `task-${i}` })),
  });
  await reconcile();
  assert.deepEqual(
    summary().map(([bindings, names]) => [bindings.length, names.length]),
    [
      [0, 128],
      [0, 1],
    ],
  );
});

test("a reaped attempt never hides a live attempt of the same task", async () => {
  const sent: Array<{ bindings: NativeBinding[]; reaped: string[] }> = [];
  const reconcile = (items: any[]) =>
    reconcileNativeSubagentsOnce(
      "session-a",
      undefined,
      {
        list: async () => ({ revision: "r1", items }),
        sessionSource: async (identity: any) => ({
          ...identity,
          status: "running",
          sessionFile: `/retained/${identity.taskId}-${identity.attempt}`,
        }),
      },
      new Map(),
      () => true,
      (bindings, reaped) => sent.push({ bindings, reaped }),
      () => {},
    );
  const summary = () =>
    sent
      .splice(0)
      .map(({ bindings, reaped }) => [bindings.map((b) => `${b.taskId}:${b.attempt}`), reaped]);
  const done = { ...task, status: "completed" as const };
  // A newer reaped attempt, and a reaped attempt that reuses the live attempt's number.
  await reconcile([
    { ...done, attempt: 1 },
    { ...task, attempt: 2, reaped: false },
    { ...done, attempt: 3, reaped: true },
  ]);
  assert.deepEqual(summary(), [[["task-a:2"], []]]);
  await reconcile([
    { ...task, attempt: 2, reaped: false },
    { ...done, attempt: 2, reaped: true },
  ]);
  assert.deepEqual(summary(), [[["task-a:2"], []]]);
  // Once every attempt is reaped, the task is.
  await reconcile([
    { ...done, attempt: 1, reaped: true },
    { ...done, attempt: 2, reaped: true },
  ]);
  assert.deepEqual(summary(), [[[], ["task-a"]]]);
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
