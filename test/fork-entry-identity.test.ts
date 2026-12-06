import assert from "node:assert/strict";
import test from "node:test";
import { resolveForkEntryId } from "../extension/fork-entry-identity.js";

const user = (id: string) => ({
  type: "message",
  id,
  message: { role: "user", content: "question" },
});
const assistant = (id: string, responseId: string, callId?: string) => ({
  type: "message",
  id,
  message: {
    role: "assistant",
    responseId,
    content: callId ? [{ type: "toolCall", id: callId }] : [{ type: "text", text: "answer" }],
  },
});
const result = (id: string, callId: string) => ({
  type: "message",
  id,
  message: { role: "toolResult", toolCallId: callId, content: [] },
});

test("fork identity defaults to the live native branch leaf", () => {
  const branch = [
    user("user-entry"),
    assistant("answer-entry", "response-1"),
    {
      type: "custom",
      id: "live-leaf",
    },
  ];
  assert.equal(resolveForkEntryId(branch), "live-leaf");
  assert.equal(resolveForkEntryId([]), null);
});

test("fork identity maps exact user entry and assistant response IDs", () => {
  const branch = [user("user-entry"), assistant("answer-entry", "response-1")];
  assert.equal(resolveForkEntryId(branch, { messageId: "user-entry" }), "user-entry");
  assert.equal(resolveForkEntryId(branch, { messageId: "response-1" }), "answer-entry");
  assert.equal(resolveForkEntryId(branch, { messageId: "different text" }), null);
});

test("fork identity maps calls to latest tool result or assistant call", () => {
  const branch = [
    user("user-entry"),
    assistant("call-entry", "response-1", "call-1"),
    result("older-result", "call-1"),
    result("latest-result", "call-1"),
  ];
  assert.equal(resolveForkEntryId(branch, { callId: "call-1" }), "latest-result");
  assert.equal(resolveForkEntryId(branch.slice(0, 2), { callId: "call-1" }), "call-entry");
});

test("fork identity rejects malformed references and ignores unrelated tree entries", () => {
  const activeBranch = [user("active-user")];
  const unrelatedTreeEntry = assistant("inactive-answer", "inactive-response");
  assert.equal(resolveForkEntryId(activeBranch, { messageId: "inactive-response" }), null);
  assert.equal(resolveForkEntryId(activeBranch, { callId: "unknown-call" }), null);
  assert.equal(resolveForkEntryId(activeBranch, "active-user"), null);
  assert.equal(unrelatedTreeEntry.id, "inactive-answer");
});
