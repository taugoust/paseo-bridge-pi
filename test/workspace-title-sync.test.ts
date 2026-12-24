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
const workspaceStart = source.indexOf("async function setPaseoWorkspaceTitle(");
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
}: {
  fetched?: any;
  result?: any;
  connected?: boolean;
  failure?: Error;
} = {}) {
  const requests: any[] = [];
  const warnings: string[] = [];
  let closes = 0;
  let record = { displayName: "Initial Name", revision: 1 };
  const connection = {
    async request(build: (requestId: string) => any) {
      const message = build("request-id");
      requests.push(message);
      if (message.type === "update_agent_request") return { accepted: true };
      if (failure) throw failure;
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
    assert.deepEqual(f.warnings, [`Task name synchronization unavailable: ${cause}`]);
    assert.equal(f.requests[0].type, "update_agent_request");
    assert.equal(f.closes(), options.connected === false ? 0 : 1);
    f.sync.close();
  }
});
