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
  "compiled Worktrees view shows the spinner only before the first list and keeps repository errors as warnings",
  { skip: !compilerPath },
  async (t) => {
    const { compilePlugin } = await import(pathToFileURL(resolve(compilerPath)));
    const fixture = await mkdtemp(resolve(tmpdir(), "worktrees-loading-ui-"));
    t.after(() => rm(fixture, { recursive: true, force: true }));
    for (const directory of ["client", "shared"])
      await cp(resolve(root, directory), resolve(fixture, directory), { recursive: true });
    await writeFile(
      resolve(fixture, "index.client.tsx"),
      'export { WorktreesSection, WorkflowsSection } from "./client/workflows";',
    );
    const { clientBundle } = await compilePlugin({ client: resolve(fixture, "index.client.tsx") });
    const jsx = (type, props) => (typeof type === "function" ? type(props) : { type, props });
    let statusResult,
      options,
      poll,
      pending = true;
    const calls = [];
    const load = (name) => {
      if (name === "@getpaseo/plugin") return { defineRpc: (contract) => contract };
      if (name === "@getpaseo/plugin/client")
        return {
          ...translationApi,
          useRpc: (contract) =>
            contract.name === "workflows_status"
              ? async (input) => {
                  calls.push(input);
                  return statusResult;
                }
              : async () => ({}),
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
          useState: (initial) => [typeof initial === "function" ? initial() : initial, () => {}],
        };
      if (name === "react/jsx-runtime") return { jsx, jsxs: jsx };
      if (name === "@tanstack/react-query")
        return {
          useQuery: (value) => {
            options = value;
            poll = value.refetchInterval?.({ state: { data: statusResult } })
              ? value.queryFn
              : undefined;
            return { isError: false, isPending: pending };
          },
        };
      return require(name);
    };
    const { WorktreesSection, WorkflowsSection } = (0, eval)(clientBundle)(load);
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
    const render = () => nodes(WorktreesSection(props));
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
    const assertLoading = (tree) => {
      const spinners = tree.filter((node) => node.type === "ActivityIndicator");
      assert.equal(spinners.length, 1);
      assert.equal(spinners[0].props.size, 28);
      assert.equal(spinners[0].props.color, colors.foregroundMuted);
      assert.equal(spinners[0].props.accessibilityRole, "progressbar");
      assert.ok(
        tree.some(
          (node) =>
            node.props?.children === spinners[0] &&
            node.props?.style?.alignItems === "center" &&
            node.props?.style?.justifyContent === "center",
        ),
      );
    };
    WorkflowsSection(props);
    await options.queryFn();
    assert.equal(calls.at(-1).includeWorktrees, false);
    assertLoading(render());
    pending = false;
    await options.queryFn();
    assert.equal(calls.at(-1).includeWorktrees, true);
    let tree = render();
    assertLoading(tree);
    assert.ok(
      !tree.some((node) => node.type === "Icon" && node.props?.name === "TriangleAlert"),
      "loading alone does not render a warning",
    );

    statusResult.snapshot.worktrees = [
      {
        path: "/repo/worker",
        branch: "worker",
        createdInSession: true,
        changedFiles: 0,
      },
    ];
    for (const worktreeLoading of [true, false]) {
      statusResult.snapshot.worktreeLoading = worktreeLoading;
      const starts = calls.length;
      await poll();
      assert.equal(calls.length, starts + 1);
      tree = render();
      assert.ok(tree.some((node) => node.props?.accessibilityLabel === "worker"));
      assert.ok(!tree.some((node) => node.type === "ActivityIndicator"));
      assert.ok(!tree.some((node) => node.type === "Icon" && node.props?.name === "TriangleAlert"));
    }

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
    assert.ok(!tree.some((node) => node.type === "ActivityIndicator"));
    statusResult.snapshot.worktrees = [];
    await options.queryFn();
    tree = render();
    assert.ok(!tree.some((node) => node.type === "ActivityIndicator"), "loaded once, no spinner");
    assert.ok(tree.some((node) => node.type === "Icon" && node.props?.name === "TriangleAlert"));

    // A periodic refresh of an empty list keeps the empty state instead of the spinner.
    statusResult.snapshot.worktreeError = null;
    for (const worktreeLoading of [true, false, true]) {
      statusResult.snapshot.worktreeLoading = worktreeLoading;
      await options.queryFn();
      tree = render();
      assert.ok(!tree.some((node) => node.type === "ActivityIndicator"));
      assert.ok(tree.some((node) => node.props?.children === "No worktrees from this chat"));
    }
  },
);
