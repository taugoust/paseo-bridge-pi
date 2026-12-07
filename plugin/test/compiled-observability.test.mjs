import { translationApi } from "./translation-api.mjs";
import assert from "node:assert/strict";
import test from "node:test";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
const require = createRequire(import.meta.url),
  root = fileURLToPath(new URL("../", import.meta.url));
test(
  "shipped contribution omits retired Activity and delegates Accounts while keeping Work as the workspace destination",
  { skip: !process.env.PASEO_PLUGIN_COMPILER },
  async () => {
    const { compilePlugin } = await import(
      pathToFileURL(resolve(process.env.PASEO_PLUGIN_COMPILER))
    );
    const { clientBundle } = await compilePlugin({ client: resolve(root, "index.client.tsx") });
    const observers = [],
      panels = [],
      pills = [],
      headers = [],
      calls = [],
      opened = [];
    const load = (name) => {
      if (name === "@getpaseo/plugin") return { defineRpc: (x) => x, defineSettings: (x) => x };
      if (
        [
          "react",
          "react/jsx-runtime",
          "react-native",
          "@getpaseo/plugin/client",
          "@getpaseo/plugin/client/ui",
          "@getpaseo/plugin/client/react-native",
          "@tanstack/react-query",
        ].includes(name)
      )
        return name === "@getpaseo/plugin/client" ? translationApi : {};
      return require(name);
    };
    const stop = (0, eval)(clientBundle)(load).default({
      paseo: {
        config: {
          get: async () => ({ config: { plugins: { "paseo-accounts": { enabled: true } } } }),
        },
        agents: {
          list: async () => ({
            subscription: { subscribe: (observer) => observers.push(observer) },
          }),
        },
      },
      rpc: async (contract, input) => {
        calls.push({ name: contract.name, input });
        return { available: false };
      },
      addScreen: () => () => {},
      addWorkspacePanel: (panel) => {
        panels.push(panel);
        return () => {};
      },
      addCommandCenterItem: () => () => {},
      addHeaderButton: (header) => {
        headers.push(header);
        return { update() {}, remove() {} };
      },
      addComposerPill: (pill) => {
        pills.push(pill);
        return { update() {}, remove() {} };
      },
      openPanel: (id, target) => opened.push({ id, target }),
    });
    try {
      await new Promise((resolve) => setImmediate(resolve));
      observers.forEach((observer) =>
        observer.snapshot({ entries: [{ agent: { id: "a", workspaceId: "w", provider: "pi" } }] }),
      );
      assert.ok(!panels.some((p) => p.id === "pi-activity"));
      assert.ok(!pills.some((p) => p.id === "pi-activity"));
      assert.ok(
        !headers.some((p) => p.id === "pi-accounts"),
        "external Accounts owns this control when enabled",
      );
      assert.ok(
        !calls.some((c) => /observability|account_controls/.test(c.name)),
        "retired Activity and delegated Accounts do not query in the background",
      );
      const work = pills.find((p) => p.id === "work");
      assert.equal(work.button.behavior.kind, "action");
      work.button.behavior.onPress();
      assert.deepEqual(opened, [
        { id: "work", target: { workspaceId: "w", location: "workspace" } },
      ]);
      assert.equal(panels.find((p) => p.id === "work").context, "workspace");
    } finally {
      stop();
    }
  },
);
