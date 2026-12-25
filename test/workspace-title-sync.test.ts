import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { test } from "node:test";
import { CanonicalNameSync } from "../extension/canonical-name-sync.ts";

// Exercise the real extension callbacks without starting Pi, importing sessions,
// or opening a connection to a running Paseo daemon.
const source = stripTypeScriptTypes(
  readFileSync(new URL("../extension/index.ts", import.meta.url), "utf8"),
);
const workspaceStart = source.indexOf("const WORKSPACE_TITLE_TIMEOUT_MS");
const workspaceEnd = source.indexOf("function pushAgentConfigToPaseo(", workspaceStart);
assert(workspaceStart >= 0 && workspaceEnd > workspaceStart);
const writeStart = source.indexOf("write: async (name, updateAgent) => {");
const writeEnd = source.indexOf("\n      },", writeStart);
assert(writeStart >= 0 && writeEnd > writeStart);

function fixture({
  fetched = { agent: { workspaceId: null } },
  result = { accepted: true },
  connected = true,
  failure,
  titleLatencyMs = 0,
}: {
  fetched?: any;
  result?: any;
  connected?: boolean;
  failure?: Error;
  titleLatencyMs?: number;
} = {}) {
  const requests: any[] = [];
  const warnings: string[] = [];
  let closes = 0;
  let record = { displayName: "Initial Name", revision: 1 };
  const connection = {
    // Model the connection's per-request timeout (default 5 s) against a
    // simulated Paseo latency without waiting in real time.
    async request(build: (requestId: string) => any, timeoutMs = 5000) {
      const message = build("request-id");
      requests.push(message);
      if (message.type === "update_agent_request") return { accepted: true };
      if (failure) throw failure;
      if (message.type === "workspace.title.set.request" && titleLatencyMs > timeoutMs)
        throw new Error("Paseo request timeout");
      return message.type === "fetch_agent_request" ? fetched : result;
    },
    close() {
      closes++;
    },
  };
  const setTitle = new Function(
    "openPaseoWs",
    "debugLog",
    `${source.slice(workspaceStart, workspaceEnd)}; return setPaseoWorkspaceTitle;`,
  )(
    () => (connected ? connection : null),
    () => {},
  );
  const write = new Function(
    "connection",
    "agentId",
    "isCurrent",
    "setPaseoWorkspaceTitle",
    `return (${source.slice(writeStart + "write: ".length, writeEnd)}\n});`,
  )(connection, "background-agent", () => true, setTitle);
  const sync = new CanonicalNameSync({
    authority: {
      get: () => record,
      rename: () => {
        throw new Error("No external rename expected");
      },
    },
    isCurrent: () => true,
    write,
    warn: (message) => warnings.push(message),
  });
  return {
    sync,
    setTitle,
    requests,
    warnings,
    closes: () => closes,
    rename() {
      record = { displayName: "Renamed Agent", revision: record.revision + 1 };
      sync.changed();
    },
  };
}

test("renaming an agent without a workspace updates its name without warning or a workspace write", async () => {
  for (const workspaceId of [null, undefined]) {
    const f = fixture({ fetched: { agent: { workspaceId }, error: null } });
    f.sync.observe("Initial Name");
    await f.sync.settled();
    f.rename();
    await f.sync.settled();
    assert.deepEqual(f.warnings, []);
    assert.deepEqual(
      f.requests.map((request) => request.type),
      ["fetch_agent_request", "update_agent_request", "fetch_agent_request"],
    );
    assert.equal(f.requests[1].name, "Renamed Agent");
    assert.equal(f.requests[1].agentId, "background-agent");
    assert.equal(f.closes(), 2);
    f.sync.close();
  }
});

test("real workspace title failures preserve their cause in one warning line", async () => {
  for (const [options, cause] of [
    [{ connected: false }, "Not connected to Paseo"],
    [
      { fetched: { agent: null, error: "Access denied" } },
      "Could not fetch Paseo agent: Access denied",
    ],
    [{ fetched: { agent: null, error: null } }, "Paseo agent not found: background-agent"],
    [
      {
        fetched: { agent: { workspaceId: "workspace-id" } },
        result: { accepted: false, error: "Workspace not found" },
      },
      "Paseo rejected the workspace title: Workspace not found",
    ],
    [
      { failure: new Error("Paseo request\ntimeout") },
      "Workspace title update failed: Paseo request timeout",
    ],
  ] as const) {
    const f = fixture(options);
    f.sync.observe(null);
    await f.sync.settled();
    assert.deepEqual(f.warnings, [`Task name synchronization failed: ${cause}`]);
    assert.equal(f.requests[0].type, "update_agent_request");
    assert.equal(f.closes(), options.connected === false ? 0 : 1);
    f.sync.close();
  }
});

test("workspace titles tolerate slow Paseo responses and are not resent unchanged", async () => {
  const f = fixture({ fetched: { agent: { workspaceId: "workspace-id" } }, titleLatencyMs: 6600 });
  f.sync.observe(null);
  await f.sync.settled();
  assert.deepEqual(f.warnings, []);
  // A later sync of the same name (e.g. after reconnect) does not rewrite it.
  assert.equal(await f.setTitle("background-agent", "Initial Name"), null);
  const titleSets = f.requests.filter((request) => request.type === "workspace.title.set.request");
  assert.equal(titleSets.length, 1);
  assert.equal(titleSets[0].title, "Initial Name");
  f.sync.close();
});

test("a workspace title timeout is reported as Paseo taking too long", async () => {
  const f = fixture({
    fetched: { agent: { workspaceId: "workspace-id" } },
    titleLatencyMs: 20_000,
  });
  f.sync.observe(null);
  await f.sync.settled();
  assert.deepEqual(f.warnings, [
    "Task name synchronization failed: Paseo took too long to set the title (no response within 15 s)",
  ]);
  f.sync.close();
});
