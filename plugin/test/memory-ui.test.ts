import assert from "node:assert/strict";
import test from "node:test";
import { memoryActionRequest, memorySearchRequest } from "../client/format.ts";

const entry = {
  kind: "fact" as const,
  id: "fact:editor",
  title: "Editor",
  body: "Use the local editor",
};

test("pending actions use the displayed body for accept and reject CAS", () => {
  assert.deepEqual(memoryActionRequest("accept", entry), {
    kind: "accept",
    id: "fact:editor",
    expected: "Use the local editor",
  });
  assert.deepEqual(memoryActionRequest("reject", entry), {
    kind: "reject",
    id: "fact:editor",
    expected: "Use the local editor",
  });
});

test("forget targets only the selected accepted entry", () => {
  assert.deepEqual(memoryActionRequest("forget", entry), {
    kind: "forget",
    id: "fact:editor",
    expected: "Use the local editor",
  });
});

test("search sends a trimmed query through the Pi memory RPC", () => {
  assert.deepEqual(memorySearchRequest("  editor setup  "), {
    kind: "search",
    query: "editor setup",
  });
});
