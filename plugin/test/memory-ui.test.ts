import assert from "node:assert/strict";
import test from "node:test";
import {
  memoryActionRequest,
  memoryDetail,
  memoryEditRequest,
  memoryMeta,
  memorySearchRequest,
  memoryText,
} from "../client/format.ts";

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

const lesson = {
  kind: "lesson" as const,
  id: "lesson:0b1f",
  title: "Run tests before pushing",
  body: "Run tests before pushing",
  source: "consolidation",
};

test("rows show the memory text, not its key or id", () => {
  assert.equal(memoryText(entry), "Use the local editor");
  assert.equal(memoryText(lesson), "Run tests before pushing");
  assert.doesNotMatch(memoryMeta(entry), /fact:editor/);
  assert.doesNotMatch(memoryMeta(lesson), /0b1f/);
});

test("meta keeps the kind and drops the default source", () => {
  assert.equal(memoryMeta(lesson), "Lesson");
  assert.equal(memoryMeta({ ...entry, category: "tools", source: "user" }), "Fact · tools · user");
});

test("only facts have a separate key to show when opened", () => {
  assert.equal(memoryDetail(entry), "Editor");
  assert.equal(memoryDetail(lesson), undefined);
});

test("edit sends the shown text as the compare value and the trimmed new text", () => {
  assert.deepEqual(memoryEditRequest(entry, "  Use the remote editor  "), {
    kind: "edit",
    id: "fact:editor",
    expected: "Use the local editor",
    value: "Use the remote editor",
  });
});
