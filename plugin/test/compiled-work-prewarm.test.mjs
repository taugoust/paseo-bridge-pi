import test from "node:test";
import { translationApi } from "./translation-api.mjs";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import { writeFile, rm } from "node:fs/promises";

// Real React Query observers/cache; only the host's component/native boundary is
// reduced. Renders are explicit so a deferred continuation cannot finish early.
function renderer() {
  const instances = new Map();
  let active, cursor;
  const hooks = {
    useState(initial) {
      const i = cursor++;
      if (!(i in active)) active[i] = typeof initial === "function" ? initial() : initial;
      const owner = active;
      return [
        owner[i],
        (value) => {
          owner[i] = typeof value === "function" ? value(owner[i]) : value;
        },
      ];
    },
    useRef(initial) {
      return hooks.useState(() => ({ current: initial }))[0];
    },
    useEffect(effect, deps) {
      const ref = hooks.useRef();
      if (!ref.current || deps?.some((value, i) => value !== ref.current.deps[i])) {
        ref.current?.cleanup?.();
        ref.current = { deps, cleanup: effect() };
      }
    },
    useMemo(fn) {
      return fn();
    },
    useCallback(fn) {
      return fn;
    },
  };
  const jsx = (type, props, key) => ({ type, props: props ?? {}, key });
  function visit(node, path = "root") {
    if (Array.isArray(node))
      return node.map((child, i) => visit(child, `${path}/${child?.key ?? i}`));
    if (!node || typeof node !== "object") return node;
    if (typeof node.type === "function") {
      path += "/" + node.type.name;
      if (!instances.has(path)) instances.set(path, []);
      active = instances.get(path);
      cursor = 0;
      return visit(node.type(node.props), path);
    }
    return {
      ...node,
      props: { ...node.props, children: visit(node.props.children, path + "/children") },
    };
  }
  return { hooks, jsx, render: (Component, props) => visit(jsx(Component, props)) };
}
const text = (node) =>
  typeof node === "string"
    ? node
    : Array.isArray(node)
      ? node.map(text).join(" ")
      : text(node?.props?.children ?? []);
const deferred = () => {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
};
const drain = async () => {
  for (let i = 0; i < 10; i++) await new Promise(setImmediate);
};

