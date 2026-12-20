import { translationApi } from "./translation-api.mjs";
import assert from "node:assert/strict";
import test from "node:test";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const compilerPath = process.env.PASEO_PLUGIN_COMPILER;
assert.ok(compilerPath, "PASEO_PLUGIN_COMPILER is required");
const root = fileURLToPath(new URL("../", import.meta.url));
const require = createRequire(resolve(compilerPath));
const nodes = (node) =>
  !node || typeof node !== "object"
    ? []
    : [node, ...[node.props?.children].flat(Infinity).flatMap(nodes)];
const text = (node) =>
  typeof node === "string"
    ? node
    : Array.isArray(node)
      ? node.map(text).join(" ")
      : node && typeof node === "object"
        ? text(node.props?.children ?? [])
        : "";
const flush = () => new Promise((resolve) => setImmediate(resolve));

function renderer() {
  let active;
  let cursor;
  let seen;
  const instances = new Map();
  const jsx = (type, props, key) => ({ type, props: props ?? {}, key });
  const hooks = {
    useState(initial) {
      const index = cursor++;
      if (!(index in active.slots)) {
        active.slots[index] = typeof initial === "function" ? initial() : initial;
      }
      const owner = active;
      return [
        owner.slots[index],
        (value) => {
          owner.slots[index] = typeof value === "function" ? value(owner.slots[index]) : value;
        },
      ];
    },
    useRef(initial) {
      const [ref] = hooks.useState(() => ({ current: initial }));
      return ref;
    },
    useMemo(fn) {
      return fn();
    },
    useEffect(fn, deps) {
      const index = cursor++;
      const previous = active.effects[index];
      if (!previous || !deps || deps.some((value, i) => value !== previous.deps[i])) {
        previous?.cleanup?.();
        active.effects[index] = { deps, cleanup: fn() };
      }
    },
  };
  function visit(node, path = "root") {
    if (Array.isArray(node)) {
      return node.map((child, i) => visit(child, `${path}/${child?.key ?? i}`));
    }
    if (!node || typeof node !== "object") return node;
    if (typeof node.type === "function") {
      path += `/${node.type.name}:${node.key ?? ""}`;
      seen.add(path);
      if (!instances.has(path)) instances.set(path, { slots: [], effects: [] });
      active = instances.get(path);
      cursor = 0;
      return visit(node.type(node.props), path);
    }
    return {
      ...node,
      props: {
        ...node.props,
        children: visit(node.props.children, `${path}/children`),
      },
    };
  }
  return {
    hooks,
    jsx,
    render(Component, props) {
      seen = new Set();
      const tree = visit(jsx(Component, props));
      for (const [path, instance] of instances) {
        if (seen.has(path)) continue;
        instance.effects.forEach((effect) => effect.cleanup?.());
        instances.delete(path);
      }
      return tree;
    },
    unmount() {
      for (const instance of instances.values()) {
        instance.effects.forEach((effect) => effect.cleanup?.());
      }
      instances.clear();
    },
  };
}

const fact = {
  kind: "fact",
  id: "fact:editor",
  title: "Editor",
  body: "Use the local editor",
};
const lesson = {
  kind: "lesson",
  id: "lesson:tests",
  title: "Testing",
  body: "Run focused tests first",
};
const pendingFact = {
  ...fact,
  id: "fact:pending-editor",
  title: "Pending editor",
  body: "Prefer the local editor",
};
const pendingLesson = {
  ...lesson,
  id: "lesson:pending-tests",
  title: "Pending testing",
  body: "Test a behavior, not a label",
};
const response = (overrides = {}) => ({
  protocol: 1,
  state: "ready",
  pending: [pendingFact, pendingLesson],
  facts: [fact],
  lessons: [lesson],
  ...overrides,
});

