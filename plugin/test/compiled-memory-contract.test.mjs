import assert from "node:assert/strict";
import test from "node:test";
import { createRequire, registerHooks } from "node:module";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const compilerPath = process.env.PASEO_PLUGIN_COMPILER;
const storePath = process.env.PASEO_PI_MEMORY_STORE_MODULE;
assert.ok(compilerPath, "PASEO_PLUGIN_COMPILER is required");
assert.ok(storePath, "PASEO_PI_MEMORY_STORE_MODULE is required");
const require = createRequire(resolve(compilerPath));
const aliases = new Map(
  ["zod", "@getpaseo/plugin"].map((name) => [name, pathToFileURL(require.resolve(name)).href]),
);
registerHooks({
  resolve(specifier, context, nextResolve) {
    const url = aliases.get(specifier);
    return url ? { url, shortCircuit: true } : nextResolve(specifier, context);
  },
});
const { piMemoryRpc } = await import("../shared/memory.ts");
const { createMemoryHandlers } = await import("../server/memory.ts");
const upstream = await import(pathToFileURL(storePath).href);
const context = {
  paseo: { workspaces: { ref: (id) => ({ refresh: async () => ({ id }) }) } },
};

function input(request) {
  return piMemoryRpc.input.parse({ workspaceId: "large-memory-workspace", request });
}

function output(value) {
  return piMemoryRpc.output.parse(value);
}

test("large valid MemoryStore values round-trip through the actual Pi memory RPC schema", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "paseo-memory-contract-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const path = join(root, "memory.db");
  const store = new upstream.MemoryStore(path);
  t.after(() => store.close());
  const api = createMemoryHandlers(async () => ({ store, path }));
  const body = `memory-search-marker ${"v".repeat(20_000)}`;
  const source = `source-${"s".repeat(2_100)}`;
  const key = `large-${"k".repeat(2_200)}`;
  const normalKey = "ordinary.fact";
  store.addSemantic(key, body, 0.9, source);
  store.addSemantic(normalKey, "An unrelated normal fact");
  const largeLessonCategory = `category-${"c".repeat(2_100)}`;
  const largeLessonProject = `project-${"p".repeat(2_100)}`;
  const lesson = store.addLesson(
    "Keep this long-metadata lesson available",
    largeLessonCategory,
    false,
    largeLessonProject,
    source,
  );
  assert.ok(lesson.id);
  store.setLessonStatus(lesson.id, "accepted", "Keep this long-metadata lesson available");

  const listed = output(await api(input({ kind: "list" }), context));
  const pendingFact = listed.pending.find((entry) => entry.id === `fact:${key}`);
  assert.equal(pendingFact.title, key);
  assert.equal(pendingFact.id, `fact:${key}`);
  assert.equal(pendingFact.body, body);
  assert.equal(pendingFact.source, source);
  assert.ok(pendingFact.id.length > 512);
  assert.ok(pendingFact.title.length > 2_000);
  assert.ok(pendingFact.body.length >= 20_000);
  assert.ok(pendingFact.source.length > 2_000);
  assert.ok(listed.pending.some((entry) => entry.id === `fact:${normalKey}`));
  const listedLesson = listed.lessons.find((entry) => entry.id === `lesson:${lesson.id}`);
  assert.equal(listedLesson.category, largeLessonCategory.toLowerCase());
  assert.equal(listedLesson.project, largeLessonProject);
  assert.equal(listedLesson.source, source);

  const accepted = output(
    await api(
      input({
        kind: "accept",
        id: pendingFact.id,
        expected: pendingFact.body,
      }),
      context,
    ),
  );
  assert.equal(accepted.facts.find((entry) => entry.id === pendingFact.id)?.body, body);
  const searched = output(
    await api(
      input({
        kind: "search",
        query: "memory-search-marker",
      }),
      context,
    ),
  );
  const searchHit = searched.results.find((entry) => entry.id === pendingFact.id);
  assert.equal(searchHit.body, body);
  assert.equal(searchHit.source, source);

  const rejectedKey = `rejected-${"r".repeat(2_200)}`;
  const rejectedBody = `reject-${"x".repeat(20_000)}`;
  store.addSemantic(rejectedKey, rejectedBody, 0.8, source);
  const rejected = output(
    await api(
      input({
        kind: "reject",
        id: `fact:${rejectedKey}`,
        expected: rejectedBody,
      }),
      context,
    ),
  );
  assert.equal(store.getSemantic(rejectedKey)?.status, "rejected");
  assert.ok(rejected.pending.some((entry) => entry.id === `fact:${normalKey}`));

  const forgotten = output(
    await api(
      input({
        kind: "forget",
        id: pendingFact.id,
        expected: body,
      }),
      context,
    ),
  );
  assert.ok(!forgotten.facts.some((entry) => entry.id === pendingFact.id));
  assert.ok(forgotten.pending.some((entry) => entry.id === `fact:${normalKey}`));
});
