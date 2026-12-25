import assert from "node:assert/strict";
import test, { after } from "node:test";
import { cp, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const compilerPath = process.env.PASEO_PLUGIN_COMPILER;
assert.ok(compilerPath, "PASEO_PLUGIN_COMPILER is required");
const require = createRequire(resolve(compilerPath));
const { compilePlugin } = await import(pathToFileURL(resolve(compilerPath)));
const fixture = await mkdtemp(resolve(tmpdir(), "worker-interactions-"));
after(() => rm(fixture, { recursive: true, force: true }));
await cp(fileURLToPath(new URL("../shared", import.meta.url)), resolve(fixture, "shared"), {
  recursive: true,
});
await writeFile(
  resolve(fixture, "index.server.ts"),
  'import { foregroundTaskResponseSchema } from "./shared/foreground-tasks"; export default function schemas() { return { foregroundTaskResponseSchema }; }',
);
const { serverBundle } = await compilePlugin({ server: resolve(fixture, "index.server.ts") });
const { foregroundTaskResponseSchema } = (0, eval)(serverBundle)((name) =>
  name === "@getpaseo/plugin" ? { defineRpc: (value) => value } : require(name),
).default();

const task = {
  taskId: "task-1",
  childId: "child-1",
  workerEpoch: "worker-1",
  groupId: "subagent-job-aaaaaaaaaaaaaaaaaaaaaaaa",
  attempt: 1,
  title: "Pi Auto VM worker",
  status: "waiting-permission",
  createdAt: "now",
  updatedAt: "now",
  pendingInteractions: 1,
  canPrompt: true,
  canStop: true,
};
const response = (title) => ({
  protocol: 1,
  state: "available",
  sessionId: "session",
  epoch: "epoch",
  view: {
    task,
    messages: [],
    interactions: [
      {
        id: "interaction-1",
        workerEpoch: "worker-1",
        createdAt: "now",
        request: {
          kind: "permission",
          title,
          options: ["Deny", "Allow"],
          detail: "Command:\nrm -rf build",
        },
      },
    ],
    truncated: false,
  },
});

test("an AgentSH permission title up to the producer's 2048-byte bound reaches the Work view", () => {
  // AgentSH titles may be 1024 bytes; the worker-interaction producer accepts 2048.
  assert.equal(foregroundTaskResponseSchema.safeParse(response("t".repeat(1024))).success, true);
  assert.equal(foregroundTaskResponseSchema.safeParse(response("t".repeat(2048))).success, true);
  assert.equal(foregroundTaskResponseSchema.safeParse(response("t".repeat(2049))).success, false);
});
