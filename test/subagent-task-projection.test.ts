import assert from "node:assert/strict";
import test from "node:test";
import {
  SubagentTaskProjection,
  projectSubagentMessages,
} from "../extension/subagent-task-projection.ts";
import {
  canonicalNativeBindings,
  NativeSubagentDelivery,
  runningTasksWithoutTranscript,
} from "../extension/native-subagent-inventory.ts";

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

test("same-task retries publish when a transcript appears, reconnect once, and resume replaces", async () => {
  const task: {
    taskId: string;
    childId: string;
    runtimeId: string;
    attempt: number;
    status: "running" | "waiting" | "completed";
    title: string;
  } = {
    taskId: "task-a",
    childId: "child-a",
    runtimeId: "runtime-a",
    attempt: 1,
    status: "running",
    title: "Worker",
  };
  let available = false;
  let sourceReads = 0;
  const read = (rows: (typeof task)[]) =>
    canonicalNativeBindings(rows, async () => {
      sourceReads++;
      if (!available) throw new Error("session source unavailable");
      return {
        taskId: task.taskId,
        childId: rows[0].childId,
        attempt: rows[0].attempt,
        runtimeId: rows[0].runtimeId,
        status: rows[0].status,
        sessionFile: "/retained/session.jsonl",
      };
    });
  const delivery = new NativeSubagentDelivery();
  assert.deepEqual(await read([task]), []);
  assert.equal(sourceReads, 1);
  assert.deepEqual(runningTasksWithoutTranscript([task], new Set()), [task]);
  const completed = { ...task, taskId: "terminal", status: "completed" };
  assert.deepEqual(runningTasksWithoutTranscript([completed], new Set()), []);
  available = true;
  const first = await read(runningTasksWithoutTranscript([task], new Set()));
  assert.equal(delivery.changed(first).length, 1);
  const waiting = await read([{ ...task, status: "waiting" }]);
  assert.equal(waiting[0].status, "running");
  assert.deepEqual(delivery.changed(waiting), []);
  delivery.reset();
  assert.equal(delivery.changed(first).length, 1);
  const resumed = { ...task, childId: "child-b", runtimeId: "runtime-b", attempt: 2 };
  const replacement = await read([resumed]);
  assert.equal(delivery.changed(replacement).length, 1);
  const terminal = await read([{ ...resumed, status: "completed" }]);
  assert.equal(delivery.changed(terminal).length, 1);
  assert.equal(delivery.changed(terminal).length, 0);
  assert.equal(sourceReads, 5);
});