function fixture(clientBundle) {
  const ui = renderer();
  const panels = [];
  const commands = [];
  const calls = [];
  const invalidations = [];
  const queryOptions = new Map();
  let data = response();
  let searchResults = [];
  let nextMutationError;
  let nextSearchError;
  const queryClient = {
    setQueryData(key, value) {
      data = value;
    },
    async invalidateQueries({ queryKey }) {
      invalidations.push(queryKey);
      const query = queryOptions.get(queryKey.join("\0"));
      if (query) data = await query.queryFn();
    },
  };
  const load = (name) => {
    if (name === "@getpaseo/plugin") {
      return { defineRpc: (contract) => contract, defineSettings: (schema) => schema };
    }
    if (name === "@getpaseo/plugin/client") {
      return {
        ...translationApi,
        useRpc: (contract) => async (input) => {
          contract.input.parse(input);
          calls.push({ name: contract.name, input });
          if (contract.name !== "pi_memory") return {};
          const parsed = contract.output;
          const request = input.request;
          if (request.kind === "list") return parsed.parse(data);
          if (request.kind === "search") {
            if (nextSearchError) {
              const error = nextSearchError;
              nextSearchError = undefined;
              throw error;
            }
            return parsed.parse(response({ results: searchResults }));
          }
          if (nextMutationError) {
            const error = nextMutationError;
            nextMutationError = undefined;
            throw error;
          }
          if (request.kind === "accept") {
            const entry = data.pending.find((item) => item.id === request.id);
            assert.equal(request.expected, entry.body);
            data.pending = data.pending.filter((item) => item.id !== request.id);
            data[entry.kind === "fact" ? "facts" : "lessons"].push(entry);
          } else if (request.kind === "reject") {
            const entry = data.pending.find((item) => item.id === request.id);
            assert.equal(request.expected, entry.body);
            data.pending = data.pending.filter((item) => item.id !== request.id);
          } else if (request.kind === "forget") {
            const entry = [...data.facts, ...data.lessons].find((item) => item.id === request.id);
            assert.equal(request.expected, entry.body);
            data.facts = data.facts.filter((item) => item.id !== request.id);
            data.lessons = data.lessons.filter((item) => item.id !== request.id);
          }
          return parsed.parse(data);
        },
      };
    }
    if (name === "@getpaseo/plugin/client/ui") {
      return {
        Icon: "Icon",
        Loading: "Loading",
        Markdown: "Markdown",
        ScrollView: "ScrollView",
        TextInput: "TextInput",
      };
    }
    if (name === "@getpaseo/plugin/client/react-native") {
      return { Icon: "Icon", TextInput: "TextInput" };
    }
    if (name === "react-native") {
      return { Pressable: "Pressable", Text: "Text", View: "View" };
    }
    if (name === "react/jsx-runtime") {
      return { jsx: ui.jsx, jsxs: ui.jsx, Fragment: "Fragment" };
    }
    if (name === "react") {
      return {
        Fragment: "Fragment",
        ...ui.hooks,
        createElement: (type, props, ...children) =>
          ui.jsx(
            type,
            {
              ...props,
              ...(children.length ? { children } : {}),
            },
            props?.key,
          ),
      };
    }
    if (name === "@tanstack/react-query") {
      return {
        useQuery(options) {
          queryOptions.set(options.queryKey.join("\0"), options);
          return {
            data,
            isError: false,
            isPending: false,
            refetch: async () => {
              data = await options.queryFn();
              return { data };
            },
          };
        },
        useQueryClient() {
          return queryClient;
        },
        useMutation(options) {
          const [state] = ui.hooks.useState(() => ({ pending: false }));
          state.options = options;
          return {
            isPending: state.pending,
            mutate: async (variables) => {
              state.pending = true;
              try {
                const result = await state.options.mutationFn(variables);
                await state.options.onSuccess?.(result, variables);
                return result;
              } catch (error) {
                await state.options.onError?.(error, variables);
                throw error;
              } finally {
                state.pending = false;
              }
            },
          };
        },
      };
    }
    return require(name);
  };
  const contribute = (0, eval)(clientBundle)(load).default;
  const cleanup = contribute({
    paseo: {
      config: { get: async () => ({ config: { plugins: {} } }) },
      agents: { list: async () => ({ subscription: { subscribe() {} } }) },
    },
    addSidebarHeaderItem: () => () => {},
    addScreen: () => () => {},
    openScreen() {},
    addWorkspacePanel: (panel) => {
      panels.push(panel);
      return () => {};
    },
    addCommandCenterItem: (item) => {
      commands.push(item);
      return () => {};
    },
    addHeaderButton: () => ({ update() {}, remove() {} }),
    addComposerPill: () => ({ update() {}, remove() {} }),
    openPanel() {},
    rpc: async () => ({}),
  });
  return {
    ui,
    panels,
    commands,
    calls,
    invalidations,
    cleanup,
    setSearchResults(value) {
      searchResults = value;
    },
    setNextMutationError(value) {
      nextMutationError = value;
    },
    setNextSearchError(value) {
      nextSearchError = value;
    },
  };
}

