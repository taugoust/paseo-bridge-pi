import assert from "node:assert/strict";
import test from "node:test";
import {
  SubagentTaskProjection,
  projectSubagentMessages,
} from "../extension/subagent-task-projection.ts";

test("native launches and resume retain one control identity in live events and history", () => {
  for (const args of [
    { task: "inspect", agent: "scout" },
    { tasks: [{ task: "inspect" }, { task: "test" }] },
    { chain: [{ task: "inspect" }, { task: "test" }] },
    { task: "inspect", background: true },
    { operation: "resume", task_id: `subagent-task-${"a".repeat(24)}` },
  ]) {
    const projection = new SubagentTaskProjection();
    const result = {
      content: [{ type: "text", text: "Native workers launched" }],
      details: {
        tui_subagent: true,
        backend: "native",
        operation: "start",
        job_id: `subagent-job-${"b".repeat(24)}`,
        group: { status: "running", mode: "parallel", children: [] },
      },
    };
    const start = {
      type: "tool_execution_start",
      toolCallId: "native",
      toolName: "subagent",
      args,
    };
    const update = {
      type: "tool_execution_update",
      toolCallId: "native",
      toolName: "subagent",
      partialResult: result,
    };
    const end = {
      type: "tool_execution_end",
      toolCallId: "native",
      toolName: "subagent",
      result,
      isError: false,
    };
    assert.deepEqual(
      [start, update, end].flatMap((event) => projection.project(event)),
      [{ ...start, args: { ...args, _paseoWorkAgent: true } }, update, end],
    );
    const call = { type: "toolCall", id: "native", name: "subagent", arguments: args };
    const history = [
      { role: "assistant", content: [{ type: "text", text: "delegating" }, call] },
      { role: "toolResult", toolCallId: "native", toolName: "subagent", ...result },
    ];
    assert.deepEqual(projectSubagentMessages(history), [
      {
        ...history[0],
        content: [
          history[0].content[0],
          { ...call, arguments: { ...args, _paseoWorkAgent: true } },
        ],
      },
      history[1],
    ]);
  }
});

test("unrecognized subagent arguments never gain harness ownership in live or history", () => {
  for (const args of [
    undefined,
    {},
    { subagent_type: "research", prompt: "inspect" },
    { operation: "resume", task_id: "another-provider-task" },
    { prompt: "inspect" },
    { action: "review" },
    { operation: "status", job_id: "another-provider-job" },
  ]) {
    const start = {
      type: "tool_execution_start",
      toolCallId: "external",
      toolName: "subagent",
      args,
    };
    assert.deepEqual(new SubagentTaskProjection().project(start), [start]);
    const messages = [
      {
        role: "assistant",
        content: [{ type: "toolCall", id: "external", name: "subagent", arguments: args }],
      },
    ];
    assert.deepEqual(projectSubagentMessages(messages), messages);
  }
});

test("hidden custom messages stay hidden without changing interactive or other tool history", () => {
  const projection = new SubagentTaskProjection();
  const hidden = { role: "custom", display: false, content: "supervision" };
  const question = { role: "custom", display: true, content: "question", customType: "question" };
  const bash = {
    type: "tool_execution_start",
    toolCallId: "bash",
    toolName: "bash",
    args: { command: "true" },
  };
  for (const type of ["message_start", "message_end"]) {
    assert.deepEqual(projection.project({ type, message: hidden }), []);
    const visible = { type, message: question };
    assert.deepEqual(projection.project(visible), [visible]);
  }
  assert.deepEqual(projection.project(bash), [bash]);
  const history = [
    question,
    {
      role: "assistant",
      content: [{ type: "toolCall", id: "bash", name: "bash", arguments: bash.args }],
    },
  ];
  assert.deepEqual(projectSubagentMessages([hidden, ...history]), history);
});
