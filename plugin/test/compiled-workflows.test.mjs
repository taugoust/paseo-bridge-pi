import test from "node:test";
import { translationApi } from "./translation-api.mjs";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { execFile, execFileSync } from "node:child_process";
import { promisify } from "node:util";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
import { connect } from "node:net";
import { once } from "node:events";
import { createBtwEndpoint } from "../../extension/btw-operator.js";
import { writeWorkflowsDescriptor } from "../../extension/workflows-operator.js";
const require = createRequire(import.meta.url),
  root = fileURLToPath(new URL("../", import.meta.url)),
  exec = promisify(execFile);
const tick = () => new Promise((resolve) => setImmediate(resolve));
const nodes = (x) =>
  !x || typeof x !== "object" ? [] : [x, ...[x.props?.children].flat(Infinity).flatMap(nodes)];
const text = (x) =>
  typeof x === "string"
    ? x
    : !x || typeof x !== "object"
      ? ""
      : [x.props?.children].flat(Infinity).map(text).join("");
test(
  "compiled Workflows controls use the private engine, explicit confirmations, workspace navigation and stale-safe locks",
  {
    skip: !process.env.PASEO_PLUGIN_COMPILER || !process.env.PI_AGENT_EXTENSIONS_SOURCE,
  },
  async () => {
    const source = process.env.PI_AGENT_EXTENSIONS_SOURCE,
      { createJiti } = await import(
        pathToFileURL(
          join(
            source,
            "node_modules/@earendil-works/pi-coding-agent/node_modules/jiti/lib/jiti.mjs",
          ),
        )
      );
    const { createWorkflowService } = await createJiti(import.meta.url).import(
      join(source, "workflows/service.ts"),
    );
    const dir = await mkdtemp(join(tmpdir(), "workflow-ui-")),
      cwd = join(dir, "repo");
    await mkdir(cwd);
    const git = (...args) =>
      execFileSync("git", args, {
        cwd,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      });
    git("init", "--initial-branch=main");
    git("config", "user.name", "UI test");
    git("config", "user.email", "ui@example.invalid");
    await writeFile(join(cwd, "seed"), "fixture");
    git("add", ".");
    git("-c", "commit.gpgsign=false", "commit", "-m", "Fixture");
    let paidIntents = 0,
      stops = 0;
    const runtime = {
      settings: { continuationLimits: { automaticTurns: 3, noProgressTurns: 2 } },
      activeGoal: undefined,
      snapshotSettingsApplicationState: () => ({}),
    };
    const commands = {
      async startGoal(text, tokenBudget) {
        paidIntents++;
        runtime.activeGoal = {
          id: randomUUID(),
          text,
          tokenBudget,
          status: "active",
          tokensUsed: 0,
          automaticModelTurns: 0,
          toolFreeRepeatCount: 0,
          iteration: 0,
        };
      },
      pauseGoal() {
        stops++;
        runtime.activeGoal.status = "paused";
      },
    };
    const ctx = {
      cwd,
      model: { provider: "openai", id: "gpt-6-luna" },
      modelRegistry: { find: () => ({}) },
      sessionManager: {
        getSessionId: () => "session",
        getLeafId: () => null,
        getBranch: () => [],
      },
      isIdle: () => true,
      hasPendingMessages: () => false,
      ui: { setStatus() {}, notify() {} },
    };
    const pi = {
      exec: async (command, args, options) => {
        try {
          const result = await exec(command, args, {
            cwd: options.cwd,
            signal: options.signal,
            timeout: options.timeout,
          });
          return { ...result, code: 0, killed: false };
        } catch (error) {
          return {
            stdout: error.stdout ?? "",
            stderr: error.stderr ?? "",
            code: typeof error.code === "number" ? error.code : 1,
            killed: !!error.killed,
          };
        }
      },
    };
    const service = createWorkflowService(pi, ctx, runtime, commands, {
      get: () => ({ effectiveRoot: join(dir, "trees") }),
    });
    const identity = {
      agentId: "agent",
      sessionId: service.sessionId,
      serviceEpoch: service.serviceEpoch,
      runtimeEpoch: randomUUID(),
      capability: "a".repeat(64),
    };
    const pipe = join(dir, "bridge"),
      endpoint = createBtwEndpoint(
        pipe,
        () => ({
          btwIdentity: () => identity,
          btw: (request) => service.handle(request),
        }),
        "workflows",
        ".workflows",
      );
    let stop = () => {};
    try {
      const probe = connect(`${pipe}.workflows`);
      await once(probe, "connect");
      probe.destroy();
      writeWorkflowsDescriptor(join(dir, ".pi", "paseo-bridge"), {
        version: 1,
        socketPath: `${pipe}.workflows`,
        ...identity,
      });
      const { compilePlugin } = await import(
          pathToFileURL(resolve(process.env.PASEO_PLUGIN_COMPILER))
        ),
        { clientBundle, serverBundle } = await compilePlugin({
          client: resolve(root, "index.client.tsx"),
          server: resolve(root, "index.server.ts"),
        });
      const handlers = new Map();
      (0, eval)(serverBundle)((name) =>
        name === "@getpaseo/plugin"
          ? { defineRpc: (x) => x, defineSettings: (x) => x }
          : name === "node:os"
            ? { ...require(name), homedir: () => dir }
            : require(name),
      ).default({
        handle: (contract, handler) => handlers.set(contract.name, { contract, handler }),
        registerSettings() {},
        registerUsageSource: () => () => {},
        before: () => () => {},
      });
      let wrongWorkspace = false,
        loseReply = false,
        statusOverride,
        statusFailure = false,
        holdControl = false,
        releaseControl;
      const opened = [],
        navigated = [],
        requests = [],
        pending = [];
      const handlerContext = {
        paseo: {
          agents: {
            ref: () => ({
              refresh: async () => ({
                agent: {
                  id: "agent",
                  workspaceId: wrongWorkspace ? "other" : "workspace",
                  provider: "pi",
                },
              }),
            }),
          },
          workspaces: {
            ref: () => ({ refresh: async () => ({ projectId: "project" }) }),
            create: async (input) => {
              opened.push(input);
              return { id: "new-workspace" };
            },
          },
        },
      };
      async function rpc(contract, input) {
        const row = handlers.get(contract.name);
        row.contract.input.parse(input);
        requests.push({ name: contract.name, input });
        if (contract.name === "workflows_status" && statusFailure)
          throw Error("retry-stage failure");
        let done;
        if (contract.name === "workflows_control")
          pending.push(new Promise((resolve) => (done = resolve)));
        try {
          const result = await row.handler(input, handlerContext);
          row.contract.output.parse(result);
          if (loseReply && contract.name === "workflows_control") throw Error("lost reply");
          if (contract.name === "workflows_control" && holdControl)
            await new Promise((resolve) => (releaseControl = resolve));
          if (contract.name === "workflows_status" && statusOverride)
            return row.contract.output.parse(statusOverride);
          return result;
        } finally {
          done?.();
        }
      }
      let hook = 0,
        options,
        data,
        isError = false,
        notifyRender,
        notifiedTree,
        retryStageTree,
        retryStageErrorState,
        notificationCount = 0;
      const states = [],
        effects = [],
        observers = [],
        panels = new Map(),
        pills = [];
      const query = {
        get data() {
          return data;
        },
        get isPending() {
          return !data;
        },
        get isError() {
          return isError;
        },
        isFetching: false,
        refetch: async () => {
          try {
            data = await options.queryFn();
            isError = false;
          } catch {
            // TanStack Query exposes failureReason while retrying, before isError
            // becomes true. Notify/render this intermediate state as QueryObserver does.
            if (options.notifyOnChangeProps === "all") {
              notificationCount++;
              retryStageErrorState = isError;
              retryStageTree = notifyRender?.();
              notifiedTree = retryStageTree;
            }
            isError = true;
          }
          if (options.notifyOnChangeProps === "all") {
            notificationCount++;
            notifiedTree = notifyRender?.();
          }
          return { data, isError };
        },
      };
      const jsx = (type, props, key) => {
        assert.ok(
          typeof type === "string" || typeof type === "function",
          `Missing UI export ${type}`,
        );
        return typeof type === "function" ? type(props) : { type, props, key };
      };
      const useState = (initial) => {
        const i = hook++;
        if (!(i in states)) states[i] = typeof initial === "function" ? initial() : initial;
        return [
          states[i],
          (value) => (states[i] = typeof value === "function" ? value(states[i]) : value),
        ];
      };
      const load = (name) => {
        if (name === "@getpaseo/plugin") return { defineRpc: (x) => x, defineSettings: (x) => x };
        if (name === "@getpaseo/plugin/client")
          return { ...translationApi, useRpc: (contract) => (input) => rpc(contract, input) };
        if (name === "@getpaseo/plugin/client/react-native")
          return { ScrollView: "ScrollView", TextInput: "TextInput" };
        if (name === "@getpaseo/plugin/client/ui")
          return {
            SettingsCard: "SettingsCard",
            SettingsSection: "SettingsSection",
            SettingsSelect: "SettingsSelect",
          };
        if (name === "react-native") return { View: "View", Text: "Text", Pressable: "Pressable" };
        if (name === "react/jsx-runtime") return { jsx, jsxs: jsx, Fragment: "Fragment" };
        if (name === "react")
          return {
            useState,
            useRef: (value) => useState(() => ({ current: value }))[0],
            useEffect: (effect) => {
              const cleanup = effect();
              if (cleanup) effects.push(cleanup);
            },
          };
        if (name === "@tanstack/react-query")
          return {
            useQuery: (o) => {
              options = o;
              return query;
            },
          };
        return require(name);
      };
      stop = (0, eval)(clientBundle)(load).default({
        rpc: async () => ({ available: false }),
        paseo: {
          config: {
            get: async () => ({ config: { plugins: { "paseo-accounts": { enabled: true } } } }),
          },
          agents: {
            list: async () => ({
              subscription: { subscribe: (s) => observers.push(s) },
            }),
          },
        },
        addScreen: () => () => {},
        addCommandCenterItem: () => () => {},
        openScreen() {},
        addWorkspacePanel: (p) => {
          panels.set(p.id, p);
          return () => panels.delete(p.id);
        },
        addComposerPill: (p) => {
          const value = {
            ...p,
            removed: false,
            remove() {
              this.removed = true;
            },
            update() {},
          };
          pills.push(value);
          return value;
        },
        addHeaderButton: () => ({ remove() {}, update() {} }),
        openPanel() {},
      });
      await tick();
      for (const observer of observers)
        observer.snapshot({
          entries: [{ agent: { id: "agent", workspaceId: "workspace", provider: "pi" } }],
        });
      assert.ok(pills.some((p) => p.id === "pi-workflows"));
      const props = {
        agentId: "agent",
        workspaceId: "workspace",
        host: { id: "host" },
        navigation: { openWorkspace: (input) => navigated.push(input) },
        theme: {
          colors: {
            foreground: "#fff",
            foregroundMuted: "#aaa",
            accent: "#08f",
            surface0: "#111",
            surface2: "#222",
            border: "#444",
            statusWarning: "#fa0",
            statusSuccess: "#0f0",
          },
        },
      };
      const render = () => {
        hook = 0;
        return panels.get("pi-workflows").Component(props);
      };
      notifyRender = () => render();
      const idle = async () => {
        const deadline = Date.now() + 10000;
        while (states[0]?.pending && Date.now() < deadline) await tick();
        assert.equal(states[0]?.pending, false);
      };
      const button = (tree, label) => {
        const node = nodes(tree).find((n) => n.type === "Pressable" && text(n) === label);
        assert.ok(node, label);
        return node;
      };
      let tree = render();
      await query.refetch();
      assert.ok(notificationCount > 0, "initial successful status notifies the view");
      assert.match(text(notifiedTree), /No goals yet/);
      tree = render();
      nodes(tree)
        .find((n) => n.props?.accessibilityLabel === "Goal objective")
        .props.onChangeText("Native goal preview");
      tree = render();
      const start = button(tree, "Start Goal");
      start.props.onPress();
      start.props.onPress();
      await pending.at(-1);
      await idle();
      await query.refetch();
      tree = render();
      assert.equal(paidIntents, 0);
      assert.equal(
        requests.filter((r) => r.name === "workflows_control").length,
        1,
        "synchronous lock prevents duplicate start",
      );
      assert.match(text(tree), /paid model calls/);
      button(tree, "Confirm").props.onPress();
      await pending.at(-1);
      await idle();
      await query.refetch();
      tree = render();
      assert.equal(paidIntents, 1);
      assert.match(text(tree), /Native goal preview/);

      // QueryObserver must notify even though available:false is a successful
      // response (isError remains false). A callback from the previous render
      // must re-check the live binding/availability before sending a mutation.
      const stalePause = button(tree, "Pause Goal");
      const controlsBeforeUnavailable = requests.filter(
        (r) => r.name === "workflows_control",
      ).length;
      const richStatus = {
        ...data,
        snapshot: {
          ...data.snapshot,
          capabilities: { delegatedGoals: true, delegatedGoalExecution: true },
          delegatedGoals: {
            version: 1,
            revision: 1,
            entries: Array.from({ length: 62 }, (_, index) => ({
              id: randomUUID(),
              revision: 1,
              text: `Delegated fixture goal ${index + 1}`,
              status: "complete",
              tasks: [],
              child: null,
              tokenBudget: null,
              tokensUsed: 0,
              automaticTurns: 0,
              noProgressTurns: 0,
              summary: null,
              waiting: null,
            })),
          },
        },
      };
      statusOverride = richStatus;
      await query.refetch();
      tree = notifiedTree;
      assert.match(
        text(tree),
        /Completed · 62/,
        "reactive render shows real-shaped delegated history",
      );
      statusOverride = { available: false, sessionId: null, runtimeEpoch: null, snapshot: null };
      await query.refetch();
      tree = notifiedTree;
      assert.ok(notificationCount > 0);
      assert.equal(isError, false);
      assert.match(text(tree), /Completed · 62/, "history remains visible through withdrawal");
      assert.equal(button(tree, "New goal").props.disabled, true);
      stalePause.props.onPress();
      await tick();
      assert.equal(
        requests.filter((r) => r.name === "workflows_control").length,
        controlsBeforeUnavailable,
        "stale callbacks cannot send a mutation after identity withdrawal",
      );
      statusOverride = richStatus;
      await query.refetch();
      tree = notifiedTree;
      assert.match(text(tree), /Completed · 62/, "same-data recovery keeps the last-good history");
      assert.equal(button(tree, "New goal").props.disabled, false, "verified recovery unlocks");

      const priorBindingCallback = button(tree, "Pause Goal");
      const requestsBeforeBindingSwap = requests.filter(
        (r) => r.name === "workflows_control",
      ).length;
      const replacementRuntimeEpoch = randomUUID();
      statusOverride = { ...richStatus, runtimeEpoch: replacementRuntimeEpoch };
      await query.refetch();
      tree = notifiedTree;
      assert.equal(
        data.runtimeEpoch,
        replacementRuntimeEpoch,
        "positive replacement binding was delivered",
      );
      priorBindingCallback.props.onPress();
      await tick();
      assert.equal(
        requests.filter((r) => r.name === "workflows_control").length,
        requestsBeforeBindingSwap,
        "callback captured under a replaced positive binding cannot mutate",
      );
      assert.equal(
        button(tree, "New goal").props.disabled,
        false,
        "new positive binding is verified",
      );

      const oldSourceCallback = button(tree, "Pause Goal");
      const requestsBeforeSourceSwap = requests.filter(
        (r) => r.name === "workflows_control",
      ).length;
      props.agentId = "agent-b";
      render();
      oldSourceCallback.props.onPress();
      await tick();
      assert.equal(
        requests.filter((r) => r.name === "workflows_control").length,
        requestsBeforeSourceSwap,
        "callback captured for source A cannot mutate after rendering source B",
      );
      props.agentId = "agent";
      tree = render();
      statusOverride = undefined;
      await query.refetch();
      tree = notifiedTree;

      statusFailure = true;
      const retryNotificationsBefore = notificationCount;
      await query.refetch();
      assert.ok(notificationCount >= retryNotificationsBefore + 2, "retry-stage error is notified");
      assert.equal(isError, true);
      assert.equal(retryStageErrorState, false, "retry-stage render happens before isError");
      assert.equal(button(retryStageTree, "New goal").props.disabled, true);
      assert.equal(isError, true, "terminal query state follows the locked retry-stage render");
      assert.equal(button(notifiedTree, "New goal").props.disabled, true);
      statusFailure = false;
      await query.refetch();
      tree = notifiedTree;
      assert.equal(button(tree, "New goal").props.disabled, false, "same-binding recovery unlocks");

      loseReply = true;
      button(tree, "Pause Goal").props.onPress();
      await pending.at(-1);
      await idle();
      await query.refetch();
      tree = render();
      assert.equal(stops, 1);
      assert.match(text(tree), /lost reply/, "the actual reason is shown");
      for (const cleanup of effects.splice(0)) cleanup();
      states.length = 0;
      loseReply = false;
      await query.refetch();
      tree = render();
      assert.equal(button(tree, "I reviewed the refreshed status"), undefined);
      assert.equal(
        button(tree, "Resume Goal").props.disabled,
        false,
        "controls unlock once the refreshed state is in",
      );
      assert.equal(paidIntents, 1, "no automatic retry");
      // Inventory is asynchronous and never blocks Goal controls.
      const inventoryDeadline = Date.now() + 10000;
      while (!data.snapshot.worktrees.length && Date.now() < inventoryDeadline) {
        await tick();
        await query.refetch();
      }
      tree = render();
      button(tree, "Open new workspace").props.onPress();
      await pending.at(-1);
      await idle();
      assert.equal(opened[0].source.path, cwd);
      assert.equal(opened[0].source.projectId, "project");
      assert.match(opened[0].idempotencyKey, /^pi-worktree:/);
      assert.equal(navigated[0].workspaceId, "new-workspace");
      assert.equal(paidIntents, 1, "opening a workspace starts no model");

      // A mutation can finish after the view switches source. Its response must
      // not navigate from, or otherwise complete a caller in, the old view.
      releaseControl = undefined;
      holdControl = true;
      button(tree, "Open new workspace").props.onPress();
      while (!releaseControl) await tick();
      props.agentId = "agent-b";
      render();
      releaseControl();
      holdControl = false;
      await pending.at(-1);
      await idle();
      assert.equal(navigated.length, 1, "late response cannot navigate after source switch");
      props.agentId = "agent";
      tree = render();
      const previous = requests.find((r) => r.name === "workflows_control").input;
      wrongWorkspace = true;
      await assert.rejects(rpc(handlers.get("workflows_control").contract, previous), /workspace/);
      assert.equal(paidIntents, 1);
      wrongWorkspace = false;
      await assert.rejects(
        rpc(handlers.get("workflows_control").contract, {
          ...previous,
          expectedRuntimeEpoch: randomUUID(),
        }),
        /changed/,
      );
      stop();
      stop = () => {};
      assert.ok(pills.every((p) => p.removed));
      assert.equal(panels.size, 0);
    } finally {
      stop();
      service.dispose();
      endpoint.close();
      await rm(dir, { recursive: true, force: true });
    }
  },
);