test("compiled Pi memory pane renders and drives its real bridge actions", async () => {
  const { compilePlugin } = await import(pathToFileURL(resolve(compilerPath)));
  const { clientBundle } = await compilePlugin({
    client: resolve(root, "index.client.tsx"),
  });
  const app = fixture(clientBundle);
  const colors = {
    accent: "#70a0ff",
    border: "#444",
    foreground: "#fff",
    foregroundMuted: "#aaa",
    statusDanger: "#f55",
    surface0: "#111",
    surface1: "#222",
  };
  const props = {
    context: "agent",
    agentId: "pi-agent",
    workspaceId: "workspace-a",
    host: { id: "host" },
    layout: { platform: "web", compact: false },
    theme: { colors },
  };
  const panel = app.panels.find((item) => item.id === "pi-memory");
  assert.ok(panel, "the client registers the Pi memory workspace pane");
  assert.deepEqual(panel.locations, ["workspace", "explorer"]);
  const opened = [];
  const command = app.commands.find((item) => item.id === "open-pi-memory");
  assert.ok(command, "the Command Center can open the Pi memory pane");
  command.onSelect({ openPanel: (id) => opened.push(id) });
  assert.deepEqual(opened, ["pi-memory"]);
  const render = (overrides = {}) => app.ui.render(panel.Component, { ...props, ...overrides });
  const findButtonOrNull = (tree, label) =>
    nodes(tree).find(
      (item) => item.type === "Pressable" && item.props.accessibilityLabel === label,
    );
  const findButton = (tree, label) => {
    const node = nodes(tree).find(
      (item) => item.type === "Pressable" && item.props.accessibilityLabel === label,
    );
    assert.ok(node, `expected actionable control ${label}`);
    return node;
  };
  const callsFor = (kind) =>
    app.calls.filter((call) => call.name === "pi_memory" && call.input.request.kind === kind);
  const assertNoIrrelevantActions = (tree) => {
    const labels = nodes(tree)
      .filter((node) => node.type === "Pressable")
      .map((node) => node.props.accessibilityLabel ?? "");
    assert.ok(!labels.some((label) => /decision|undo|budget|open folder/i.test(label)));
  };
  try {
    let tree = render();
    assert.match(text(tree), /Prefer the local editor/);
    assert.match(text(tree), /Test a behavior, not a label/);
    assert.match(text(tree), /Use the local editor/);
    assert.match(text(tree), /Run focused tests first/);
    assert.ok(!text(tree).includes(fact.id), "rows don't show internal ids");
    assert.ok(!text(tree).includes(fact.title), "collapsed facts show their text, not their key");
    assertNoIrrelevantActions(tree);
    assert.ok(
      !/Decision|budget|Undo|\[\[/.test(text(tree)),
      "the Pi pane omits decisions, budgets, Undo and link controls",
    );
    const review = nodes(tree).find(
      (node) =>
        node.type === "View" &&
        node.props.style?.borderWidth === 1 &&
        node.props.style?.backgroundColor === colors.surface1,
    );
    assert.ok(review, "pending entries render inside the bordered review surface");
    assert.equal(review.props.style.marginHorizontal, 16);
    assert.equal(review.props.style.borderRadius, 8);
    const pendingRow = nodes(review).find(
      (node) =>
        node.type === "View" &&
        node.props.style?.paddingHorizontal === 12 &&
        nodes(node).some((child) => child.props?.children === pendingFact.body),
    );
    assert.ok(pendingRow, "the exact pending value is visible before a decision");
    assert.equal(pendingRow.props.style.paddingVertical, 8);
    assert.ok(
      nodes(pendingRow).some(
        (node) =>
          node.type === "Pressable" && node.props.accessibilityLabel === `Accept ${pendingFact.id}`,
      ),
    );
    assert.ok(
      nodes(pendingRow).some(
        (node) =>
          node.type === "Pressable" && node.props.accessibilityLabel === `Reject ${pendingFact.id}`,
      ),
    );
    const compactTree = render({ layout: { platform: "web", compact: true } });
    const compactReview = nodes(compactTree).find(
      (node) =>
        node.type === "View" &&
        node.props.style?.borderWidth === 1 &&
        node.props.style?.backgroundColor === colors.surface1,
    );
    assert.equal(compactReview.props.style.marginHorizontal, 12);
    assert.equal(compactReview.props.style.paddingVertical, 4);
    const compactRow = nodes(compactReview).find(
      (node) => node.type === "View" && node.props.style?.paddingHorizontal === 10,
    );
    assert.ok(compactRow, "compact review row retains its narrower inset");
    const compactHeader = nodes(compactTree).find(
      (node) => node.type === "View" && node.props.style?.borderBottomWidth === 1,
    );
    assert.equal(compactHeader.props.style.paddingHorizontal, 12);
    assert.equal(compactHeader.props.style.paddingVertical, 10);
    tree = render();
    assert.equal(findButton(tree, `Accept ${pendingFact.id}`).props.disabled, false);
    await findButton(tree, `Accept ${pendingFact.id}`).props.onPress();
    tree = render();
    assert.deepEqual(callsFor("accept").at(-1).input, {
      workspaceId: "workspace-a",
      request: {
        kind: "accept",
        id: pendingFact.id,
        expected: pendingFact.body,
      },
    });
    assert.ok(!findButtonOrNull(tree, `Accept ${pendingFact.id}`), "accepted entries leave review");

    tree = render();
    await findButton(tree, `Reject ${pendingLesson.id}`).props.onPress();
    tree = render();
    assert.deepEqual(callsFor("reject").at(-1).input.request, {
      kind: "reject",
      id: pendingLesson.id,
      expected: pendingLesson.body,
    });
    assert.ok(!text(tree).includes(pendingLesson.body));

    const factToggle = findButton(tree, "Open fact Editor");
    factToggle.props.onPress();
    tree = render();
    assert.ok(text(tree).includes(fact.body), "expanded accepted facts show their body");
    assert.ok(text(tree).includes(fact.title), "expanded facts show their key");
    assert.ok(
      nodes(tree).some((node) => node.type === "Icon" && node.props.name === "ChevronDown"),
    );
    await findButton(tree, `Forget ${fact.id}`).props.onPress();
    tree = render();
    assert.deepEqual(callsFor("forget").at(-1).input.request, {
      kind: "forget",
      id: fact.id,
      expected: fact.body,
    });
    assert.ok(!text(tree).includes(fact.body));

    const input = nodes(tree).find(
      (node) => node.type === "TextInput" && node.props.accessibilityLabel === "Search memory",
    );
    input.props.onChangeText("  editor setup  ");
    tree = render();
    app.setSearchResults([{ ...fact, body: "Editor search result" }]);
    await findButton(tree, "Search memory").props.onPress();
    tree = render();
    assert.deepEqual(callsFor("search").at(-1).input.request, {
      kind: "search",
      query: "editor setup",
    });
    assert.ok(text(tree).includes("Editor search result"));
    findButton(tree, "Open fact Editor").props.onPress();
    tree = render();
    assert.ok(findButton(tree, "Close fact Editor"), text(tree));
    const expandedLabels = nodes(tree)
      .filter((node) => node.type === "Pressable")
      .map((node) => node.props.accessibilityLabel);
    assert.ok(expandedLabels.includes(`Forget ${fact.id}`), expandedLabels.join(" | "));
    assertNoIrrelevantActions(tree);
    assert.ok(!/Decision|budget|Undo|\[\[/.test(text(tree)));

    findButton(tree, "Open lesson Testing").props.onPress();
    tree = render();
    findButton(tree, `Edit ${lesson.id}`).props.onPress();
    tree = render();
    const editor = nodes(tree).find(
      (node) =>
        node.type === "TextInput" && node.props.accessibilityLabel === `Edit text of ${lesson.id}`,
    );
    assert.ok(editor, "editing shows the memory text in an input");
    assert.equal(editor.props.value, lesson.body);
    assert.equal(
      findButton(tree, `Save ${lesson.id}`).props.disabled,
      true,
      "saving unchanged text is disabled",
    );
    editor.props.onChangeText("Run the focused tests first");
    tree = render();
    await findButton(tree, `Save ${lesson.id}`).props.onPress();
    tree = render();
    assert.deepEqual(callsFor("edit").at(-1).input.request, {
      kind: "edit",
      id: lesson.id,
      expected: lesson.body,
      value: "Run the focused tests first",
    });
    assert.ok(findButton(tree, "Close lesson Testing"), "the row stays open after saving");
    tree = render();
    app.setNextMutationError(new Error("Memory changed. Refresh and retry."));
    await assert.rejects(findButton(tree, `Forget ${lesson.id}`).props.onPress(), /Memory changed/);
    tree = render();
    assert.ok(text(tree).includes("Memory changed. Refresh and retry."));
    assert.deepEqual(callsFor("forget").at(-1).input.request, {
      kind: "forget",
      id: lesson.id,
      expected: lesson.body,
    });
    assert.ok(app.invalidations.some((key) => key[0] === "pi-memory" && key[1] === "workspace-a"));
    assert.ok(callsFor("list").length >= 3, "stale Forget refetches the snapshot");
    assert.ok(callsFor("search").length >= 2, "stale Forget refreshes visible search results");
    findButton(tree, `Forget ${lesson.id}`);
    findButton(tree, `Forget ${fact.id}`);
    await findButton(tree, `Forget ${lesson.id}`).props.onPress();
    tree = render();
    assert.deepEqual(callsFor("forget").at(-1).input.request, {
      kind: "forget",
      id: lesson.id,
      expected: lesson.body,
    });
    assert.ok(!text(tree).includes(lesson.body), "a successful lesson Forget removes that row");
  } finally {
    app.ui.unmount();
    app.cleanup();
  }
});