test("Work retains Agents rows across pagination and a failed refresh", async (t) => {
  const compiler = process.env.PASEO_PLUGIN_COMPILER;
  assert.ok(compiler);
  const require = createRequire(compiler);
  assert.ok(
    process.env.PASEO_QUERY_CORE,
    "Set PASEO_QUERY_CORE to the client's pinned TanStack query-core",
  );
  const { QueryClient, QueryObserver } = require(process.env.PASEO_QUERY_CORE);
  const { defineSettings } = require("@getpaseo/plugin");
  const { compilePlugin } = await import(pathToFileURL(compiler));
  const entry = new URL(`../prewarm-test-${process.pid}.tsx`, import.meta.url);
  await writeFile(entry, 'export { contributeHarness as default } from "./client/harness";');
  t.after(() => rm(entry, { force: true }));
  const { clientBundle } = await compilePlugin({ client: fileURLToPath(entry) });
  const ui = renderer();
  const cache = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity } },
  });
  t.after(() => cache.clear());
  const calls = [],
    queries = [],
    panels = [],
    items = [];
  const next = deferred(),
    refresh = deferred();
  const identity = {
    available: true,
    sessionId: "session",
    runtimeEpoch: "00000000-0000-4000-8000-000000000001",
    reason: null,
  };
  const scope = { agentId: "agent", workspaceId: "workspace", host: { id: "host" } };
  const agent = { id: "agent", workspaceId: "workspace", provider: "pi", title: "Chat" };
  const row = (id) => ({
    taskId: id,
    childId: id,
    groupId: id,
    runtimeId: id,
    attempt: 1,
    title: id,
    status: "running",
    source: { ...scope, sessionId: identity.sessionId, runtimeEpoch: identity.runtimeEpoch },
    subtreePartial: true,
  });
  let statusPending = false,
    agentsMode = "initial",
    focused = true;
  const rpc = (contract) => async (input) => {
    calls.push({ name: contract.name, input });
    if (contract.name === "harness_status") return statusPending ? refresh.promise : identity;
    if (contract.name === "harness_jobs_list")
      return {
        state: "available",
        sessionId: "session",
        items: [{ jobId: "build", title: "Cached build", status: "running" }],
      };
    if (contract.name === "harness_subagents_list") {
      if (agentsMode === "error") throw new Error("refresh unavailable");
      if (agentsMode === "stale-empty")
        return {
          state: "available",
          sessionId: "session",
          stale: true,
          items: [],
          ...(input.cursor ? {} : { nextCursor: "stale-next" }),
        };
      if (agentsMode === "empty-complete")
        return {
          state: "available",
          sessionId: "session",
          stale: false,
          hierarchyPartial: true,
          items: [],
        };
      if (agentsMode === "recovery")
        return {
          state: "available",
          sessionId: "session",
          stale: false,
          hierarchyPartial: true,
          items: [row("Recovered worker")],
        };
      return input.cursor
        ? next.promise
        : {
            state: "available",
            sessionId: "session",
            items: [row("First worker")],
            nextCursor: "next",
          };
    }
    if (contract.name === "foreground_tasks_status") return { available: true, tasks: [] };
    return {};
  };
  const load = (name) => {
    if (name === "@getpaseo/plugin") return { defineSettings, defineRpc: (contract) => contract };
    if (name === "@getpaseo/plugin/client")
      return {
        ...translationApi,
        useAgent: () => agent,
        useAgents: () => [{ id: "agent", hostId: "host" }],
        useRpc: rpc,
        useWorkspaceLayout: (_id, select) =>
          select({
            focusedTabId: focused ? "chat" : "other",
            tabs: [{ id: "chat", panelId: "paseo/agent", params: { agentId: "agent" } }],
          }),
        useTabState: (_tab, _schema, initial) => ui.hooks.useState(initial),
      };
    if (name === "@tanstack/react-query")
      return {
        useQueryClient: () => cache,
        useQuery(options) {
          queries.push(options);
          const ref = ui.hooks.useRef();
          if (!ref.current) {
            const observer = new QueryObserver(cache, options);
            ref.current = observer;
            observer.subscribe(() => {});
          }
          ref.current.setOptions(options);
          return ref.current.getCurrentResult();
        },
      };
    if (name === "react")
      return {
        ...ui.hooks,
        useLayoutEffect: ui.hooks.useEffect,
        Fragment: "Fragment",
        createElement: (type, props, ...children) => ui.jsx(type, { ...props, children }),
      };
    if (name === "react/jsx-runtime") return { jsx: ui.jsx, jsxs: ui.jsx, Fragment: "Fragment" };
    if (name === "react-native")
      return {
        View: "View",
        Text: "Text",
        Pressable: "Pressable",
        Animated: {
          Value: class {
            interpolate() {
              return "rotation";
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
    if (name === "@getpaseo/plugin/client/ui" || name === "@getpaseo/plugin/client/react-native")
      return new Proxy({}, { get: (_target, key) => key });
    return require(name);
  };
  const contribute = (0, eval)(clientBundle)(load).default;
  const cleanup = contribute({
    paseo: { agents: { list: async () => ({ subscription: { subscribe() {} } }) } },
    addComposerPillItem: (item) => {
      items.push(item);
      return () => {};
    },
    addWorkspacePanel: (panel) => {
      panels.push(panel);
      return () => {};
    },
    addCommandCenterItem: () => () => {},
    addSidebarHeaderItem: () => () => {},
    addScreen: () => () => {},
  });
  t.after(cleanup);
  const prewarm = items.find((item) => item.id === "work-prewarm").Component;
  const props = {
    ...scope,
    theme: {
      colors: {
        foreground: "#fff",
        foregroundMuted: "#aaa",
        surface0: "#111",
        surface1: "#222",
        border: "#444",
      },
    },
    layout: { isCompact: true, platform: "web" },
    tab: { setState() {}, setModified() {} },
  };
  focused = false;
  assert.equal(ui.render(prewarm, props), null);
  await drain();
  assert.equal(calls.length, 0, "an unfocused chat does not warm");
  focused = true;
  assert.equal(ui.render(prewarm, props), null);
  await drain();
  assert.deepEqual(
    calls.map((call) => call.name),
    ["harness_status", "harness_jobs_list", "harness_subagents_list", "harness_subagents_list"],
  );
  assert.ok(
    calls.slice(1).every((call) => call.input.expectedRuntimeEpoch === identity.runtimeEpoch),
  );
  assert.equal(queries.length, 0, "closed Work has no query observers or new polling");
  const agentsPanel = panels.find((panel) => panel.id === "harness-subagents").Component;
  const firstRender = text(ui.render(agentsPanel, props));
  assert.match(firstRender, /First worker/);
  assert.doesNotMatch(firstRender, /Loading more agents/);
  assert.equal(
    calls.length,
    4,
    "opening Agents reuses the prefetched first page and in-flight continuation",
  );
  assert.equal(
    cache.getQueryData([
      "harness-list",
      "subagents",
      "agent",
      "workspace",
      "session",
      identity.runtimeEpoch,
      "host",
    ]).rootPartial,
    true,
  );
  next.resolve({
    state: "available",
    sessionId: "session",
    hierarchyPartial: true,
    hierarchyMessage: "Historical descendant unavailable",
    items: [row("Second worker")],
  });
  await drain();
  assert.match(text(ui.render(agentsPanel, props)), /First worker.*Second worker/);
  const jobsPanel = panels.find((panel) => panel.id === "harness-jobs").Component;
  statusPending = true;
  const refreshing = cache.fetchQuery({
    queryKey: ["harness-status", "agent", "workspace", "host"],
    queryFn: () => refresh.promise,
    staleTime: 0,
  });
  assert.match(
    text(ui.render(jobsPanel, props)),
    /build Running/,
    "Jobs uses cached valid identity while a fresh status remains unresolved",
  );
  refresh.resolve(identity);
  await refreshing;
  const before = calls.length;
  focused = false;
  ui.render(prewarm, props);
  focused = true;
  ui.render(prewarm, { ...props, layout: { isCompact: false } });
  await drain();
  assert.equal(calls.length, before, "returning to a chat respects staleTime and adds no polling");
  const agentsQuery = queries.find((query) => query.queryKey[1] === "subagents");
  assert.ok(agentsQuery);
  const partialBaseline = cache.getQueryData(agentsQuery.queryKey);
  cache.setQueryData(agentsQuery.queryKey, { ...partialBaseline, rootPartial: true });
  assert.match(text(ui.render(agentsPanel, props)), /First worker.*Second worker/);
  const refreshAgents = async () => {
    const observer = new QueryObserver(cache, { ...agentsQuery, retry: false });
    const result = await observer.refetch();
    observer.destroy();
    return result;
  };
  agentsMode = "stale-empty";
  const staleRefresh = await refreshAgents();
  assert.equal(staleRefresh.isError, false);
  assert.match(
    text(ui.render(agentsPanel, props)),
    /First worker.*Second worker/,
    "successful stale/partial empty pages retain the last complete rows",
  );
  agentsMode = "empty-complete";
  const emptied = await refreshAgents();
  assert.equal(emptied.isError, false);
  const emptyText = text(ui.render(agentsPanel, props));
  assert.match(emptyText, /No\s+retained agents\s+in this session/);
  assert.doesNotMatch(emptyText, /First worker|Second worker/);
  agentsMode = "recovery";
  const recovered = await refreshAgents();
  assert.equal(recovered.isError, false);
  const recoveredText = text(ui.render(agentsPanel, props));
  assert.match(recoveredText, /Recovered worker/);
  assert.doesNotMatch(recoveredText, /First worker|Second worker/);
  agentsMode = "error";
  const failedRefresh = await refreshAgents();
  assert.match(failedRefresh.error?.message ?? "", /refresh unavailable/);
  assert.match(
    text(ui.render(agentsPanel, props)),
    /Recovered worker/,
    "a failed Agents refresh retains the last rendered rows",
  );
});
