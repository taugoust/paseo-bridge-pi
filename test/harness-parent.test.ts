import assert from "node:assert/strict";
import test from "node:test";
import { harnessAgentLabels, harnessParentAgentId } from "../extension/harness-parent.ts";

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

test("labels imported workers with stable task identity while preserving direct parent labels", () => {
  const taskId = `subagent-task-${"a".repeat(24)}`;
  assert.deepEqual(harnessAgentLabels("worker", "parent", taskId), [
    "paseo.parent-agent-id=parent",
    `paseo.harness-task-id=${taskId}`,
  ]);
  assert.deepEqual(harnessAgentLabels("worker", null, "invalid"), []);
});

test("does not label roots or workers whose parent is absent", () => {
  for (const id of [undefined, "", "  ", "missing-session"])
    assert.equal(harnessParentAgentId(id, [parent]), null);
  assert.equal(harnessParentAgentId("parent-session", []), null);
});

test("matches parents whose session file is not named after the session id", () => {
  const paseoCreated = {
    lifecycle: "active",
    sessionFile: "/home/u/.pi/paseo-bridge/sessions/1797280641412_7f4578ed.jsonl",
    agentId: "paseo-created-agent",
  };
  // Records written by this bridge carry the Pi session id.
  assert.equal(
    harnessParentAgentId("01a27646-session", [{ ...paseoCreated, sessionId: "01a27646-session" }]),
    paseoCreated.agentId,
  );
  // Older records fall back to the session file's header.
  const headers: Record<string, string> = { [paseoCreated.sessionFile]: "01a27646-session" };
  assert.equal(
    harnessParentAgentId("01a27646-session", [paseoCreated], (file) => headers[file] ?? null),
    paseoCreated.agentId,
  );
  // A record with a different recorded id is not read again.
  assert.equal(
    harnessParentAgentId(
      "01a27646-session",
      [{ ...paseoCreated, sessionId: "other" }],
      () => "01a27646-session",
    ),
    null,
  );
});
