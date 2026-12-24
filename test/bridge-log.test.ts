import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { appendBridgeLog } from "../extension/bridge-log.ts";

test("bridge log appends timestamped lines and rotates once it reaches the limit", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "bridge-log-"));
  try {
    const file = path.join(dir, "nested", "debug.log");
    const now = new Date("2026-01-01T00:00:00.000Z");
    appendBridgeLog(file, "first", 64, now);
    assert.equal(readFileSync(file, "utf8"), "2026-01-01T00:00:00.000Z first\n");
    appendBridgeLog(file, "x".repeat(64), 64, now);
    assert.equal(existsSync(`${file}.1`), false);
    appendBridgeLog(file, "third", 64, now);
    assert.equal(readFileSync(file, "utf8"), "2026-01-01T00:00:00.000Z third\n");
    assert.match(readFileSync(`${file}.1`, "utf8"), /first\n.*x{64}\n$/su);
    for (let i = 0; i < 50; i++) appendBridgeLog(file, "y".repeat(40), 64, now);
    // Two files at most, each bounded by the limit plus one line.
    assert.ok(readFileSync(file).length < 64 + 70);
    assert.ok(readFileSync(`${file}.1`).length < 64 + 70);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("bridge log never throws when the log cannot be written", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "bridge-log-"));
  try {
    const blocker = path.join(dir, "file");
    writeFileSync(blocker, "");
    assert.doesNotThrow(() => appendBridgeLog(path.join(blocker, "sub", "debug.log"), "message"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("name sync warnings are logged regardless of the debug setting", () => {
  const source = readFileSync(new URL("../extension/index.ts", import.meta.url), "utf8");
  assert.match(source, /function diagnosticLog\(message: string\): void \{\n  appendBridgeLog\(/u);
  assert.match(source, /warn: \(message\) => \{\n\s+diagnosticLog\(message\);/u);
});
