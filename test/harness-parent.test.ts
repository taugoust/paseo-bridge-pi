import assert from "node:assert/strict";
import test from "node:test";
import { harnessParentAgentId } from "../extension/harness-parent.ts";

const parent = {
  lifecycle: "active",
  sessionFile: "/sessions/project/2026-01-01_parent-session.jsonl",
  agentId: "parent-paseo-agent",
};

test("finds the active direct parent Paseo agent from runtime registry records", () => {
  assert.equal(
    harnessParentAgentId(" parent-session ", [
      null,
      "invalid",
      {},
      { ...parent, lifecycle: "reaped", agentId: "reaped-agent" },
      { ...parent, sessionFile: "/sessions/parent-session/other-session.jsonl" },
      { ...parent, agentId: 123 },
      parent,
    ]),
    parent.agentId,
  );
});

test("a coordinator's worker is labelled with its direct parent, not the root chat", () => {
  const root = { ...parent, sessionFile: "/sessions/root-session.jsonl", agentId: "root-agent" };
  assert.equal(
    harnessParentAgentId("parent-session", [root, { ...parent, parentSessionId: "root-session" }]),
    parent.agentId,
  );
});

test("does not label roots or workers whose parent is absent", () => {
  for (const id of [undefined, "", "  ", "missing-session"])
    assert.equal(harnessParentAgentId(id, [parent]), null);
  assert.equal(harnessParentAgentId("parent-session", []), null);
});
