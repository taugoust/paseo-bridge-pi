import assert from "node:assert/strict";
import test from "node:test";

import {
  maskToolMirror,
  normalizePiEventForPaseo,
} from "../extension/tool-result-normalization.ts";

function failed(result: unknown) {
  return {
    type: "tool_execution_end",
    toolCallId: "tool-1",
    toolName: "bash",
    isError: true,
    result,
  };
}

test("unwraps text-only failed Pi tool results for Paseo", () => {
  const event = failed({
    content: [{ type: "text", text: "command failed\nCommand exited with code 1" }],
    details: {},
  });

  assert.deepEqual(normalizePiEventForPaseo(event), {
    ...event,
    result: "command failed\nCommand exited with code 1",
  });
});

test("unwraps structured shell failures without duplicating output metadata", () => {
  const output = "patch failed\nCommand exited with code 2";
  const event = failed({
    content: [{ type: "text", text: output }],
    structuredContent: {
      output,
      exit_code: 2,
      truncated: false,
      wall_time_seconds: 0,
    },
  });

  assert.deepEqual(normalizePiEventForPaseo(event), {
    ...event,
    result: output,
  });
});

test("joins multiple text blocks without changing their contents", () => {
  const event = failed({
    content: [
      { type: "text", text: "first" },
      { type: "text", text: "second\n" },
    ],
  });
  assert.equal((normalizePiEventForPaseo(event) as typeof event).result, "first\nsecond\n");
});

test("leaves successful tool results untouched", () => {
  const event = {
    ...failed({ content: [{ type: "text", text: "ok" }], details: {} }),
    isError: false,
  };
  assert.equal(normalizePiEventForPaseo(event), event);
});

test("preserves failed results with meaningful details", () => {
  const event = failed({
    content: [{ type: "text", text: "failed" }],
    details: { diff: "patch" },
  });
  assert.equal(normalizePiEventForPaseo(event), event);
});

test("preserves failed results with additional result metadata", () => {
  const event = failed({
    content: [{ type: "text", text: "failed" }],
    details: {},
    exitCode: 1,
  });
  assert.equal(normalizePiEventForPaseo(event), event);
});

test("preserves non-text and empty failed results", () => {
  const imageEvent = failed({
    content: [{ type: "image", data: "..." }],
    details: {},
  });
  const emptyEvent = failed({ content: [], details: {} });
  assert.equal(normalizePiEventForPaseo(imageEvent), imageEvent);
  assert.equal(normalizePiEventForPaseo(emptyEvent), emptyEvent);
});

test("tool-call and tool-result text is masked by pae's registry, and prose is left alone", () => {
  const registry = globalThis as Record<string, unknown>;
  const text = (value: string) => [{ type: "text", text: value }];
  const toolEnd = {
    type: "tool_execution_end",
    result: { content: text("x fixture-token") },
  };
  const toolResult = { role: "toolResult", content: text("fixture-token") };
  const prose = {
    type: "message_end",
    message: { role: "assistant", content: text("fixture-token") },
  };
  assert.deepEqual(maskToolMirror(toolEnd), toolEnd);
  registry.__paeObservabilityV1 = {
    maskKnownSecrets: (value: string) => value.replaceAll("fixture-token", "***"),
  };
  try {
    assert.deepEqual(maskToolMirror(toolEnd).result, { content: text("x ***") });
    assert.deepEqual(maskToolMirror(toolResult).content, text("***"));
    assert.equal(maskToolMirror(prose), prose);
  } finally {
    delete registry.__paeObservabilityV1;
  }
});

test("agent_end masks tool-call arguments in its messages and leaves prose alone", () => {
  const registry = globalThis as Record<string, unknown>;
  const secret = "REGISTERED-SECRET-123";
  const call = {
    role: "assistant",
    content: [
      {
        type: "toolCall",
        id: "call-1",
        name: "bash",
        arguments: { command: `curl -u x:${secret} https://example.test` },
      },
    ],
  };
  const prose = { role: "user", content: [{ type: "text", text: secret }] };
  const agentEnd = { type: "agent_end", messages: [call, prose] };
  registry.__paeObservabilityV1 = {
    maskKnownSecrets: (value: string) => value.replaceAll(secret, "***"),
  };
  try {
    const masked = maskToolMirror(agentEnd);
    assert.equal(masked.type, "agent_end");
    assert.deepEqual(masked.messages[0].content[0].arguments, {
      command: "curl -u x:*** https://example.test",
    });
    assert.equal(masked.messages[1], prose);
    assert.equal(JSON.stringify(agentEnd).includes(secret), true);
  } finally {
    delete registry.__paeObservabilityV1;
  }
});
