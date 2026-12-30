import assert from "node:assert/strict";
import test from "node:test";
import {
  SubagentTaskProjection,
  projectSubagentMessages,
} from "../extension/subagent-task-projection.ts";

test("strips retired marker from live/history while preserving hidden-message projection", () => {
  const args = { agent: "worker", task: "inspect", _paseoWorkAgent: true };
  const start = { type: "tool_execution_start", toolName: "subagent", toolCallId: "call", args };
  assert.deepEqual(new SubagentTaskProjection().project(start), [
    { ...start, args: { agent: "worker", task: "inspect" } },
  ]);
  const history = [
    {
      role: "assistant",
      content: [{ type: "toolCall", id: "call", name: "subagent", arguments: args }],
    },
    { role: "custom", display: false, content: "internal" },
  ];
  assert.deepEqual(projectSubagentMessages(history), [
    {
      ...history[0],
      content: [
        {
          ...history[0].content[0],
          arguments: { agent: "worker", task: "inspect" },
        },
      ],
    },
  ]);
});
