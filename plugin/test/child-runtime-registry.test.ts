import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  readPrivateChildRuntimes,
  recheckPrivateChildRuntimes,
} from "../server/child-runtime-registry.ts";
import { readDescendants } from "../server/subagent-descendants.ts";

async function fixture(t: any) {
  const home = await fs.mkdtemp(join(tmpdir(), "child-registry-"));
  const previous = process.env.HOME;
  process.env.HOME = home;
  const directory = join(home, ".pi/paseo-bridge/runtimes");
  await fs.mkdir(directory, { recursive: true, mode: 0o700 });
  t.after(async () => {
    if (previous === undefined) delete process.env.HOME;
    else process.env.HOME = previous;
    await fs.rm(home, { recursive: true, force: true });
  });
  const put = async (name: string, value: any) =>
    fs.writeFile(join(directory, name + ".json"), JSON.stringify(value), { mode: 0o600 });
  return { directory, put };
}
function observe(t: any) {
  const originalOpen = fs.open,
    originalRead = fs.readdir;
  let opened = 0,
    closed = 0,
    active = 0,
    max = 0,
    scans = 0;
  fs.open = (async (...args: any[]) => {
    const file = await (originalOpen as any)(...args);
    opened++;
    max = Math.max(max, ++active);
    const close = file.close.bind(file);
    file.close = async () => {
      try {
        await close();
      } finally {
        closed++;
        active--;
      }
    };
    return file;
  }) as typeof fs.open;
  fs.readdir = (async (...args: any[]) => {
    scans++;
    return (originalRead as any)(...args);
  }) as typeof fs.readdir;
  syncBuiltinESMExports();
  t.after(() => {
    fs.open = originalOpen;
    fs.readdir = originalRead;
    syncBuiltinESMExports();
  });
  return () => ({ opened, closed, active, max, scans });
}

test("one bounded parallel snapshot; final check reopens only exposed records without enumerating again", async (t) => {
  const f = await fixture(t);
  for (let i = 0; i < 80; i++)
    await f.put(String(i), { runtimeId: `runtime-${i}`, lifecycle: "active" });
  const counts = observe(t);
  const initial = await readPrivateChildRuntimes();
  assert.equal(initial.length, 80);
  assert.ok(counts().max > 1 && counts().max <= 16);
  assert.deepEqual(counts(), { opened: 80, closed: 80, active: 0, max: counts().max, scans: 1 });
  await f.put("5", { runtimeId: "runtime-5", lifecycle: "exited" });
  const checked = await recheckPrivateChildRuntimes(initial, [{ runtimeId: "runtime-5" }]);
  assert.equal(checked[0].lifecycle, "exited", "final ownership is not cached");
  assert.equal(counts().scans, 1);
  assert.equal(counts().opened, 81);
  assert.deepEqual(await recheckPrivateChildRuntimes(initial, []), []);
  assert.equal(counts().opened, 81);
});

test("ownership changed during traversal drops the exposed edge without rescanning", async (t) => {
  const f = await fixture(t);
  const source = {
    agentId: "root",
    workspaceId: "workspace",
    sessionId: "session",
    runtimeEpoch: "00000000-0000-4000-8000-000000000001",
  };
  const row = {
    taskId: "task",
    childId: "child",
    groupId: "group",
    attempt: 1,
    runtimeId: "runtime",
  };
  const record = {
    ...row,
    managed: true,
    lifecycle: "active",
    parentSessionId: "session",
    agentId: "worker",
    workspaceId: "workspace",
    pid: 1,
    processStartToken: "fixture",
  };
  await f.put("worker", record);
  const counts = observe(t);
  const initial = await readPrivateChildRuntimes();
  const tree = await readDescendants(
    { state: "available", sessionId: "session", items: [row] },
    source,
    initial,
    {
      descriptor: async () => ({
        version: 1,
        agentId: "worker",
        sessionId: "child-session",
        runtimeEpoch: source.runtimeEpoch,
        capability: "a".repeat(64),
        socketPath: "/private.sock",
      }),
      read: async () => {
        await f.put("worker", { ...record, parentSessionId: "other-owner" });
        return {
          state: "available",
          sessionId: "child-session",
          items: [{ ...row, taskId: "grandchild" }],
        };
      },
      verify: async () => {},
      records: (budget, rows) => recheckPrivateChildRuntimes(initial, rows, () => budget.check()),
      token: () => "fixture",
    },
  );
  assert.equal(counts().scans, 1);
  assert.equal(tree.items.length, 1);
  assert.equal(tree.items[0].paseoAgentId, undefined);
  assert.equal(tree.hierarchyPartial, true);
});

test("selective verification includes every initial duplicate for the exposed runtime", async (t) => {
  const f = await fixture(t);
  await f.put("a", { runtimeId: "same", pid: 1 });
  await f.put("b", { runtimeId: "same", pid: 2 });
  const snapshot = await readPrivateChildRuntimes();
  assert.equal((await recheckPrivateChildRuntimes(snapshot, [{ runtimeId: "same" }])).length, 2);
});

for (const unsafe of ["permissions", "hardlink", "symlink", "oversized", "not-object", "changed"]) {
  test(`parallel read rejects ${unsafe} and drains opened handles`, async (t) => {
    const f = await fixture(t);
    for (let i = 0; i < 40; i++) await f.put(String(i), { runtimeId: String(i) });
    const path = join(f.directory, "0.json");
    if (unsafe === "permissions") await fs.chmod(path, 0o644);
    if (unsafe === "hardlink") await fs.link(path, join(f.directory, "linked.json"));
    if (unsafe === "symlink") {
      await fs.unlink(path);
      await fs.symlink(join(f.directory, "1.json"), path);
    }
    if (unsafe === "oversized") await fs.writeFile(path, " ".repeat(16385));
    if (unsafe === "not-object") await fs.writeFile(path, "[]");
    const counts = observe(t);
    if (unsafe === "changed") {
      const original = fs.open;
      fs.open = (async (...args: any[]) => {
        const file = await (original as any)(...args);
        if (args[0] === path) {
          const stat = file.stat.bind(file);
          let calls = 0;
          file.stat = async () => {
            const result = await stat();
            if (++calls === 2) result.mtimeMs++;
            return result;
          };
        }
        return file;
      }) as typeof fs.open;
      syncBuiltinESMExports();
    }
    await assert.rejects(readPrivateChildRuntimes());
    assert.equal(counts().active, 0);
    assert.equal(counts().opened, counts().closed);
    assert.ok(counts().max <= 16);
  });
}
test("budget exhaustion retains per-file checks and closes every handle", async (t) => {
  const f = await fixture(t);
  for (let i = 0; i < 40; i++) await f.put(String(i), {});
  const counts = observe(t);
  let checks = 0;
  await assert.rejects(
    readPrivateChildRuntimes(() => {
      if (++checks > 22) throw new Error("expired");
    }),
    /expired/,
  );
  assert.equal(counts().opened, counts().closed);
  assert.equal(counts().active, 0);
});
