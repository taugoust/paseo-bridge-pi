import assert from "node:assert/strict";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { chmod, mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { createMemoryHandlers, openMemoryStore } from "../server/memory.ts";

const sourcePath = process.env.PASEO_PI_MEMORY_STORE_MODULE;
if (!sourcePath) {
  throw new Error("PASEO_PI_MEMORY_STORE_MODULE is required for memory behavior tests");
}
const upstream = await import(pathToFileURL(sourcePath).href);
const context = {
  paseo: { workspaces: { ref: (id: string) => ({ refresh: async () => ({ id }) }) } },
} as any;

async function temporary(t: any) {
  const root = await mkdtemp(join(tmpdir(), "paseo-memory-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

function handlers(store: any, path: string) {
  return createMemoryHandlers(async () => ({ store, path }));
}

async function snapshot(path: string) {
  const metadata = await stat(path, { bigint: true });
  return { bytes: await readFile(path), mode: metadata.mode, mtimeNs: metadata.mtimeNs };
}

test("lists pending candidates and accepted facts and lessons from MemoryStore", async (t) => {
  const root = await temporary(t);
  const path = join(root, "memory.db");
  const store = new upstream.MemoryStore(path);
  t.after(() => store.close());
  store.addSemantic("pref.editor", "helix");
  store.addSemantic("pref.language", "TypeScript");
  assert.equal(store.setSemanticStatus("pref.language", "accepted", "TypeScript"), true);
  const acceptedLesson = store.addLesson("Keep database files local", "storage");
  const pendingLesson = store.addLesson("Review every external action", "safety");
  assert.ok(acceptedLesson.id && pendingLesson.id);
  assert.equal(
    store.setLessonStatus(acceptedLesson.id!, "accepted", "Keep database files local"),
    true,
  );

  const result = await handlers(store, path)(
    { workspaceId: "workspace", request: { kind: "list" } } as any,
    context,
  );
  assert.deepEqual(
    result.pending.map((entry: any) => entry.id),
    ["fact:pref.editor", `lesson:${pendingLesson.id}`],
  );
  assert.deepEqual(
    result.facts.map((entry: any) => entry.id),
    ["fact:pref.language"],
  );
  assert.deepEqual(
    result.lessons.map((entry: any) => entry.id),
    [`lesson:${acceptedLesson.id}`],
  );
  assert.equal(result.facts[0].body, "TypeScript");
  assert.equal(result.lessons[0].title, "Keep database files local");
});

test("search uses accepted-only MemoryStore search for facts and lessons", async (t) => {
  const root = await temporary(t);
  const path = join(root, "memory.db");
  const store = new upstream.MemoryStore(path);
  t.after(() => store.close());
  store.addSemantic("pending.database", "database is local");
  store.addSemantic("accepted.database", "database uses WAL");
  store.setSemanticStatus("accepted.database", "accepted", "database uses WAL");
  store.addLesson("Pending database review", "storage");
  const accepted = store.addLesson("Keep accepted database local", "storage");
  assert.ok(accepted.id);
  store.setLessonStatus(accepted.id!, "accepted", "Keep accepted database local");

  const result = await handlers(store, path)(
    { workspaceId: "workspace", request: { kind: "search", query: "database" } } as any,
    context,
  );
  assert.deepEqual(
    result.results.map((entry: any) => entry.id),
    ["fact:accepted.database", `lesson:${accepted.id}`],
  );
});

test("accept and reject pass the exact displayed body to the store CAS", async (t) => {
  const root = await temporary(t);
  const path = join(root, "memory.db");
  const store = new upstream.MemoryStore(path);
  t.after(() => store.close());
  store.addSemantic("pref.editor", "helix");
  store.addLesson("Keep database files local", "storage");
  const api = handlers(store, path);
  const lesson = store.listLessons("pending")[0];
  store.editSemantic("pref.editor", "vim");
  store.editLesson(lesson.id, "Keep database updates local");

  await assert.rejects(
    api(
      {
        workspaceId: "workspace",
        request: { kind: "reject", id: "fact:pref.editor", expected: "helix" },
      } as any,
      context,
    ),
  );
  const accepted = await api(
    {
      workspaceId: "workspace",
      request: { kind: "accept", id: "fact:pref.editor", expected: "vim" },
    } as any,
    context,
  );
  assert.equal(accepted.facts[0].body, "vim");
  await assert.rejects(
    api(
      {
        workspaceId: "workspace",
        request: {
          kind: "reject",
          id: `lesson:${lesson.id}`,
          expected: "Keep database files local",
        },
      } as any,
      context,
    ),
  );
  await api(
    {
      workspaceId: "workspace",
      request: {
        kind: "reject",
        id: `lesson:${lesson.id}`,
        expected: "Keep database updates local",
      },
    } as any,
    context,
  );
  assert.equal(store.listLessons("rejected").length, 1);
});

test("edit changes only the text that was shown and marks it accepted", async (t) => {
  const root = await temporary(t);
  const path = join(root, "memory.db");
  const store = new upstream.MemoryStore(path);
  t.after(() => store.close());
  store.addSemantic("accepted.fact", "old accepted fact");
  store.setSemanticStatus("accepted.fact", "accepted", "old accepted fact");
  store.addSemantic("pending.fact", "old pending fact");
  const lesson = store.addLesson("Old lesson", "memory");
  store.setLessonStatus(lesson.id!, "accepted", "Old lesson");
  const api = handlers(store, path);
  const edit = (id: string, expected: string, value: string) =>
    api(
      { workspaceId: "workspace", request: { kind: "edit", id, expected, value } } as any,
      context,
    );

  await assert.rejects(edit("fact:accepted.fact", "stale text", "new text"));
  assert.equal(store.getSemantic("accepted.fact")?.value, "old accepted fact");

  const afterFact = await edit("fact:accepted.fact", "old accepted fact", "new accepted fact");
  assert.ok(afterFact.facts.some((entry: any) => entry.body === "new accepted fact"));
  await edit(`lesson:${lesson.id}`, "Old lesson", "New lesson");
  assert.equal(store.listLessons("accepted")[0].rule, "New lesson");

  const afterPending = await edit("fact:pending.fact", "old pending fact", "edited pending fact");
  assert.ok(!afterPending.pending.some((entry: any) => entry.id === "fact:pending.fact"));
  assert.equal(store.getSemantic("pending.fact")?.status, "accepted");
});

test("forget removes accepted entries but preserves pending and rejected entries", async (t) => {
  const root = await temporary(t);
  const path = join(root, "memory.db");
  const store = new upstream.MemoryStore(path);
  t.after(() => store.close());
  store.addSemantic("accepted.fact", "forget this accepted fact");
  store.setSemanticStatus("accepted.fact", "accepted", "forget this accepted fact");
  store.addSemantic("pending.fact", "keep this pending fact");
  store.addSemantic("rejected.fact", "keep this rejected fact");
  store.setSemanticStatus("rejected.fact", "rejected", "keep this rejected fact");
  const acceptedLesson = store.addLesson("Forget this accepted lesson", "memory");
  const pendingLesson = store.addLesson("Keep this pending lesson", "memory");
  const rejectedLesson = store.addLesson("Keep this rejected lesson", "memory");
  assert.ok(acceptedLesson.id && pendingLesson.id && rejectedLesson.id);
  store.setLessonStatus(acceptedLesson.id!, "accepted", "Forget this accepted lesson");
  store.setLessonStatus(rejectedLesson.id!, "rejected", "Keep this rejected lesson");
  const api = handlers(store, path);

  await assert.rejects(
    api(
      {
        workspaceId: "workspace",
        request: {
          kind: "forget",
          id: "fact:accepted.fact",
          expected: "stale displayed fact",
        },
      } as any,
      context,
    ),
  );
  await assert.rejects(
    api(
      {
        workspaceId: "workspace",
        request: {
          kind: "forget",
          id: `lesson:${acceptedLesson.id}`,
          expected: "stale displayed lesson",
        },
      } as any,
      context,
    ),
  );
  assert.equal(store.getSemantic("accepted.fact")?.status, "accepted");
  assert.equal(store.listLessons("accepted")[0].id, acceptedLesson.id);
  await api(
    {
      workspaceId: "workspace",
      request: {
        kind: "forget",
        id: "fact:accepted.fact",
        expected: "forget this accepted fact",
      },
    } as any,
    context,
  );
  await api(
    {
      workspaceId: "workspace",
      request: {
        kind: "forget",
        id: `lesson:${acceptedLesson.id}`,
        expected: "Forget this accepted lesson",
      },
    } as any,
    context,
  );
  const listed = await api({ workspaceId: "workspace", request: { kind: "list" } } as any, context);
  const searched = await api(
    {
      workspaceId: "workspace",
      request: {
        kind: "search",
        query: "forget this",
      },
    } as any,
    context,
  );
  assert.equal(listed.facts.length, 0);
  assert.equal(listed.lessons.length, 0);
  assert.equal(searched.results.length, 0);
  assert.equal(store.getSemantic("pending.fact")?.status, "pending");
  assert.equal(store.getSemantic("rejected.fact")?.status, "rejected");
  assert.equal(store.listLessons("pending")[0].id, pendingLesson.id);
  assert.equal(store.listLessons("rejected")[0].id, rejectedLesson.id);
  for (const id of ["fact:pending.fact", "fact:rejected.fact", "fact:missing"]) {
    await assert.rejects(
      api(
        {
          workspaceId: "workspace",
          request: { kind: "forget", id, expected: "unchanged body" },
        } as any,
        context,
      ),
    );
  }
});

test("unconfigured non-Nix installs receive a safe store-source setup message", async (t) => {
  const root = await temporary(t);
  const database = join(root, "memory.db");
  const previousModule = process.env.PASEO_PI_MEMORY_STORE_MODULE;
  const previousDatabase = process.env.PASEO_PI_MEMORY_DB_PATH;
  delete process.env.PASEO_PI_MEMORY_STORE_MODULE;
  process.env.PASEO_PI_MEMORY_DB_PATH = database;
  try {
    const result = await createMemoryHandlers()(
      {
        workspaceId: "workspace",
        request: { kind: "list" },
      } as any,
      context,
    );
    assert.equal(result.state, "unavailable");
    assert.match(result.message, /Configure PASEO_PI_MEMORY_STORE_MODULE/);
    await assert.rejects(stat(database), { code: "ENOENT" });
  } finally {
    if (previousModule === undefined) delete process.env.PASEO_PI_MEMORY_STORE_MODULE;
    else process.env.PASEO_PI_MEMORY_STORE_MODULE = previousModule;
    if (previousDatabase === undefined) delete process.env.PASEO_PI_MEMORY_DB_PATH;
    else process.env.PASEO_PI_MEMORY_DB_PATH = previousDatabase;
  }
});

test("missing workspaces are rejected before the memory database is opened", async () => {
  let opens = 0;
  const api = createMemoryHandlers(async () => {
    opens++;
    throw new Error("unexpected open");
  });
  const missing = {
    paseo: { workspaces: { ref: () => ({ refresh: async () => null }) } },
  } as any;
  await assert.rejects(
    api(
      {
        workspaceId: "missing",
        request: { kind: "list" },
      } as any,
      missing,
    ),
  );
  assert.equal(opens, 0);
});

test("two open store handles safely share WAL and stale review permits one mutation", async (t) => {
  const root = await temporary(t);
  const path = join(root, "memory.db");
  const first = new upstream.MemoryStore(path);
  const second = new upstream.MemoryStore(path);
  t.after(() => {
    first.close();
    second.close();
  });
  first.addSemantic("shared.key", "the original");
  const api = handlers(second, path);
  const reviews = await Promise.allSettled([
    api(
      {
        workspaceId: "workspace",
        request: { kind: "accept", id: "fact:shared.key", expected: "the original" },
      } as any,
      context,
    ),
    api(
      {
        workspaceId: "workspace",
        request: { kind: "reject", id: "fact:shared.key", expected: "the original" },
      } as any,
      context,
    ),
  ]);
  assert.equal(reviews.filter((result) => result.status === "fulfilled").length, 1);
  assert.equal(reviews.filter((result) => result.status === "rejected").length, 1);
  second.addSemantic("second.handle", "still works");
  assert.equal(first.getSemantic("second.handle")?.value, "still works");
});

test("database, WAL and SHM files stay mode 600 under umask 022", async (t) => {
  const root = await temporary(t);
  const path = join(root, "private", "memory.db");
  const previous = process.umask(0o022);
  let opened: any;
  try {
    opened = await openMemoryStore(path, sourcePath);
    opened.store.addSemantic("private.test", "private");
    const api = createMemoryHandlers(async () => opened);
    await api({ workspaceId: "workspace", request: { kind: "list" } } as any, context);
    assert.equal((await stat(path)).mode & 0o777, 0o600);
    assert.equal((await stat(`${path}-wal`)).mode & 0o777, 0o600);
    assert.equal((await stat(`${path}-shm`)).mode & 0o777, 0o600);
    assert.equal((await stat(join(root, "private"))).mode & 0o777, 0o700);
  } finally {
    process.umask(previous);
    opened?.store.close();
  }
});

test("refuses database and WAL sidecar symlinks before opening the store", async (t) => {
  const root = await temporary(t);
  const target = join(root, "target");
  const real = new upstream.MemoryStore(target);
  real.close();
  for (const suffix of ["", "-wal", "-shm", "-journal"]) {
    const directory = join(root, `linked-${suffix || "database"}`);
    await mkdir(directory);
    const path = join(directory, "memory.db");
    await symlink(target, suffix ? `${path}${suffix}` : path);
    await assert.rejects(openMemoryStore(path, sourcePath));
  }
});

test("newer schemas are refused before changing file mode or creating sidecars", async (t) => {
  const root = await temporary(t);
  const path = join(root, "future.db");
  const db = new DatabaseSync(path);
  db.exec("PRAGMA journal_mode = WAL");
  db.exec("CREATE TABLE retained (value TEXT)");
  db.exec("INSERT INTO retained VALUES ('unchanged')");
  const future = upstream.CURRENT_SCHEMA_VERSION + 1;
  db.exec(`PRAGMA user_version = ${future}`);
  await chmod(path, 0o644);
  const before = await snapshot(path);
  const beforeWal = await snapshot(`${path}-wal`);
  await assert.rejects(openMemoryStore(path, sourcePath));
  assert.deepEqual(await snapshot(path), before);
  assert.deepEqual(await snapshot(`${path}-wal`), beforeWal);
  assert.equal(db.prepare("PRAGMA user_version").get()?.user_version, future);
  assert.equal(db.prepare("SELECT value FROM retained").get()?.value, "unchanged");
  db.close();
});

test("list and search preserve the actual newer-schema compatibility error", async (t) => {
  const root = await temporary(t);
  const path = join(root, "future.db");
  const db = new DatabaseSync(path);
  const future = upstream.CURRENT_SCHEMA_VERSION + 1;
  db.exec(`PRAGMA user_version = ${future}`);
  db.close();
  const previous = process.env.PASEO_PI_MEMORY_DB_PATH;
  process.env.PASEO_PI_MEMORY_DB_PATH = path;
  try {
    const api = createMemoryHandlers();
    const listed = await api(
      {
        workspaceId: "workspace",
        request: { kind: "list" },
      } as any,
      context,
    );
    const searched = await api(
      {
        workspaceId: "workspace",
        request: { kind: "search", query: "safe" },
      } as any,
      context,
    );
    for (const result of [listed, searched]) {
      assert.equal(result.state, "unavailable");
      assert.ok(
        result.message.includes(
          `Database schema ${future} is newer than supported schema ${upstream.CURRENT_SCHEMA_VERSION}`,
        ),
      );
      assert.match(result.message, /Use matching or newer Pi code/);
    }
  } finally {
    if (previous === undefined) delete process.env.PASEO_PI_MEMORY_DB_PATH;
    else process.env.PASEO_PI_MEMORY_DB_PATH = previous;
  }
});

test("local filesystem preflight runs before bridge privacy changes", async (t) => {
  const root = await temporary(t);
  const path = join(root, "future.db");
  const db = new DatabaseSync(path);
  db.close();
  await chmod(path, 0o644);
  const fixture = join(root, "reject-network.mjs");
  await writeFile(
    fixture,
    [
      "export function preflightSchemaCompatibility() {\n" +
        "  throw new Error('network filesystem refused');\n" +
        "}",
      "export class MemoryStore {",
      "  forgetAcceptedSemantic() {}",
      "  forgetAcceptedLesson() {}",
      "  constructor() { throw new Error('store should not open'); }",
      "}",
    ].join("\n"),
  );
  await assert.rejects(openMemoryStore(path, fixture), /network filesystem refused/);
  assert.equal((await stat(path)).mode & 0o777, 0o644);
});
