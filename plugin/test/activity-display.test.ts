import test from "node:test";
import assert from "node:assert/strict";
import { progressSummary, prioritizeSteps, percent } from "../shared/activity-display.ts";
test("progress bars count completed steps only and prioritize active and blocked work", () => {
  const steps = [
    { text: "done", status: "completed" as const },
    { text: "waiting", status: "blocked" as const },
    { text: "next", status: "pending" as const },
    { text: "working", status: "in_progress" as const },
  ];
  assert.deepEqual(progressSummary(steps), {
    completed: 1,
    total: 4,
    blocked: 1,
    percent: 25,
  });
  assert.equal(progressSummary([]).percent, null);
  assert.deepEqual(
    prioritizeSteps(steps).map((x) => x.step.text),
    ["working", "waiting", "next", "done"],
  );
  assert.equal(steps[0].text, "done");
});
test("unknown meters stay unknown while malformed values cannot overflow the track", () => {
  assert.equal(percent(undefined), null);
  assert.equal(percent(null), null);
  assert.equal(percent(NaN), null);
  assert.equal(percent(0), 0);
  assert.equal(percent(-5), 0);
  assert.equal(percent(200), 100);
});
