import assert from "node:assert/strict";
import test from "node:test";
import {
  mergeLiveToolEvents,
  preferredToolPresentation,
  preferredToolResult,
} from "../client/native-tool-details.ts";

test("live/history text and typed metadata are always selected from the same result", () => {
  const old = {
    version: 1,
    toolName: "background_job",
    result: { details: { status: "completed" } },
  };
  const fresh = {
    version: 1,
    toolName: "background_job",
    result: { details: { status: "running" } },
  };
  assert.equal(
    preferredToolPresentation("new live text", "old retained text", undefined, old),
    undefined,
    "new text must not inherit old lifecycle data",
  );
  assert.equal(preferredToolPresentation("new live text", "old retained text", fresh, old), fresh);
  assert.equal(preferredToolPresentation(undefined, "old retained text", undefined, old), old);
  assert.equal(
    preferredToolPresentation("", "old retained text", undefined, old),
    undefined,
    "empty new result is still authoritative",
  );
  const truncated = { truncated: true, preview: "partial wire carrier" };
  assert.equal(
    preferredToolResult(truncated, "retained text", "text", "text")?.content[0].text,
    "retained text",
  );
  assert.equal(preferredToolPresentation(truncated, "retained text", fresh, old), old);
});

test("matching live end keeps start arguments and safe projection but uses end presentation", () => {
  const result = mergeLiveToolEvents([
    {
      toolCallId: "call",
      arguments: { path: "/visible" },
      toolArguments: { path: "/visible" },
      kind: "tool_start",
    },
    { toolCallId: "other", arguments: { command: "other" }, kind: "tool_start" },
    {
      toolCallId: "call",
      kind: "tool_end",
      toolArguments: undefined,
      result: "done",
      toolPresentation: {
        version: 1,
        toolName: "read",
        result: { content: [{ type: "text", text: "done" }] },
      },
    },
  ]);
  assert.deepEqual(result[0].arguments, { path: "/visible" });
  assert.deepEqual(result[0].toolArguments, { path: "/visible" });
  assert.equal(result[0].result, "done");
  assert.equal(result[0].toolPresentation?.toolName, "read");
  assert.equal(result[1].result, undefined);
  const restarted = mergeLiveToolEvents([
    { toolCallId: "reused", name: "read", kind: "tool_end", result: "old" },
    { toolCallId: "reused", name: "read", kind: "tool_start", arguments: { path: "fresh" } },
  ]);
  assert.equal(
    restarted[0].result,
    undefined,
    "a new authoritative start cannot retain old completion data",
  );
});
