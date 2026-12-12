import assert from "node:assert/strict";
import test from "node:test";
import { workflowStatusView, type WorkflowLastGood } from "../client/workflow-state.ts";

type Snapshot = { goal: string; completedGoals?: { id: string }[] };
const lastGood: WorkflowLastGood<Snapshot> = {
  sourceKey: JSON.stringify(["host", "agent-a", "workspace-a"]),
  binding: JSON.stringify(["session-a", "runtime-a", "service-a"]),
  value: { goal: "Keep the last successful goal" },
};

test("an initial workflow status error shows the unavailable message and stays locked", () => {
  assert.deepEqual(
    workflowStatusView({
      sourceKey: lastGood.sourceKey,
      binding: undefined,
      refreshFailed: true,
      pending: false,
      actionFailed: false,
    }),
    { value: undefined, showConnectionError: true, locked: true },
  );
});

test("a slow refresh keeps rendering the last-good Goals snapshot", () => {
  const view = workflowStatusView({
    sourceKey: lastGood.sourceKey,
    binding: lastGood.binding,
    lastGood,
    refreshFailed: false,
    pending: false,
    actionFailed: false,
  });
  assert.equal(view.value, lastGood.value);
  assert.equal(view.showConnectionError, false);
});

test("a failed refresh retains its last-good snapshot but locks actions without a connection error", () => {
  assert.deepEqual(
    workflowStatusView({
      sourceKey: lastGood.sourceKey,
      binding: lastGood.binding,
      lastGood,
      refreshFailed: true,
      pending: false,
      actionFailed: false,
    }),
    {
      value: lastGood.value,
      showConnectionError: false,
      locked: true,
    },
  );
});

test("the retained last-good snapshot preserves long completed-goal history", () => {
  const history = Array.from({ length: 75 }, (_, index) => ({ id: `goal-${index}` }));
  const manyGoals: WorkflowLastGood<Snapshot> = {
    ...lastGood,
    value: { goal: "Current goal", completedGoals: history },
  };
  const view = workflowStatusView({
    sourceKey: manyGoals.sourceKey,
    binding: manyGoals.binding,
    lastGood: manyGoals,
    refreshFailed: true,
    pending: false,
    actionFailed: false,
  });
  assert.equal(view.value?.completedGoals?.length, 75);
  assert.equal(view.value?.completedGoals?.[74].id, "goal-74");
});

test("source and session binding swaps never display another source's or session's Goals data", () => {
  assert.equal(
    workflowStatusView({
      sourceKey: JSON.stringify(["host", "agent-b", "workspace-b"]),
      binding: lastGood.binding,
      lastGood,
      refreshFailed: true,
      pending: false,
      actionFailed: false,
    }).value,
    undefined,
  );
  assert.equal(
    workflowStatusView({
      sourceKey: lastGood.sourceKey,
      binding: JSON.stringify(["session-b", "runtime-b", "service-b"]),
      lastGood,
      refreshFailed: false,
      pending: false,
      actionFailed: false,
    }).value,
    undefined,
  );
});
