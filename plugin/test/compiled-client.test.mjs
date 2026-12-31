import { translationApi } from "./translation-api.mjs";
import assert from "node:assert/strict";
import test from "node:test";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const compilerPath = process.env.PASEO_PLUGIN_COMPILER;
const root = fileURLToPath(new URL("../", import.meta.url));
const require = createRequire(import.meta.url);
const flush = () => new Promise((resolve) => setImmediate(resolve));

test(
  "compiled contribution preserves Pi pills, isolates installations and ignores late results",
  { skip: !compilerPath },
  async () => {
    const { compilePlugin } = await import(pathToFileURL(resolve(compilerPath)));
    const { clientBundle } = await compilePlugin({ client: resolve(root, "index.client.tsx") });
    const load = (name) => {
      if (name === "@getpaseo/plugin")
        return { defineRpc: (contract) => contract, defineSettings: (contract) => contract };
      if (
        [
          "@getpaseo/plugin/client/ui",
          "@getpaseo/plugin/client",
          "@getpaseo/plugin/client/react-native",
          "@tanstack/react-query",
          "react-native",
          "react",
          "react/jsx-runtime",
        ].includes(name)
      )
        return name === "@getpaseo/plugin/client" ? translationApi : {};
      return require(name);
    };
    const contribute = (0, eval)(clientBundle)(load).default;
    const fixtures = [];
    function fixture() {
      let observer;
      let signal;
      const registrations = [];
      const calls = [];
      const client = {
        paseo: {
          config: {
            get: async () => ({ config: { plugins: { "paseo-accounts": { enabled: true } } } }),
          },
          agents: {
            list: async (options) => {
              signal = options.signal;
              return {
                subscription: {
                  subscribe: (value) => {
                    observer ??= value;
                  },
                },
              };
            },
          },
        },
        rpc: (contract, input) =>
          new Promise((resolve) => calls.push({ contract, input, resolve })),
        addSidebarHeaderItem: () => () => {},
        addScreen: () => () => {},
        openScreen() {},
        addWorkspacePanel: () => () => {},
        addCommandCenterItem: () => () => {},
        addComposerPill: (input) => {
          const registration = {
            input,
            updates: [],
            removed: false,
            update(patch) {
              assert.equal(this.removed, false);
              this.updates.push(patch);
            },
            remove() {
              this.removed = true;
            },
          };
          registrations.push(registration);
          return registration;
        },
      };
      const cleanup = contribute(client);
      const result = {
        registrations,
        calls,
        cleanup,
        get observer() {
          return observer;
        },
        get signal() {
          return signal;
        },
      };
      fixtures.push(result);
      return result;
    }
    const pi = { id: "same-agent", workspaceId: "workspace", provider: "pi", archivedAt: null };
    const good = {
      available: true,
      enabled: true,
      sessionId: "session",
      runtimeEpoch: "epoch",
      reason: null,
    };
    try {
      const a = fixture();
      const b = fixture();
      await flush();
      a.observer.snapshot({
        entries: [
          { agent: pi },
          { agent: { ...pi, id: "claude", provider: "claude" } },
          { agent: { ...pi, id: "archived", archivedAt: "date" } },
        ],
      });
      b.observer.snapshot({ entries: [{ agent: pi }] });
      assert.equal(a.registrations.length, 0, "the pill waits for the operator");
      assert.equal(a.calls.length, 1);
      assert.equal(a.calls[0].contract.name, "permission_gate_status");
      a.calls[0].resolve(good);
      b.calls[0].resolve({ ...good, enabled: false });
      await flush();
      assert.equal(a.registrations.length, 1);
      assert.equal(b.registrations.length, 1);
      assert.equal(a.registrations[0].input.button.label, "Dangerous ask");
      assert.equal(b.registrations[0].input.button.label, "Full access");
      a.observer.update({
        type: "agent_update",
        payload: { kind: "upsert", agent: { ...pi, title: "Streaming" } },
      });
      assert.equal(a.registrations.length, 1, "ordinary updates must not rebuild the pill");
      a.observer.update({
        type: "agent_update",
        payload: { kind: "upsert", agent: { ...pi, workspaceId: null } },
      });
      assert.equal(a.registrations[0].removed, true);
      assert.equal(
        b.registrations[0].removed,
        false,
        "installations must have separate registrations",
      );
      a.observer.snapshot({ entries: [{ agent: pi }] });
      const pending = a.calls.at(-1);
      a.cleanup();
      pending.resolve(good);
      await flush();
      assert.equal(a.registrations.length, 1, "late result after cleanup must not add a pill");
      assert.equal(a.signal.aborted, true);
      assert.equal(b.registrations[0].removed, false);
      const c = fixture();
      await flush();
      const native = { ...pi, availableModes: [{ id: "pi-prompts-on" }, { id: "pi-prompts-off" }] };
      c.observer.snapshot({ entries: [{ agent: native }] });
      assert.equal(c.registrations.length, 0, "native mode dropdown replaces the fallback pill");
      assert.equal(c.calls.length, 0, "no redundant permission polling when native modes exist");
      c.observer.update({ type: "agent_update", payload: { kind: "upsert", agent: pi } });
      assert.equal(c.calls.length, 1, "fallback polls again when native modes disappear");
      c.observer.update({ type: "agent_update", payload: { kind: "upsert", agent: native } });
      c.calls[0].resolve(good);
      await flush();
      assert.equal(c.registrations.length, 0, "late fallback RPC cannot add a pill");
      const d = fixture();
      await flush();
      d.observer.snapshot({ entries: [{ agent: pi }] });
      d.calls[0].resolve({ available: false, enabled: null, sessionId: null, runtimeEpoch: null });
      await flush();
      assert.equal(d.registrations.length, 0, "no pill without a permission operator");
    } finally {
      for (const fixture of fixtures) fixture.cleanup();
    }
  },
);
