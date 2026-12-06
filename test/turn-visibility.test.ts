import assert from "node:assert/strict";
import { test } from "node:test";
import { TurnVisibilityProjection } from "../extension/turn-visibility.ts";

const assistant = (text = "", stopReason = "stop") => ({
  role: "assistant",
  stopReason,
  content: text ? [{ type: "text", text }] : [],
});
const hidden = {
  role: "custom",
  customType: "harness-state",
  display: false,
  content: "Internal update",
};
function run(p: TurnVisibilityProjection, input: any, last: any) {
  return [
    { type: "agent_start" },
    { type: "turn_start" },
    { type: "message_start", message: input },
    { type: "message_end", message: input },
    { type: "message_start", message: last },
    { type: "message_end", message: last },
    { type: "agent_end", messages: [last] },
    { type: "agent_settled" },
  ].flatMap((e) => p.project(e));
}
test("hidden wakes advertise running before reasoning or tools", () => {
  const p = new TurnVisibilityProjection();
  const start = { type: "agent_start" };
  const turn = { type: "turn_start" };
  const events = [start, turn, { type: "message_start", message: hidden }].flatMap((event) =>
    p.project(event),
  );
  assert.deepEqual(
    events.filter((event) => ["agent_start", "turn_start"].includes(event.type)),
    [start, turn],
  );
  const reasoning = {
    type: "message_update",
    assistantMessageEvent: { type: "thinking_delta", delta: "Investigating" },
  };
  const tool = { type: "tool_execution_start", toolCallId: "work", toolName: "bash" };
  assert.deepEqual(p.project(reasoning), [reasoning]);
  assert.deepEqual(p.project(tool), [tool]);
  const end = { type: "agent_end", messages: [assistant()] };
  assert.deepEqual(p.project(end), []);
  assert.deepEqual(p.project({ type: "agent_settled" }), [{ ...end, silent: true }]);
});
test("repeated silent supervision does not advertise foreground completion", () => {
  const p = new TurnVisibilityProjection();
  for (let i = 0; i < 8; i++) {
    const events = run(p, hidden, assistant());
    const lifecycle = events.filter((event) =>
      ["agent_start", "turn_start", "agent_end", "agent_settled"].includes(event.type),
    );
    assert.deepEqual(
      lifecycle.map((event) => event.type),
      ["agent_start", "turn_start", "agent_end"],
    );
    assert.deepEqual(
      events.filter((event) => event.type === "agent_end"),
      [{ type: "agent_end", messages: [assistant()], silent: true }],
    );
  }
});
test("user turns and fresh internal final answers each complete once", () => {
  const p = new TurnVisibilityProjection();
  for (const input of [{ role: "user", content: "question" }, hidden]) {
    const events = run(p, input, assistant("A fresh answer"));
    assert.equal(events.filter((e) => e.type === "agent_start").length, 1);
    assert.deepEqual(
      events.filter((e) => e.type === "agent_end"),
      [{ type: "agent_end", messages: [assistant("A fresh answer")] }],
    );
    assert(!events.some((e) => e.type === "agent_settled"));
  }
});
test("commentary and tool activity pass through and complete only on settlement", () => {
  const p = new TurnVisibilityProjection();
  p.project({ type: "agent_start" });
  p.project({ type: "turn_start" });
  p.project({ type: "message_start", message: hidden });
  const delta = {
    type: "message_update",
    message: assistant("Working", "toolUse"),
    assistantMessageEvent: { type: "text_delta", delta: "Working" },
  };
  assert.deepEqual(p.project(delta), [delta]);
  assert.equal(
    p.project({ type: "message_end", message: assistant("Working", "toolUse") }).length,
    1,
  );
  for (const type of [
    "tool_execution_start",
    "tool_execution_update",
    "tool_execution_end",
    "extension_ui_request",
  ]) {
    const e = { type, id: "permission", method: "select" };
    assert.deepEqual(p.project(e), [e]);
  }
  const end = { type: "agent_end", messages: [assistant()] };
  assert.deepEqual(p.project(end), []);
  assert.deepEqual(p.project({ type: "agent_settled" }), [{ ...end, silent: true }]);
});
test("a user message during an internal cycle does not duplicate its lifecycle", () => {
  const p = new TurnVisibilityProjection();
  p.project({ type: "agent_start" });
  p.project({ type: "turn_start" });
  p.project({ type: "message_start", message: hidden });
  assert.deepEqual(
    p
      .project({ type: "message_start", message: { role: "user", content: "Question" } })
      .map((e) => e.type),
    ["message_start"],
  );
  p.project({ type: "agent_end", messages: [assistant()] });
  assert.deepEqual(p.project({ type: "agent_settled" }), [
    { type: "agent_end", messages: [assistant()] },
  ]);
});
test("empty user turns and unknown-origin continuations are not silent", () => {
  const p = new TurnVisibilityProjection();
  for (const input of [{ role: "user", content: "Question" }, assistant()]) {
    assert.deepEqual(
      run(p, input, assistant()).filter((event) => event.type === "agent_end"),
      [{ type: "agent_end", messages: [assistant()] }],
    );
  }
});
test("hidden failures and aborted runs are not silent", () => {
  for (const stopReason of ["error", "aborted"]) {
    const last = assistant("", stopReason);
    const events = run(new TurnVisibilityProjection(), hidden, last);
    assert.deepEqual(
      events.filter((event) => event.type === "agent_end"),
      [{ type: "agent_end", messages: [last] }],
    );
  }
});
test("length-limited final text is visible but whitespace is silent", () => {
  for (const stopReason of ["stop", "length"]) {
    const last = assistant("An answer", stopReason);
    const events = run(new TurnVisibilityProjection(), hidden, last);
    assert.deepEqual(
      events.filter((event) => event.type === "agent_end"),
      [{ type: "agent_end", messages: [last] }],
    );
  }
  const last = assistant("  \n ");
  const events = run(new TurnVisibilityProjection(), hidden, last);
  assert.deepEqual(
    events.filter((event) => event.type === "agent_end"),
    [{ type: "agent_end", messages: [last], silent: true }],
  );
});
test("errors remain visible and retries do not finish prematurely", () => {
  const p = new TurnVisibilityProjection();
  p.project({ type: "agent_start" });
  p.project({ type: "turn_start" });
  p.project({ type: "message_start", message: hidden });
  const error = assistant("", "error");
  assert.deepEqual(p.project({ type: "agent_end", messages: [error] }), []);
  const events = p.project({ type: "agent_settled" });
  assert.deepEqual(events, [{ type: "agent_end", messages: [error] }]);
  const q = new TurnVisibilityProjection();
  q.project({ type: "agent_start" });
  q.project({ type: "turn_start" });
  q.project({ type: "message_start", message: hidden });
  q.project({ type: "agent_end", messages: [error] });
  assert.deepEqual(q.project({ type: "agent_start" }), []);
  assert.deepEqual(q.project({ type: "turn_start" }), [{ type: "turn_start" }]);
  const end = { type: "agent_end", messages: [error, assistant()], willRetry: false };
  assert.deepEqual(q.project(end), []);
  assert.deepEqual(q.project({ type: "agent_settled" }), [
    { type: "agent_end", messages: [error, assistant()], silent: true },
  ]);
  assert.deepEqual(q.project({ type: "agent_settled" }), []);
});
