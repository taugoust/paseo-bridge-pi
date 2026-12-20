import test from "node:test";
import assert from "node:assert/strict";
import { readSubagents } from "../client/subagent-pages.ts";
const row = (taskId: string) => ({
  taskId,
  childId: `child-${taskId}`,
  attempt: 1,
  runtimeId: `runtime-${taskId}`,
});
const first = {
  state: "available",
  sessionId: "session",
  items: [row("direct")],
  nextCursor: "next",
};
test("validated first-page rows are published before the next page resolves, then merged", async () => {
  let finish!: (page: typeof first) => void;
  const next = new Promise<typeof first>((resolve) => {
    finish = resolve;
  });
  const progress: any[] = [];
  let started!: () => void;
  const secondStarted = new Promise<void>((resolve) => {
    started = resolve;
  });
  const reading = readSubagents(
    async (cursor) => {
      if (!cursor) return first;
      started();
      return next;
    },
    3500,
    (page) => progress.push(page),
  );
  await secondStarted;
  assert.deepEqual(progress[0].items, first.items);
  assert.equal(progress[0].loadingMore, true);
  assert.equal(
    progress[0].rootPartial,
    true,
    "unfinished root inventories cannot claim exact hierarchy counts",
  );
  finish({ ...first, items: [row("later")], nextCursor: undefined! });
  const result = await reading;
  assert.deepEqual(
    result.items.map((row) => row.taskId),
    ["direct", "later"],
  );
  assert.equal(result.loadingMore, false);
  assert.equal(result.rootPartial, false);
});
test("whole inventory deadline preserves loaded rows with visible partial explanation", async () => {
  const started = performance.now();
  const result = await readSubagents(
    async (cursor) => (cursor ? new Promise(() => {}) : first),
    25,
  );
  assert.ok(performance.now() - started < 250);
  assert.deepEqual(result.items, first.items);
  assert.equal(result.rootPartial, true);
  assert.equal(result.hierarchyPartial, true);
  assert.match(result.hierarchyMessage!, /Additional agent pages.*partial/);
});
test("healthy pages preserve later partial metadata and exact attempt identities", async () => {
  const result = await readSubagents(async (cursor) =>
    cursor
      ? {
          ...first,
          items: [row("child")],
          nextCursor: undefined,
          hierarchyPartial: true,
          hierarchyMessage: "Stale child omitted",
        }
      : first,
  );
  assert.equal(result.items.length, 2);
  assert.equal(result.rootPartial, false, "descendant gaps do not imply missing root pages");
  assert.equal(result.hierarchyPartial, true);
  assert.equal(result.hierarchyMessage, "Stale child omitted");
});
test("cycle limits are partial, changed ownership is not accepted as a partial snapshot", async () => {
  const result = await readSubagents(async () => first);
  assert.equal(result.items.length, 1);
  assert.equal(result.rootPartial, true);
  assert.equal(result.hierarchyPartial, true);
  await assert.rejects(
    readSubagents(async (cursor) => (cursor ? { ...first, sessionId: "changed" } : first)),
    /inventory changed/,
  );
});
