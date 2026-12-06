import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { waitForSessionFile } from "../extension/session-file-ready.ts";

const tick = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

test("waits for the first session write and imports once after a long delay", async () => {
  const dir = await mkdtemp(join(tmpdir(), "session-file-ready-"));
  const file = join(dir, "session.jsonl");
  const controller = new AbortController();
  const attempted = new Set([file]);
  let imports = 0;
  try {
    await writeFile(file, "");
    const pending = waitForSessionFile(file, controller.signal).then((ready) => {
      if (ready && attempted.has(file)) imports += 1;
    });
    await tick(2200);
    assert.equal(imports, 0, "an empty session file is not importable");
    await writeFile(file, '{"type":"session"}\n');
    await pending;
    assert.equal(imports, 1);
    if (!attempted.has(file)) imports += 1;
    assert.equal(imports, 1, "duplicate registration does not start another import");
  } finally {
    controller.abort();
    await rm(dir, { recursive: true, force: true });
  }
});

test("cancels the pending file wait on shutdown or session change", async () => {
  const dir = await mkdtemp(join(tmpdir(), "session-file-cancel-"));
  const file = join(dir, "session.jsonl");
  const controller = new AbortController();
  let imports = 0;
  try {
    const pending = waitForSessionFile(file, controller.signal);
    const completion = pending.then((ready) => {
      if (ready) imports += 1;
    });
    controller.abort();
    assert.equal(await pending, false);
    await completion;
    await writeFile(file, '{"type":"session"}\n');
    await tick(150);
    assert.equal(imports, 0);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
