import { translationApi } from "./translation-api.mjs";
import assert from "node:assert/strict";
import test from "node:test";
import { createRequire } from "node:module";
import { cp, mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const compilerPath = process.env.PASEO_PLUGIN_COMPILER;
assert.ok(
  compilerPath,
  "PASEO_PLUGIN_COMPILER is required; native presentation tests must execute",
);
const require = createRequire(resolve(compilerPath));
const { compilePlugin } = await import(pathToFileURL(resolve(compilerPath)));
const { clientBundle } = await compilePlugin({
  client: fileURLToPath(new URL("../client/presentation.tsx", import.meta.url)),
});
const jsx = (type, props, key) => ({ type, props: props ?? {}, key });
let slots = [],
  cursor = 0,
  activeComponentPath;
const componentSlots = new Map();
const resetHooks = () => {
  slots = [];
  componentSlots.clear();
};
const clipboard = [];
const load = (name) => {
  if (name === "react")
    return {
      useState(initial) {
        const state =
          activeComponentPath === undefined
            ? slots
            : (componentSlots.get(activeComponentPath) ??
              (() => {
                const next = [];
                componentSlots.set(activeComponentPath, next);
                return next;
              })());
        const i = cursor++;
        if (!(i in state)) state[i] = typeof initial === "function" ? initial() : initial;
        return [
          state[i],
          (value) => {
            state[i] = typeof value === "function" ? value(state[i]) : value;
          },
        ];
      },
    };
  if (name === "react/jsx-runtime") return { jsx, jsxs: jsx };
  if (name === "react-native") return { View: "View", Text: "Text", Pressable: "Pressable" };
  if (name === "@getpaseo/plugin/client/ui") return { SettingsAction: "SettingsAction" };
  if (name === "@getpaseo/plugin/client/react-native")
    return {
      ScrollView: "ScrollView",
      copyText: async (text) => {
        clipboard.push(text);
      },
    };
  return require(name);
};
const components = (0, eval)(clientBundle)(load);
const render = (Component, props, reset = true) => {
  if (reset) resetHooks();
  cursor = 0;
  return Component(props);
};
const style = (value) => Object.assign({}, ...[value].flat(Infinity).filter(Boolean));
const nodes = (value, path = "root") => {
  if (Array.isArray(value))
    return value.flatMap((child, index) => nodes(child, `${path}/${index}`));
  if (!value || typeof value !== "object") return [];
  if (typeof value.type === "function") {
    const previousPath = activeComponentPath;
    const previousCursor = cursor;
    const componentPath = `${path}/${value.type.name}:${value.key ?? value.props?.key ?? ""}`;
    activeComponentPath = componentPath;
    cursor = 0;
    const rendered = nodes(value.type(value.props), componentPath);
    activeComponentPath = previousPath;
    cursor = previousCursor;
    return rendered;
  }
  return [value, ...nodes(value.props.children, `${path}/children`)];
};
test("compiled unsupported Goals shows read-only legacy state and history with reload guidance", async (t) => {
  const fixture = await mkdtemp(resolve(tmpdir(), "native-goal-row-"));
  t.after(() => rm(fixture, { recursive: true, force: true }));
  const source = fileURLToPath(new URL("../", import.meta.url));
  for (const directory of ["client", "shared"])
    await cp(resolve(source, directory), resolve(fixture, directory), { recursive: true });
  await writeFile(
    resolve(fixture, "index.client.tsx"),
    'export { WorkflowsPanel, WorktreesPanel } from "./client/workflows";',
  );
  const { clientBundle } = await compilePlugin({ client: resolve(fixture, "index.client.tsx") });
  const reply = {
    available: true,
    sessionId: "fixture-session",
    runtimeEpoch: "fixture-epoch",
    snapshot: {
      serviceEpoch: "fixture-service",
      goal: null,
      idle: true,
      busy: false,
      capabilities: { createPausedGoal: true },
      completedGoals: [],
      limits: {},
      worktrees: [],
    },
  };

  const calls = [];
  let queryOptions,
    queryError = false,
    statusFailure = false,
    statusDeferred;
  const localLoad = (name) => {
    if (name === "react") {
      const react = load(name);
      return {
        ...react,
        useEffect() {},
        useLayoutEffect() {},
        useSyncExternalStore: (_subscribe, get) => get(),
        useRef: (initial) => react.useState(() => ({ current: initial }))[0],
      };
    }
    if (name === "react-native")
      return {
        ...load(name),
        Platform: { OS: "web" },
        Animated: {
          Value: class {
            interpolate() {
              return 0;
            }
          },
          View: "AnimatedView",
        },
        Easing: { linear: (value) => value },
        AccessibilityInfo: {
          isReduceMotionEnabled: async () => true,
          addEventListener: () => ({ remove() {} }),
        },
      };
    if (name === "@getpaseo/plugin") return { defineRpc: (contract) => contract };
    if (name === "@getpaseo/plugin/client")
      return {
        ...translationApi,
        useRpc: (contract) => async (input) => {
          calls.push({ name: contract.name, input });
          if (contract.name === "workflows_status" && statusDeferred) return statusDeferred;
          if (contract.name === "workflows_status" && statusFailure)
            throw new Error("Synthetic workflow status failure");
          return reply;
        },
      };
    if (name === "@getpaseo/plugin/client/ui")
      return {
        SettingsSection: "SettingsSection",
        SettingsCard: "SettingsCard",
        SettingsSelect: "SettingsSelect",
        SettingsAction: "SettingsAction",
      };
    if (name === "@getpaseo/plugin/client/react-native")
      return { ScrollView: "ScrollView", TextInput: "TextInput" };
    if (name === "@tanstack/react-query")
      return {
        useQuery: (options) => {
          if (options.queryKey[0] === "pi-workflows") queryOptions = options;
          return {
            data: reply,
            isPending: false,
            isError: queryError,
            isFetching: false,
            refetch: () => options.queryFn(),
          };
        },
      };
    return load(name);
  };
  const { WorkflowsPanel, WorktreesPanel } = (0, eval)(clientBundle)(localLoad);
  const props = {
    agentId: "agent",
    workspaceId: "workspace",
    host: { id: "host" },
    theme: { colors: palettes[0] },
    layout: { platform: "web", compact: false },
  };
  resetHooks();
  const draw = (panelProps = props) => {
    cursor = 0;
    return nodes(WorkflowsPanel(panelProps));
  };
  const legacySource = { ...props, agentId: "older-agent" };
  queryError = false;
  statusFailure = false;
  reply.available = false;
  reply.sessionId = null;
  reply.runtimeEpoch = null;
  reply.snapshot = null;
  draw(legacySource);
  await queryOptions.queryFn();
  const unsupported = draw(legacySource);
  assert.ok(
    unsupported.some((n) => n.type === "Text" && n.props.children === "This chat runs an older Pi"),
    "an unavailable source with no prior Goals data gets the older-runtime notice",
  );
  assert.equal(
    unsupported.some((n) => n.type === "Text" && n.props.children === "Ship safely"),
    false,
  );
  reply.available = true;
  reply.sessionId = "fixture-session";
  reply.runtimeEpoch = "fixture-epoch";
  reply.snapshot = {
    serviceEpoch: "fixture-service",
    goal: null,
    idle: true,
    busy: false,
    capabilities: { createPausedGoal: true },
    completedGoals: [],
    limits: {},
    worktrees: [],
  };
  resetHooks();
  queryError = true;
  statusFailure = true;
  let all = draw();
  assert.ok(
    all.some(
      (n) =>
        n.type === "Text" &&
        n.props.children === "Workflow connection unavailable. Retrying automatically.",
    ),
  );
  assert.equal(
    all.some((n) => n.type === "Text" && n.props.children === "Ship safely"),
    false,
  );
  queryError = false;
  statusFailure = false;
  await queryOptions.queryFn();
  all = draw();
  assert.equal(
    all.find(
      (n) => n.type === "Pressable" && n.props.accessibilityLabel === "Connect current session",
    ),
    undefined,
    "an initial successful identity binds the current snapshot without an unnecessary confirmation",
  );
  const findButton = (items, label) =>
    items.find((n) => n.type === "Pressable" && n.props.accessibilityLabel === label);
  const completedHeading = (items) =>
    items.filter(
      (n) => n.type === "Pressable" && /^Completed, \d+$/.test(n.props.accessibilityLabel ?? ""),
    );
  const assertReadOnly = (items) => {
    for (const label of [
      "Create",
      "Pause",
      "Resume",
      "Start",
      "Edit",
      "Clear",
      "Clear goal",
      "···",
      "Edit limits",
      "Save task",
    ])
      assert.equal(
        findButton(items, label),
        undefined,
        `${label} must not mutate legacy parent goals`,
      );
    const newGoal = findButton(items, "New goal");
    assert.ok(!newGoal || newGoal.props.disabled, "creating goals needs the current extensions");
    assert.equal(
      items.some(
        (n) =>
          n.type === "Text" &&
          ["Add task", "Pause the goal to add tasks"].includes(n.props.children),
      ),
      false,
      "legacy goals have no checklist editing",
    );
    assert.equal(
      items.some((n) => n.type === "TextInput"),
      false,
      "legacy goals have no editing fields",
    );
    assert.ok(
      items.some(
        (n) =>
          n.type === "Text" &&
          n.props.children === "Reload Pi to enable creation of independent goals.",
      ),
    );
  };
  assertReadOnly(all);
  assert.ok(all.some((n) => n.type === "Text" && n.props.children === "No goals yet"));
  reply.snapshot.goal = {
    id: "goal-1",
    status: "active",
    text: "Ship safely",
    automaticTurns: 2,
    tokensUsed: 120,
    tasks: [],
  };
  all = draw();
  assertReadOnly(all);
  assert.ok(all.some((n) => n.type === "Text" && n.props.children === "Ship safely"));
  findButton(all, "Ship safely").props.onPress();
  all = draw();
  assertReadOnly(all);
  assert.ok(
    all.some(
      (n) =>
        n.type === "Text" &&
        n.props.accessibilityRole === "header" &&
        n.props.children === "Ship safely",
    ),
    "the assigned goal opens its read-only page",
  );
  findButton(all, "Back to goals").props.onPress();
  reply.snapshot.goal.status = "paused";
  reply.snapshot.completedGoals = [
    {
      id: "done-1",
      status: "completed",
      text: "Earlier goal",
      summary: "Done",
      endedAt: 1,
      tasks: [],
    },
  ];
  all = draw();
  assertReadOnly(all);
  assert.equal(completedHeading(all).length, 1, "history control is not duplicated");
  assert.equal(
    all.some((n) => n.type === "Text" && n.props.children === "Earlier goal"),
    false,
    "history starts collapsed",
  );
  completedHeading(all)[0].props.onPress();
  all = draw();
  assertReadOnly(all);
  assert.ok(
    all.some((n) => n.type === "Text" && n.props.children === "Earlier goal"),
    "legacy history still expands",
  );
  assert.equal(
    completedHeading(all)[0].props.accessibilityState.expanded,
    true,
    "the same heading collapses it again",
  );
  assert.equal(
    calls.some((c) => c.name === "workflows_control"),
    false,
    "read-only legacy display never sends mutations",
  );
  const savedGoals = Array.from({ length: 75 }, (_, index) => ({
    id: `00000000-0000-4000-8000-${(index + 1).toString(16).padStart(12, "0")}`,
    revision: 1,
    text: `Saved goal ${index}`,
    status: index === 0 ? "active" : index === 1 ? "paused" : index % 2 ? "cleared" : "complete",
    tasks: [],
    child: null,
    tokenBudget: null,
    tokensUsed: 0,
    automaticTurns: 0,
    noProgressTurns: 0,
    summary: null,
    waiting: null,
  }));
  reply.snapshot.capabilities = { ...reply.snapshot.capabilities, delegatedGoals: true };
  reply.snapshot.delegatedGoals = { version: 1, revision: 1, entries: savedGoals };
  await queryOptions.queryFn();
  all = draw();
  assert.ok(all.some((n) => n.type === "Text" && n.props.children === "Saved goal 0"));
  assert.ok(all.some((n) => n.type === "Text" && n.props.children === "Saved goal 1"));
  const savedHistory = all.find(
    (n) => n.type === "Pressable" && /^Completed, \d+$/.test(n.props.accessibilityLabel ?? ""),
  );
  assert.ok(savedHistory, "more than 50 saved Goals are retained in the real registry view");
  if (!savedHistory.props.accessibilityState.expanded) savedHistory.props.onPress();
  all = draw();
  assert.ok(all.some((n) => n.type === "Text" && n.props.children === "Saved goal 74"));
  const availableSnapshot = reply.snapshot;
  reply.available = false;
  reply.sessionId = null;
  reply.runtimeEpoch = null;
  reply.snapshot = null;
  await queryOptions.queryFn();
  all = draw();
  assert.ok(
    all.some((n) => n.type === "Text" && n.props.children === "Saved goal 74"),
    "an unavailable status keeps the last-good Goals history visible",
  );
  assert.equal(
    all.some((n) => n.type === "Text" && n.props.children === "This chat runs an older Pi"),
    false,
    "a previously loaded source is not replaced by the initial-load notice",
  );
  assert.equal(
    all.some(
      (n) =>
        n.type === "Text" &&
        n.props.children === "Workflow connection unavailable. Retrying automatically.",
    ),
    false,
  );
  reply.available = true;
  reply.sessionId = "fixture-session";
  reply.runtimeEpoch = "fixture-epoch";
  reply.snapshot = availableSnapshot;
  await queryOptions.queryFn();
  resetHooks();
  const drawTrees = () => {
    cursor = 0;
    return nodes(WorktreesPanel(props));
  };
  let trees = drawTrees();
  findButton(trees, "Connect current session")?.props.onPress();
  reply.snapshot.worktreeError =
    "Worktree inventory timed out; open a repository directly for a narrower view.";
  trees = drawTrees();
  assert.equal(
    trees.some((n) => n.type === "Text" && n.props.children === reply.snapshot.worktreeError),
    false,
    "requested timeout copy is hidden",
  );
  assert.equal(
    trees.some((n) => n.type === "Text" && n.props.children === "Show"),
    false,
    "a warning with nothing more to say has no Show toggle",
  );
  assert.equal(
    trees.some(
      (n) =>
        n.type === "Text" && /No .*worktrees|No Git repositories/.test(String(n.props.children)),
    ),
    false,
    "failed inventory is not rendered as complete empty inventory",
  );
  reply.snapshot.worktreeError = "Permission denied reading repository";
  trees = drawTrees();
  assert.ok(
    trees.some((n) => n.type === "Text" && n.props.children === "Show"),
    "unknown warnings keep their details",
  );
  assert.ok(
    trees.some(
      (n) => n.type === "Text" && n.props.children === "Some worktrees couldn't be listed.",
    ),
    "other inventory errors are reported",
  );
  assert.equal(
    trees.some(
      (n) =>
        n.type === "Text" && /No .*worktrees|No Git repositories/.test(String(n.props.children)),
    ),
    false,
    "a partial inventory is not rendered as complete empty inventory",
  );
  assert.equal(
    trees.some((n) => n.type === "Text" && n.props.children === reply.snapshot.worktreeError),
    false,
    "the raw error waits behind Show",
  );
  const show = trees.find(
    (n) =>
      n.type === "Pressable" &&
      nodes(n.props.children).some(
        (child) => child.type === "Text" && child.props.children === "Show",
      ),
  );
  assert.equal(show.props.accessibilityState.expanded, false);
  show.props.onPress();
  trees = drawTrees();
  const raw = trees.find(
    (n) => n.type === "Text" && n.props.children === reply.snapshot.worktreeError,
  );
  assert.ok(raw, "the exact inventory error remains available");
  assert.equal(raw.props.selectable, true);

  reply.snapshot.worktrees = [
    {
      path: "/repo/goal-worktree",
      createdInSession: true,
      repositoryPath: "/repo",
      repositoryLabel: "repo",
      branch: "goal-branch",
      head: "abcdef",
      main: false,
      current: false,
      locked: false,
      stale: false,
      detached: false,
      changedFiles: 0,
    },
  ];
  await queryOptions.queryFn();
  resetHooks();
  all = draw();
  assert.ok(all.some((n) => n.type === "Text" && n.props.children === "Ship safely"));
  let rejectRefresh;
  statusDeferred = new Promise((_resolve, reject) => {
    rejectRefresh = reject;
  });
  const pendingRefresh = queryOptions.queryFn();
  statusDeferred = undefined;
  resetHooks();
  all = draw();
  assert.ok(all.some((n) => n.type === "Text" && n.props.children === "Ship safely"));
  assert.equal(
    all.some(
      (n) =>
        n.type === "Text" &&
        n.props.children === "Workflow connection unavailable. Retrying automatically.",
    ),
    false,
    "a slow refresh keeps the last-good Goal visible",
  );
  rejectRefresh(new Error("Synthetic workflow status failure"));
  await assert.rejects(pendingRefresh, /Synthetic workflow status failure/);
  queryError = true;
  resetHooks();
  all = draw();
  assert.ok(all.some((n) => n.type === "Text" && n.props.children === "Ship safely"));
  assert.equal(
    all.some(
      (n) =>
        n.type === "Text" &&
        n.props.children === "Workflow connection unavailable. Retrying automatically.",
    ),
    false,
    "the last-good Goal stays visible without a connection error",
  );
  resetHooks();
  let staleTrees = drawTrees();
  const goalTreeRow = staleTrees.find(
    (n) =>
      n.type === "Pressable" &&
      n.props.accessibilityHint === "Show checkout details, agent and removal options",
  );
  assert.ok(goalTreeRow);
  goalTreeRow.props.onPress();
  staleTrees = drawTrees();
  const staleRemove = findButton(staleTrees, "Remove…");
  assert.ok(staleRemove);
  assert.equal(
    staleRemove.props.disabled,
    true,
    "destructive controls stay locked after refresh failure",
  );

  const otherSource = { ...props, agentId: "another-agent" };
  resetHooks();
  cursor = 0;
  const otherSourceTree = nodes(WorkflowsPanel(otherSource));
  assert.equal(
    otherSourceTree.some((n) => n.type === "Text" && n.props.children === "Ship safely"),
    false,
    "a different source cannot display the previous source's cached Goal",
  );

  statusFailure = false;
  queryError = false;
  reply.sessionId = "replacement-session";
  reply.runtimeEpoch = "replacement-runtime";
  reply.snapshot = {
    ...reply.snapshot,
    sessionId: "replacement-session",
    serviceEpoch: "replacement-service",
    goal: { ...reply.snapshot.goal, text: "Replacement session goal" },
    completedGoals: [],
    delegatedGoals: { version: 1, revision: 0, entries: [] },
    worktrees: [],
  };
  resetHooks();
  all = draw();
  await queryOptions.queryFn();
  all = draw();
  assert.ok(all.some((n) => n.type === "Text" && n.props.children === "Replacement session goal"));
  assert.equal(
    all.some((n) => n.type === "Text" && n.props.children === "Ship safely"),
    false,
    "a replacement session cannot display the old assigned Goal",
  );
  assert.equal(
    all.some((n) => n.type === "Text" && n.props.children === "Saved goal 74"),
    false,
    "a replacement session cannot display saved Goals cached for the old session",
  );
});

const palettes = [
  {
    foreground: "#eeeeee",
    foregroundMuted: "#999999",
    surface0: "#151619",
    surface1: "#1d1e22",
    surface2: "#28292d",
    border: "#333438",
    statusDanger: "#ef8888",
  },
  {
    foreground: "#202124",
    foregroundMuted: "#6b6e76",
    surface0: "#ffffff",
    surface1: "#f7f7f8",
    surface2: "#ededf0",
    border: "#dddddf",
    statusDanger: "#b73030",
  },
];

for (const [index, colors] of palettes.entries()) {
  test(`compiled native geometry and theme colors are consistent in palette ${index}`, () => {
    const surface = render(components.Surface, { colors, padded: true, children: "Body" });
    assert.equal(style(surface.props.style).borderRadius, 8);
    assert.equal(style(surface.props.style).padding, 12);
    assert.equal(style(surface.props.style).backgroundColor, colors.surface1);
    const heading = render(components.SectionHeading, { colors, title: "Background jobs" });
    const title = nodes(heading).find((n) => n.type === "Text");
    assert.equal(title.props.style.fontSize, 12);
    assert.equal(title.props.style.lineHeight, 18);
    assert.equal(title.props.style.color, colors.foregroundMuted);
    const metadata = render(components.Metadata, { colors, children: "Running · 17s" });
    assert.equal(style(metadata.props.style).color, colors.foregroundMuted);
  });
}

test("compiled row hover, press, disclosure and selection retain the original action", () => {
  const colors = palettes[0];
  let calls = 0;
  const props = {
    colors,
    title: "A long descriptive worker title",
    detail: "Waiting for input",
    expanded: true,
    onPress: () => calls++,
  };
  let row = render(components.NativeRow, props);
  assert.equal(row.props.accessibilityRole, "button");
  assert.equal(row.props.accessibilityState.expanded, true);
  assert.equal(style(row.props.style({ pressed: false })).backgroundColor, "transparent");
  row.props.onHoverIn();
  row = render(components.NativeRow, props, false);
  assert.equal(style(row.props.style({ pressed: false })).backgroundColor, colors.surface1);
  assert.equal(style(row.props.style({ pressed: true })).backgroundColor, colors.surface2);
  row.props.onPress();
  assert.equal(calls, 1);
  const selected = render(components.NativeRow, { ...props, selected: true });
  assert.equal(style(selected.props.style({ pressed: false })).backgroundColor, colors.surface2);
  const disabled = render(components.NativeRow, { ...props, disabled: true });
  assert.equal(disabled.props.disabled, true);
  assert.equal(disabled.props.accessibilityState.disabled, true);
  assert.equal(style(disabled.props.style({ pressed: true })).opacity, 0.5);
});

test("compiled native button keeps danger, disabled and press feedback distinct", () => {
  const colors = palettes[0];
  const button = render(components.NativeButton, {
    colors,
    label: "Stop",
    onPress() {},
    danger: true,
  });
  assert.equal(style(button.props.style({ pressed: true })).backgroundColor, colors.surface2);
  assert.equal(nodes(button).find((n) => n.type === "Text").props.style.color, colors.statusDanger);
  assert.equal(style(button.props.style({ pressed: false })).borderRadius, 8);
});

test("compiled primary action uses host accent tokens and dims only through opacity", () => {
  const colors = { ...palettes[0], accent: "#18774e", accentForeground: "#ffffff" };
  const button = render(components.NativeButton, {
    colors,
    label: "Create",
    onPress() {},
    primary: true,
    disabled: true,
  });
  assert.equal(style(button.props.style({ pressed: false })).backgroundColor, colors.accent);
  assert.equal(style(button.props.style({ pressed: false })).opacity, 0.5);
  assert.equal(
    nodes(button).find((n) => n.type === "Text").props.style.color,
    colors.accentForeground,
  );
});

test("compiled output remains bounded and selectable and copies the exact payload", async () => {
  const text = 'literal JSON {"status":"preserve; punctuation"}\n' + "output\n".repeat(100);
  const tree = render(components.OutputWell, {
    colors: palettes[0],
    text,
    monospace: true,
    platform: "ios",
    maxHeight: 240,
  });
  const all = nodes(tree);
  assert.equal(all.find((n) => n.type === "ScrollView").props.style.maxHeight, 240);
  const body = all.find((n) => n.type === "Text");
  assert.equal(body.props.selectable, true);
  assert.equal(body.props.children, text);
  assert.equal(body.props.style.fontFamily, "Menlo");
  assert.equal(body.props.style.fontSize, 12);
  assert.equal(body.props.style.lineHeight, 18);
  const copy = all.find((n) => n.type === "Pressable" && n.props.accessibilityLabel === "Copy");
  assert.ok(copy);
  copy.props.onPress();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(clipboard.at(-1), text);
});
