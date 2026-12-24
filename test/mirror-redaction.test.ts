import assert from "node:assert/strict";
import test from "node:test";

import { redactMessageForMirror, redactPiEventForMirror } from "../extension/mirror-redaction.ts";

test("masks secrets in tool args and results sent to the Paseo mirror, not user text", () => {
  const command = 'git -c "http.extraheader=AUTHORIZATION: basic eC1hY2Nlc3MtdG9rZW46abc123" push';
  const start = redactPiEventForMirror({
    type: "tool_execution_start",
    toolCallId: "t1",
    toolName: "bash",
    args: { command },
  });
  assert.equal(start.args.command, 'git -c "http.extraheader=AUTHORIZATION: basic ***" push');

  const end = redactPiEventForMirror({
    type: "tool_execution_end",
    toolCallId: "t1",
    toolName: "bash",
    result: {
      content: [{ type: "text", text: "pushed to https://theo:gho_abcdefghijklmnop1234@github.com" }],
    },
  });
  assert.equal(end.result.content[0].text, "pushed to https://theo:***@github.com");

  const assistant = redactPiEventForMirror({
    type: "message_end",
    message: {
      role: "assistant",
      content: [
        { type: "text", text: "Pushing now" },
        { type: "toolCall", id: "t1", name: "bash", arguments: { command } },
      ],
    },
  });
  assert.equal(assistant.message.content[0].text, "Pushing now");
  assert.match(assistant.message.content[1].arguments.command, /basic \*\*\*"/);

  const user = { role: "user", content: [{ type: "text", text: "use token=abc123secret" }] };
  assert.deepEqual(redactMessageForMirror(user), user);
  assert.deepEqual(redactPiEventForMirror({ type: "message_end", message: user }).message, user);
});
