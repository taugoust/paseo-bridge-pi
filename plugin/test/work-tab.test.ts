import assert from "node:assert/strict";
import test from "node:test";
import { mostRecentWorkSource, orderWorkSources } from "../client/work-tab.ts";

test("Work sources use valid last activity ahead of missing or invalid timestamps", () => {
  const ordered = orderWorkSources([
    { id: "missing", lastActivityAt: undefined },
    { id: "invalid", lastActivityAt: "not-a-date" },
    { id: "older", lastActivityAt: "2026-01-01T00:00:00.000Z" },
    { id: "newer", lastActivityAt: "2026-02-01T00:00:00.000Z" },
  ]);
  assert.deepEqual(
    ordered.map((source) => source.id),
    ["newer", "older", "invalid", "missing"],
  );
});

test("saved Work source remains distinguishable when no activity timestamp is usable", () => {
  const sources = [
    { id: "b", lastActivityAt: undefined },
    { id: "a", lastActivityAt: "invalid" },
  ];
  assert.equal(mostRecentWorkSource(sources), undefined);
  assert.deepEqual(
    orderWorkSources(sources).map((source) => source.id),
    ["a", "b"],
  );
});

test("Work source ordering is deterministic when activity timestamps tie", () => {
  const ordered = orderWorkSources([
    { id: "b", lastActivityAt: "2026-01-01T00:00:00.000Z" },
    { id: "a", lastActivityAt: "2026-01-01T00:00:00.000Z" },
  ]);
  assert.deepEqual(
    ordered.map((source) => source.id),
    ["a", "b"],
  );
});
