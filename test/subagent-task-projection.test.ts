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
  const hidden = { role: "custom", display: false, content: "internal" };
  const visible = { role: "custom", display: true, content: "question" };
  for (const type of ["message_start", "message_end"]) {
    assert.deepEqual(new SubagentTaskProjection().project({ type, message: hidden }), []);
    assert.deepEqual(new SubagentTaskProjection().project({ type, message: visible }), [
      { type, message: visible },
    ]);
  }
  const bash = {
    type: "tool_execution_start",
    toolCallId: "bash",
    toolName: "bash",
    args: { command: "true" },
  };
  assert.deepEqual(new SubagentTaskProjection().project(bash), [bash]);
  const visibleHistory = [
    visible,
    {
      role: "assistant",
      content: [{ type: "toolCall", id: "bash", name: "bash", arguments: bash.args }],
    },
  ];
  assert.deepEqual(projectSubagentMessages([hidden, ...visibleHistory]), visibleHistory);
  const history = [
    {
      role: "assistant",
      content: [{ type: "toolCall", id: "call", name: "subagent", arguments: args }],
    },
    hidden,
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
