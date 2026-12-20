import test from "node:test";
import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import { readPrivateChildRuntimes } from "../server/child-runtime-registry.ts";
import { ReadBudget, readDescendants } from "../server/subagent-descendants.ts";
import { goalAgentEvidence, goalWorkerCount } from "../shared/goal-agent.ts";
const epoch = "00000000-0000-4000-8000-000000000001";
const source = {
  agentId: "root",
  workspaceId: "workspace",
  sessionId: "root-session",
  runtimeEpoch: epoch,
};
const task = (id: string) => ({
  taskId: id,
  childId: `child-${id}`,
  groupId: `group-${id}`,
  runtimeId: `runtime-${id}`,
  attempt: 1,
  status: "running",
  stale: false,
});
const parent = task("parent"),
  child = task("child");
const record = (row: any, owner: string, agentId: string) => ({
  ...row,
  managed: true,
  lifecycle: "active",
  parentSessionId: owner,
  agentId,
  workspaceId: "workspace",
  pid: 1,
  processStartToken: "live",
});
const initial = [record(parent, "root-session", "a"), record(child, "a-session", "b")];
const page = { state: "available", sessionId: "root-session", stale: false, items: [parent] };
function setup() {
  let registryReads = 0,
    reads = 0;
  const deps = {
    descriptor: async (agentId: string) => ({
      version: 1,
      agentId,
      sessionId: `${agentId}-session`,
      runtimeEpoch: epoch,
      capability: "a".repeat(64),
      socketPath: "/private.sock",
    }),
    read: async (owner: any) => {
      reads++;
      return {
        state: "available",
        sessionId: owner.sessionId,
        stale: false,
        items: owner.agentId === "a" ? [child] : [],
      };
    },
    verify: async () => {},
    records: async () => {
      registryReads++;
      return initial;
    },
    token: () => "live",
  };
  return { deps, counts: () => ({ registryReads, reads }) };
}
test("expired registry snapshot budget stops before starting filesystem traversal", async () => {
  await assert.rejects(
    readPrivateChildRuntimes(() => {
      throw new Error("expired snapshot");
    }),
    /expired snapshot/,
  );
});
test("healthy tree keeps verified descendants and reuses initial plus one after-read registry snapshot", async () => {
  const { deps, counts } = setup();
  const result = await readDescendants(page, source, initial, deps);
  assert.deepEqual(
    result.items.map((r: any) => r.taskId),
    ["parent", "child"],
  );
  assert.equal(result.hierarchyPartial, false);
  assert.equal(counts().registryReads, 1);
  assert.equal(counts().reads, 2);
  assert.equal(
    result.hierarchyMessage,
    undefined,
    "healthy complete trees do not show an unavailable warning",
  );
});
test("long-lived owners keep exact live coordinator counts despite many exited unrelated agents", async () => {
  const { deps } = setup();
  const old = Array.from({ length: 35 }, (_, i) => ({
    ...task(`old-${i}`),
    status: "completed",
    runtimeId: null,
    subtreePartial: false,
  }));
  const workerRows = Array.from({ length: 3 }, (_, i) => task(`worker-${i}`));
  const records = [
    initial[0],
    ...workerRows.map((row, i) => record(row, "a-session", `worker-${i}`)),
  ];
  deps.read = async (owner) => ({
    state: "available",
    sessionId: owner.sessionId,
    stale: false,
    items: owner.agentId === "a" ? workerRows : [],
  });
  deps.records = async () => records;
  const result = await readDescendants({ ...page, items: [...old, parent] }, source, records, deps);
  assert.equal(result.hierarchyPartial, true);
  assert.equal(result.items.find((row) => row.childId === parent.childId).subtreePartial, false);
  assert.ok(
    result.items
      .filter((row) => row.runtimeId === null)
      .every((row) => row.subtreePartial === true),
    "producer coverage claims are discarded",
  );
  const ref = { ...parent, jobId: parent.groupId };
  assert.equal(goalWorkerCount(ref, source, result), 3);
  assert.equal(goalWorkerCount(ref, source, { ...result, rootPartial: true }), undefined);
  assert.equal(goalWorkerCount(ref, source, { ...result, stale: true }), undefined);
  assert.equal(goalWorkerCount({ ...ref, attempt: 9 }, source, result), undefined);
  assert.equal(
    goalWorkerCount(ref, source, {
      ...result,
      items: result.items.map((row) => ({ ...row, subtreePartial: undefined })),
    }),
    undefined,
    "older or untraversed inventories cannot claim zero",
  );
  // The detail pane uses a separate root-only list. An exact native reference
  // still resolves among historical siblings without needing descendant reads.
  const rootOnly = result.items.filter((row) => !row.parentKey);
  assert.equal(goalAgentEvidence(ref, source, rootOnly, true)?.childId, parent.childId);
  assert.equal(goalAgentEvidence({ ...ref, jobId: "wrong-job" }, source, rootOnly, true), null);
  assert.equal(goalAgentEvidence(ref, source, rootOnly, false), null);
});
test("only a coordinator's own failed subtree makes its count unknown", async () => {
  const { deps } = setup();
  // The coordinator is verified, but one of its own worker inventories cannot be read.
  const result = await readDescendants(page, source, [initial[0]], {
    ...deps,
    records: async () => [initial[0]],
  });
  assert.equal(result.items[0].subtreePartial, true);
  assert.equal(goalWorkerCount({ ...parent, jobId: parent.groupId }, source, result), undefined);
  const zero = await readDescendants(page, source, [initial[0]], {
    ...deps,
    read: async (owner) => ({
      state: "available",
      sessionId: owner.sessionId,
      stale: false,
      items: [],
    }),
    records: async () => [initial[0]],
  });
  assert.equal(goalWorkerCount({ ...parent, jobId: parent.groupId }, source, zero), 0);
});
test("slow valid edge verification across many coordinators keeps the nested tree", async () => {
  const { deps } = setup();
  const rows = Array.from({ length: 5 }, (_, i) => task(`coordinator-${i}`));
  const records = [
    initial[0],
    ...rows.map((row, i) => record(row, "a-session", `coordinator-${i}`)),
  ];
  deps.read = async (owner) => ({
    state: "available",
    sessionId: owner.sessionId,
    stale: false,
    items: owner.agentId === "a" ? rows : [],
  });
  deps.records = async () => records;
  deps.verify = async () => new Promise((resolve) => setTimeout(resolve, 100));
  const result = await readDescendants(page, source, records, deps);
  assert.deepEqual(
    result.items.map((row: any) => row.taskId),
    [parent.taskId, ...rows.map((row) => row.taskId)],
  );
  assert.ok(result.items.slice(1).every((row: any) => row.parentKey));
  assert.equal(result.hierarchyPartial, false);
});
test("after-read ownership failure marks ancestors but not a verified sibling coordinator partial", async () => {
  const { deps } = setup();
  const sibling = task("sibling"),
    records = [...initial, record(sibling, source.sessionId, "sibling")];
  deps.records = async () => records.filter((row) => row.agentId !== "b");
  const result = await readDescendants(
    { ...page, items: [parent, sibling] },
    source,
    records,
    deps,
  );
  assert.equal(result.items.find((row) => row.childId === parent.childId).subtreePartial, true);
  assert.equal(result.items.find((row) => row.childId === sibling.childId).subtreePartial, false);
  assert.equal(goalWorkerCount({ ...sibling, jobId: sibling.groupId }, source, result), 0);
});
test("slow endpoint deadline returns bounded direct inventory and honest partial explanation", async () => {
  const { deps } = setup();
  deps.read = async () => new Promise(() => {});
  const start = performance.now();
  const result = await readDescendants(page, source, initial, deps, new ReadBudget(25, 12));
  assert.ok(performance.now() - start < 250);
  assert.deepEqual(
    result.items.map((r: any) => r.taskId),
    ["parent"],
  );
  assert.equal(result.hierarchyPartial, true);
  assert.match(result.hierarchyMessage, /unavailable|budget/);
});
test("a failed final records read reports partial and returns only direct rows", async () => {
  const { deps } = setup();
  deps.records = async () => {
    throw new Error("registry unavailable");
  };
  const result = await readDescendants(page, source, initial, deps);
  assert.deepEqual(
    result.items.map((row: any) => row.taskId),
    [parent.taskId],
  );
  assert.equal(result.hierarchyPartial, true);
  assert.equal(result.items[0].subtreePartial, true);
});
test("slow after-read verification is bounded and strips unchecked route hints", async () => {
  const { deps } = setup();
  deps.records = async () => new Promise(() => {});
  const started = performance.now();
  const result = await readDescendants(
    { ...page, items: [{ ...parent, paseoAgentId: "must-remove" }] },
    source,
    initial,
    deps,
  );
  assert.ok(performance.now() - started < 1500);
  assert.equal(result.items.length, 1);
  assert.equal(result.items[0].paseoAgentId, undefined);
  assert.equal(result.items[0].subtreePartial, true);
  assert.equal(result.hierarchyPartial, true);
  assert.match(result.hierarchyMessage, /verification exceeded its read budget/);
});
test("request exhaustion preserves direct and already verified rows with partial explanation", async () => {
  const { deps, counts } = setup();
  const result = await readDescendants(page, source, initial, deps, new ReadBudget(100, 1));
  assert.equal(counts().reads, 1);
  assert.equal(result.items[0].taskId, "parent");
  assert.equal(result.hierarchyPartial, true);
});
test("stale after-read ownership removes subtree with explanation, never guesses historical links", async () => {
  const { deps } = setup();
  deps.records = async () => initial.map((r) => ({ ...r, processStartToken: "stale" }));
  const result = await readDescendants(page, source, initial, deps);
  assert.deepEqual(
    result.items.map((r: any) => r.taskId),
    ["parent"],
  );
  assert.equal(result.hierarchyPartial, true);
  assert.match(result.hierarchyMessage, /stale evidence/);
});
test("stale source epoch drops subtree even with live process ownership", async () => {
  const { deps } = setup();
  deps.verify = async () => {
    throw new Error("epoch changed");
  };
  const result = await readDescendants(page, source, initial, deps);
  assert.equal(result.items.length, 1);
  assert.equal(result.hierarchyPartial, true);
});
test("cycle and missing/reaped ownership are explicitly partial and bounded", async () => {
  const { deps, counts } = setup();
  const cycle = [initial[0], record(child, "a-session", "root")];
  deps.records = async () => cycle;
  const result = await readDescendants(page, source, cycle, deps);
  assert.equal(counts().reads, 1);
  assert.equal(result.hierarchyPartial, true);
  const missing = await readDescendants(page, source, [], deps);
  assert.equal(missing.items.length, 1);
  assert.equal(missing.hierarchyPartial, true);
  assert.match(missing.hierarchyMessage, /Historical ancestry is not inferred/);
});
