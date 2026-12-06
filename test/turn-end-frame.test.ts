import assert from "node:assert/strict";
import test from "node:test";
import { turnEndFrame } from "../extension/turn-end-frame.ts";

test("turn_end frames stay small when the model context is large", () => {
  const message = { role: "user", content: "x".repeat(10_000) };
  const event = {
    type: "turn_end",
    turnIndex: 3,
    message,
    toolResults: [],
    context: { messages: Array(500).fill(message), systemPrompt: "s", tools: [] },
    entries: Array(500).fill({ type: "message", message }),
  };
  const frame = turnEndFrame(event);
  assert.equal(frame.type, "turn_end");
  assert.ok(JSON.stringify(frame).length < 1_000);
});
