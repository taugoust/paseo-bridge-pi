import { translationApi } from "./translation-api.mjs";
import assert from "node:assert/strict";
import test from "node:test";
import { createRequire } from "node:module";
import { cp, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const compilerPath = process.env.PASEO_PLUGIN_COMPILER;
const root = fileURLToPath(new URL("../", import.meta.url));
const require = createRequire(compilerPath ? resolve(compilerPath) : import.meta.url);

test(
  "compiled Worktrees view shows loading separately and keeps repository errors as warnings",
  { skip: !compilerPath },
  async (t) => {
    const { compilePlugin } = await import(pathToFileURL(resolve(compilerPath)));
    const fixture = await mkdtemp(resolve(tmpdir(), "worktrees-loading-ui-"));
    t.after(() => rm(fixture, { recursive: true, force: true }));
    for (const directory of ["client", "shared"])
      await cp(resolve(root, directory), resolve(fixture, directory), { recursive: true });
    await writeFile(
      resolve(fixture, "index.client.tsx"),
      'export { WorktreesSection } from "./client/workflows";',
    );
    const { clientBundle } = await compilePlugin({ client: resolve(fixture, "index.client.tsx") });
    const jsx = (type, props) => (typeof type === "function" ? type(props) : { type, props });
    let statusResult,
      options,
      stateIndex = 0;
    const slots = [];
    const load = (name) => {
      if (name === "@getpaseo/plugin") return { defineRpc: (contract) => contract };
      if (name === "@getpaseo/plugin/client")
        return {
          ...translationApi,
          useRpc: (contract) =>
            contract.name === "workflows_status" ? async () => statusResult : async () => ({}),
        };
      if (name === "@getpaseo/plugin/client/ui")
        return { SettingsSelect: "SettingsSelect", Modal: "Modal" };
      if (name === "@getpaseo/plugin/client/react-native")
        return { Icon: "Icon", ScrollView: "ScrollView", TextInput: "TextInput" };
      if (name === "react-native")
        return {
          ActivityIndicator: "ActivityIndicator",
          Pressable: "Pressable",
          Text: "Text",
          View: "View",
        };
      if (name === "react")
        return {
          useEffect() {},
          useRef: (initial) => ({ current: initial }),
          useState: (initial) => {
            const index = stateIndex++;
            if (!(index in slots))
              slots[index] = typeof initial === "function" ? initial() : initial;
            return [slots[index], (value) => (slots[index] = value)];
          },
        };
      if (name === "react/jsx-runtime") return { jsx, jsxs: jsx };
      if (name === "@tanstack/react-query")
        return {
          useQuery: (value) => {
            options = value;
            return { isError: false };
          },
        };
      return require(name);
    };
    const { WorktreesSection } = (0, eval)(clientBundle)(load);
    const colors = {
      foreground: "#fff",
      foregroundMuted: "#aaa",
      statusDanger: "#f00",
      surface0: "#111",
      surface1: "#222",
      surface2: "#333",
      border: "#444",
      accent: "#0af",
      statusWarning: "#fa0",
      statusSuccess: "#0f0",
      accentForeground: "#000",
    };
    const props = {
      host: { id: "host" },
      agentId: "agent",
      workspaceId: "workspace",
      theme: { colors },
      layout: { platform: "web", compact: false },
    };
    const nodes = (node) =>
      !node || typeof node !== "object"
        ? []
        : [node, ...[node.props?.children].flat(Infinity).flatMap(nodes)];
    const render = () => {
      stateIndex = 0;
      return nodes(WorktreesSection(props));
    };
    statusResult = {
      available: true,
      sessionId: "session",
      runtimeEpoch: "runtime",
      snapshot: {
        serviceEpoch: "service",
        sessionId: "session",
        worktrees: [],
        worktreeLoading: true,
        worktreeError: "Still loading some worktrees. Showing what was found so far.",
        worktreeContainer: false,
        worktreeRepositoryCount: 0,
        completedGoals: [],
        protectedPaths: [],
        busy: false,
      },
    };
    render();
    await options.queryFn();
    let tree = render();
    assert.ok(
      tree.some((node) => node.type === "ActivityIndicator"),
      "loading renders a spinner",
    );
    assert.ok(
      !tree.some((node) => node.type === "Icon" && node.props?.name === "TriangleAlert"),
      "loading alone does not render a warning",
    );

    statusResult = {
      ...statusResult,
      snapshot: {
        ...statusResult.snapshot,
        worktreeLoading: false,
        worktreeError:
          "Cannot list worktrees for /repo: permission denied\nWorktree discovery timed out",
      },
    };
    render();
    await options.queryFn();
    tree = render();
    assert.ok(
      tree.some((node) => node.type === "Icon" && node.props?.name === "TriangleAlert"),
      "a repository read failure remains a warning",
    );
    assert.ok(
      tree.some((node) => node.type === "ActivityIndicator"),
      "a loading notice on a later error line still shows progress",
    );
  },
);
