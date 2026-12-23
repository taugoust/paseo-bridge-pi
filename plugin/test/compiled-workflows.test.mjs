import test from "node:test";
import { createExternalStoreHook } from "./external-store-hook-fixture.mjs";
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
  typeof x === "string" || typeof x === "number"
    ? String(x)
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
    const fixtureJiti = createJiti(import.meta.url);
    const importExtension = (url) => fixtureJiti.import(url);
    const { configureGoalBackend, goalBackendSettings } = await importExtension(
      join(source, "shared/goal-backend-settings.ts"),
    );
    const { createWorkflowService } = await importExtension(join(source, "workflows/service.ts"));
    const fixtureCleanupErrors = [];
    let fixtureFailure,
      fixtureFailed = false,
      observedWorkflowOwner;
    let releaseWorkflowStatus = () => {},
      finishWorkflowActions = async () => {};
    const dir = await mkdtemp(join(tmpdir(), "workflow-ui-")),
      cwd = join(dir, "repo");
    const previousGoalSettings = goalBackendSettings();
    const previousExecutor = globalThis.__paeDelegatedGoalExecutorV1;
    try {
      configureGoalBackend({ ...previousGoalSettings, taskData: join(dir, "taskwarrior") });
      assert.equal(goalBackendSettings().taskData, join(dir, "taskwarrior"));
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
      git("worktree", "add", "-b", "fixture-worktree", join(dir, "other"));
      let paidIntents = 0,
        stops = 0;
      const runtime = {
        settings: { continuationLimits: { automaticTurns: 3, noProgressTurns: 2 } },
        activeGoal: undefined,
        snapshotSettingsApplicationState: () => ({}),
      };
      const commands = {}; // Saved controls never operate a root Goal engine.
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
      // Only the external paid-execution boundary is controlled; registry and
      // private service/bridge/client stay real. Create must never call this seam.
      let launchReceipt;
      const launchStages = [];
      const checkLaunchEntry = (entry) => {
        assert.deepEqual(entry.continuationLimits, runtime.settings.continuationLimits);
        assert.ok(Number.isSafeInteger(entry.revision) && entry.revision > 0);
        assert.equal(runtime.activeGoal, undefined);
      };
      const prepareLaunch = (entry, action, preparation) => {
        checkLaunchEntry(entry);
        assert.equal(launchReceipt?.stage, "preflight");
        assert.equal(launchReceipt.action, action);
        assert.deepEqual(entry, launchReceipt.entry);
        launchReceipt.stage = "prepared";
        launchReceipt.preparation = preparation;
        launchStages.push(action === "goals.start" ? "prepareStart" : "prepareResume");
        return preparation;
      };
      const consumeLaunch = (entry, action, preparation) => {
        checkLaunchEntry(entry);
        assert.equal(launchReceipt?.stage, "prepared");
        assert.equal(launchReceipt.action, action);
        assert.deepEqual(entry, launchReceipt.entry);
        assert.equal(preparation, launchReceipt.preparation);
        launchStages.push(action === "goals.start" ? "start" : "resume");
        launchReceipt = undefined;
      };
      globalThis.__paeDelegatedGoalExecutorV1 = {
        protocol: 1,
        sessionId: ctx.sessionManager.getSessionId(),
        executionAvailable: () => true,
        async preflight(entry, action) {
          checkLaunchEntry(entry);
          assert.equal(launchReceipt, undefined);
          assert.equal(action, paidIntents === 0 ? "goals.start" : "goals.resume");
          assert.equal(paidIntents, action === "goals.start" ? 0 : 1);
          assert.equal(entry.child === null, action === "goals.start");
          launchReceipt = { stage: "preflight", action, entry: structuredClone(entry) };
          launchStages.push("preflight");
        },
        async prepareStart(entry) {
          return prepareLaunch(entry, "goals.start", Object.freeze({ backend: "native" }));
        },
        async prepareResume(entry) {
          return prepareLaunch(entry, "goals.resume", Object.freeze({}));
        },
        async start(entry, preparation) {
          consumeLaunch(entry, "goals.start", preparation);
          assert.equal(runtime.activeGoal, undefined);
          paidIntents++;
          return {
            taskId: "task:" + entry.id,
            childId: "child:" + entry.id + ":1",
            jobId: "job:" + entry.id + ":1",
            attempt: 1,
          };
        },
        async pause(entry) {
          assert.ok(entry.child);
          stops++;
        },
        async resume(entry, preparation) {
          consumeLaunch(entry, "goals.resume", preparation);
          assert.ok(entry.child);
          assert.equal(runtime.activeGoal, undefined);
          paidIntents++;
          return {
            ...entry.child,
            childId: "child:" + entry.id + ":" + (entry.child.attempt + 1),
            jobId: "job:" + entry.id + ":" + (entry.child.attempt + 1),
            attempt: entry.child.attempt + 1,
          };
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
            client: resolve(root, "private-engine-client-fixture.tsx"),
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
          addHook: () => () => {},
        });
        let wrongWorkspace = false,
          loseReply = false,
          statusOverride,
          statusFailure = false,
          holdControl = false,
          releaseControl,
          workflowStatusGate;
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
              list: async () => ({ entries: [], pageInfo: { hasMore: false } }),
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
            if (contract.name === "workflows_status" && workflowStatusGate) {
              const gate = workflowStatusGate;
              workflowStatusGate = undefined;
              gate.enter();
              await gate.wait;
            }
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
        // Component instances own their hook slots and effect cleanups. A component
        // that a render no longer reaches is unmounted, as React would.
        const componentSlots = new Map(),
          renderCounts = new Map(),
          componentCleanups = new Map(),
          rendered = new Set();
        let currentComponent,
          nextSlot = 1;
        const addCleanup = (cleanup) => {
          if (!cleanup) return;
          effects.push(cleanup);
          if (currentComponent === undefined) return;
          if (!componentCleanups.has(currentComponent)) componentCleanups.set(currentComponent, []);
          componentCleanups.get(currentComponent).push(cleanup);
        };
        const unmountUnrendered = () => {
          for (const [identity, slot] of componentSlots) {
            if (rendered.has(identity)) continue;
            componentSlots.delete(identity);
            for (const cleanup of componentCleanups.get(identity) ?? []) cleanup();
            componentCleanups.delete(identity);
            for (let index = slot; index < slot + 1000; index++) delete states[index];
          }
        };
        const jsx = (type, props, key) => {
          assert.ok(
            typeof type === "string" || typeof type === "function",
            `Missing UI export ${type} (props: ${Object.keys(props ?? {})})`,
          );
          if (typeof type !== "function") return { type, props, key };
          const count = renderCounts.get(type) ?? 0;
          renderCounts.set(type, count + 1);
          const identity = (currentComponent ?? "") + "/" + type.name + ":" + (key ?? count);
          rendered.add(identity);
          if (!componentSlots.has(identity)) componentSlots.set(identity, nextSlot++ * 1000);
          const parentHook = hook,
            parentComponent = currentComponent;
          hook = componentSlots.get(identity);
          currentComponent = identity;
          try {
            return type(props);
          } finally {
            hook = parentHook;
            currentComponent = parentComponent;
          }
        };
        const useState = (initial) => {
          const i = hook++;
          if (!(i in states)) states[i] = typeof initial === "function" ? initial() : initial;
          return [
            states[i],
            (value) => (states[i] = typeof value === "function" ? value(states[i]) : value),
          ];
        };
        const additionalQueries = new Map(),
          additionalQueryErrors = [];
        const load = (name) => {
          if (name === "@getpaseo/plugin") return { defineRpc: (x) => x, defineSettings: (x) => x };
          if (name === "@getpaseo/plugin/client")
            return {
              ...translationApi,
              useRpc: (contract) => (input) => rpc(contract, input),
              useAgent: (id) => {
                assert.equal(id, "", "controlled executor has no native host agent mapping");
                return undefined;
              },
            };
          if (name === "@getpaseo/plugin/client/react-native")
            return { Icon: "Icon", ScrollView: "ScrollView", TextInput: "TextInput" };
          if (name === "@getpaseo/plugin/client/ui")
            return {
              Modal: Object.assign(
                ({ open, ...props }) => (open ? { type: "Modal", props } : null),
                {
                  Content: "ModalContent",
                },
              ),
              SettingsAction: (props) => ({
                type: "Pressable",
                props: { ...props, children: props.actionLabel },
              }),
              Icon: "Icon",
              Loading: "Loading",
              Markdown: "Markdown",
              SettingsCard: "SettingsCard",
              SettingsSection: "SettingsSection",
              SettingsSelect: "SettingsSelect",
            };
          if (name === "react-native")
            return {
              AccessibilityInfo: {
                isReduceMotionEnabled: async () => true,
                addEventListener: () => ({ remove() {} }),
              },
              Animated: {
                Value: class {
                  interpolate() {
                    return this;
                  }
                  setValue() {}
                },
                timing: () => ({ start() {}, stop() {} }),
                loop: () => ({ start() {}, stop() {} }),
                View: "View",
              },
              Easing: { linear: (value) => value },
              Image: "Image",
              Linking: { openURL: async () => {} },
              Platform: { OS: "web", select: (options) => options.web ?? options.default },
              View: "View",
              Text: "Text",
              Pressable: "Pressable",
            };
          if (name === "react/jsx-runtime") return { jsx, jsxs: jsx, Fragment: "Fragment" };
          if (name === "react")
            return {
              useState,
              useSyncExternalStore: createExternalStoreHook(useState, addCleanup),
              useRef: (value) => useState(() => ({ current: value }))[0],
              useEffect: (effect) => addCleanup(effect()),
              useLayoutEffect: (effect) => addCleanup(effect()),
              useMemo: (factory) => factory(),
            };
          if (name === "@tanstack/react-query")
            return {
              useQuery: (o) => {
                if (o.queryKey[0] === "pi-goal-agent") {
                  const key = JSON.stringify(o.queryKey);
                  if (!additionalQueries.has(key)) {
                    const row = { data: undefined, isError: false, promise: undefined };
                    row.promise = Promise.resolve()
                      .then(o.queryFn)
                      .then(
                        (value) => {
                          row.data = value;
                        },
                        (error) => {
                          row.isError = true;
                          additionalQueryErrors.push(error);
                        },
                      );
                    additionalQueries.set(key, row);
                  }
                  return additionalQueries.get(key);
                }
                options = o;
                return query;
              },
            };
          return require(name);
        };
        const fixtureClient = (0, eval)(clientBundle)(load);
        assert.equal(typeof fixtureClient.workflowOwnerQuery, "function");
        stop = fixtureClient.default({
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
          addSidebarHeaderItem: () => () => {},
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
          renderCounts.clear();
          rendered.clear();
          // A refetch timer can fire after cleanup; it must not hide the test's own failure.
          const panel = panels.get("pi-workflows");
          if (!panel) return null;
          const tree = panel.Component(props);
          unmountUnrendered();
          return tree;
        };
        notifyRender = () => render();
        let actionDeadline;
        const withinActionDeadline = async (promise, deadline) => {
          let timer;
          try {
            return await Promise.race([
              promise,
              new Promise((_, reject) => {
                timer = setTimeout(
                  () => reject(Error("Workflow action did not settle")),
                  Math.max(0, deadline - Date.now()),
                );
              }),
            ]);
          } finally {
            clearTimeout(timer);
          }
        };
        const workflowUnsettled = () =>
          observedWorkflowOwner.saved.pending === true ||
          (data?.snapshot?.busy === true && !data.snapshot.dialog);
        const settleWorkflow = async (deadline = Date.now() + 10000) => {
          assert.ok(observedWorkflowOwner, "real rendered workflow owner was observed");
          actionDeadline = deadline;
          while (workflowUnsettled() && Date.now() < deadline) {
            if (observedWorkflowOwner.saved.pending) await tick();
            else await withinActionDeadline(query.refetch(), deadline);
          }
          assert.equal(workflowUnsettled(), false, "controller and non-dialog operation settled");
        };
        const idle = settleWorkflow;
        finishWorkflowActions = () => settleWorkflow(actionDeadline ?? Date.now() + 10000);
        const button = (tree, label) => {
          const node = nodes(tree).find((n) => n.type === "Pressable" && text(n) === label);
          assert.ok(node, label);
          return node;
        };
        let tree = render();
        await query.refetch();
        const observedSource = {
          hostId: props.host.id,
          agentId: props.agentId,
          workspaceId: props.workspaceId,
        };
        observedWorkflowOwner = fixtureClient.workflowOwnerQuery(observedSource, () => {
          throw Error("Workflow observer must never fetch status");
        });
        const observedSourceKey = JSON.stringify([
          observedSource.hostId,
          observedSource.agentId,
          observedSource.workspaceId,
        ]);
        const observedBinding = JSON.stringify([
          service.sessionId,
          identity.runtimeEpoch,
          service.serviceEpoch,
        ]);
        assert.equal(observedWorkflowOwner.sourceKey, observedSourceKey);
        assert.equal(observedWorkflowOwner.saved.latestStatus.sourceKey, observedSourceKey);
        assert.equal(observedWorkflowOwner.saved.latestStatus.result.sessionId, service.sessionId);
        assert.equal(
          observedWorkflowOwner.saved.latestStatus.result.runtimeEpoch,
          identity.runtimeEpoch,
        );
        assert.equal(
          observedWorkflowOwner.saved.latestStatus.result.snapshot.serviceEpoch,
          service.serviceEpoch,
        );
        assert.equal(observedWorkflowOwner.saved.lastGood.sourceKey, observedSourceKey);
        assert.equal(observedWorkflowOwner.saved.binding, observedBinding);
        assert.equal(observedWorkflowOwner.saved.lastGood.binding, observedBinding);
        assert.equal(observedWorkflowOwner.saved.lastGood.value.sessionId, service.sessionId);
        assert.equal(
          observedWorkflowOwner.saved.lastGood.value.runtimeEpoch,
          identity.runtimeEpoch,
        );
        assert.equal(
          observedWorkflowOwner.saved.lastGood.value.snapshot.serviceEpoch,
          service.serviceEpoch,
        );
        assert.equal(data.sessionId, service.sessionId);
        assert.equal(data.runtimeEpoch, identity.runtimeEpoch);
        assert.equal(data.snapshot.serviceEpoch, service.serviceEpoch);
        assert.ok(notificationCount > 0, "initial successful status notifies the view");
        assert.match(text(notifiedTree), /No goals yet/);
        tree = render();
        button(tree, "New goal").props.onPress();
        tree = render();
        nodes(tree)
          .find((n) => n.type === "TextInput" && n.props?.accessibilityLabel === "New goal")
          .props.onChangeText("Native goal preview");
        tree = render();
        const start = button(tree, "Create");
        start.props.onPress();
        start.props.onPress();
        await pending.at(-1);
        await idle();
        await query.refetch();
        tree = render();
        assert.equal(paidIntents, 0);
        assert.deepEqual(launchStages, [], "Create performs no launch preflight or preparation");
        assert.equal(
          requests.filter((r) => r.name === "workflows_control").length,
          1,
          "synchronous lock prevents duplicate start",
        );

        const draft = data.snapshot.delegatedGoals.entries[0];
        assert.equal(data.snapshot.delegatedGoals.entries.length, 1);
        assert.equal(draft.status, "paused", "Create saves metadata without paid work");
        assert.equal(draft.child, null);
        assert.equal(data.snapshot.goal, null);
        assert.equal(runtime.activeGoal, undefined);
        const startCoordinator = button(tree, "Start");
        let enterStatus, releaseStatus;
        const statusEntered = new Promise((resolve) => {
          enterStatus = resolve;
        });
        const statusWait = new Promise((resolve) => {
          releaseStatus = resolve;
        });
        workflowStatusGate = { enter: enterStatus, wait: statusWait };
        releaseWorkflowStatus = releaseStatus;
        const startDeadline = Date.now() + 10000;
        actionDeadline = startDeadline;
        let startIdle, startFailure;
        try {
          startCoordinator.props.onPress();
          startCoordinator.props.onPress();
          await withinActionDeadline(pending.at(-1), startDeadline);
          await withinActionDeadline(statusEntered, startDeadline);
          assert.equal(
            observedWorkflowOwner.saved.pending,
            true,
            "control RPC settled while the real controller still awaits its status refetch",
          );
          assert.equal(
            states.some((value) => value?.pending === true),
            false,
            "legacy hook-state idle predicate misses actual controller pending",
          );
          let idleSettled = false;
          startIdle = idle(startDeadline);
          void startIdle.then(
            () => {
              idleSettled = true;
            },
            () => {
              idleSettled = true;
            },
          );
          await tick();
          assert.equal(idleSettled, false, "idle cannot settle before the held controller refetch");
        } catch (error) {
          startFailure = error;
          throw error;
        } finally {
          workflowStatusGate = undefined;
          releaseStatus();
          if (startIdle) {
            try {
              await startIdle;
            } catch (error) {
              if (startFailure)
                throw new AggregateError([startFailure, error], "Start and settlement failed");
              throw error;
            }
          }
        }
        await query.refetch();
        tree = render();
        assert.equal(paidIntents, 0, "Start still requires explicit paid confirmation");
        assert.deepEqual(launchStages, [], "Unconfirmed Start performs no launch preparation");
        assert.equal(
          requests.filter(
            (r) => r.name === "workflows_control" && r.input.request.action === "goals.start",
          ).length,
          1,
          "duplicate Start clicks send one intent",
        );
        assert.match(text(tree), /paid model calls/);
        button(tree, "Confirm").props.onPress();
        await pending.at(-1);
        await idle();
        await query.refetch();
        tree = render();
        assert.equal(paidIntents, 1);
        const started = data.snapshot.delegatedGoals.entries[0];
        assert.equal(started.id, draft.id);
        assert.equal(started.status, "active");
        assert.equal(started.child.attempt, 1);
        const startRequest = requests.find(
          (r) => r.name === "workflows_control" && r.input.request.action === "goals.start",
        ).input;
        await rpc(handlers.get("workflows_control").contract, startRequest);
        assert.equal(paidIntents, 1, "exact request retry never starts another coordinator");
        assert.equal(runtime.activeGoal, undefined);
        assert.match(text(tree), /Native goal preview/);

        // QueryObserver must notify even though available:false is a successful
        // response (isError remains false). A callback from the previous render
        // must re-check the live binding/availability before sending a mutation.
        const stalePause = button(tree, "Pause");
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
              entries: [
                ...data.snapshot.delegatedGoals.entries,
                ...Array.from({ length: 62 }, (_, index) => ({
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
              ],
            },
          },
        };
        statusOverride = richStatus;
        await query.refetch();
        tree = notifiedTree;
        // The selected goal stays open; its list shows the delegated history.
        assert.match(text(tree), /Native goal preview/);
        button(tree, "Goals").props.onPress();
        tree = render();
        assert.match(
          text(tree),
          /Completed · 62/,
          "reactive render shows real-shaped delegated history",
        );
        // The active goal may reopen on its own; lock and history checks use the list.
        const listView = () => {
          const back = nodes(tree).find((n) => n.type === "Pressable" && text(n) === "Goals");
          if (back) {
            back.props.onPress();
            tree = render();
          }
          return tree;
        };
        const openGoal = () => {
          nodes(render())
            .find((n) => n.type === "Pressable" && text(n).includes("Native goal preview"))
            .props.onPress();
          return (tree = render());
        };
        // Take a goal's Pause callback from its detail view, then return to the list.
        const pauseFromDetail = () => {
          const detail = openGoal();
          const pause = button(detail, "Pause");
          button(detail, "Goals").props.onPress();
          tree = render();
          return pause;
        };
        statusOverride = { available: false, sessionId: null, runtimeEpoch: null, snapshot: null };
        await query.refetch();
        tree = notifiedTree;
        listView();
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
        listView();
        assert.match(
          text(tree),
          /Completed · 62/,
          "same-data recovery keeps the last-good history",
        );
        assert.equal(button(tree, "New goal").props.disabled, false, "verified recovery unlocks");

        const priorBindingCallback = pauseFromDetail();
        const requestsBeforeBindingSwap = requests.filter(
          (r) => r.name === "workflows_control",
        ).length;
        const replacementRuntimeEpoch = randomUUID();
        statusOverride = { ...richStatus, runtimeEpoch: replacementRuntimeEpoch };
        await query.refetch();
        tree = notifiedTree;
        listView();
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

        tree = render();
        assert.ok(
          nodes(tree).some(
            (n) => n.type === "Pressable" && text(n).includes("Native goal preview"),
          ),
          "stale prior-binding callback leaves the replacement binding in the goal list",
        );
        const oldSourceCallback = pauseFromDetail();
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
        listView();

        statusFailure = true;
        const retryNotificationsBefore = notificationCount;
        await query.refetch();
        assert.ok(
          notificationCount >= retryNotificationsBefore + 2,
          "retry-stage error is notified",
        );
        assert.equal(isError, true);
        assert.equal(retryStageErrorState, false, "retry-stage render happens before isError");
        assert.equal(button(retryStageTree, "New goal").props.disabled, true);
        assert.equal(isError, true, "terminal query state follows the locked retry-stage render");
        assert.equal(button(notifiedTree, "New goal").props.disabled, true);
        statusFailure = false;
        await query.refetch();
        tree = notifiedTree;
        assert.equal(
          button(tree, "New goal").props.disabled,
          false,
          "same-binding recovery unlocks",
        );

        loseReply = true;
        openGoal();
        button(tree, "Pause").props.onPress();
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
        assert.equal(
          nodes(tree).some(
            (n) => n.type === "Pressable" && text(n) === "I reviewed the refreshed status",
          ),
          false,
        );
        assert.equal(
          button(tree, "Resume").props.disabled,
          false,
          "controls unlock once the refreshed state is in",
        );
        assert.equal(paidIntents, 1, "no automatic retry");
        assert.equal(data.snapshot.delegatedGoals.entries[0].status, "paused");
        assert.equal(data.snapshot.delegatedGoals.entries[0].child.taskId, started.child.taskId);
        button(tree, "Resume").props.onPress();
        await pending.at(-1);
        await idle();
        await query.refetch();
        tree = render();
        assert.equal(paidIntents, 1, "Resume requires a new explicit paid confirmation");
        assert.deepEqual(launchStages, ["preflight", "prepareStart", "start"]);
        button(tree, "Confirm").props.onPress();
        await pending.at(-1);
        await idle();
        await query.refetch();
        tree = render();
        const resumed = data.snapshot.delegatedGoals.entries[0];
        assert.equal(paidIntents, 2);
        assert.equal(resumed.status, "active");
        assert.equal(launchReceipt, undefined);
        assert.deepEqual(launchStages, [
          "preflight",
          "prepareStart",
          "start",
          "preflight",
          "prepareResume",
          "resume",
        ]);
        assert.equal(resumed.id, draft.id);
        assert.equal(resumed.child.taskId, started.child.taskId);
        assert.equal(resumed.child.attempt, started.child.attempt + 1);
        assert.notEqual(resumed.child.childId, started.child.childId);
        assert.equal(data.snapshot.goal, null);
        assert.equal(runtime.activeGoal, undefined);
        // Inventory is asynchronous and never blocks Goal controls.
        const inventoryDeadline = Date.now() + 10000;
        while (!data.snapshot.worktrees.length && Date.now() < inventoryDeadline) {
          await tick();
          await query.refetch();
        }
        tree = render();
        button(tree, "Show all worktrees").props.onPress();
        tree = render();
        const worktreeRow = nodes(tree).find(
          (n) => n.type === "Pressable" && text(n).includes("fixture-worktree"),
        );
        assert.ok(worktreeRow, "actual Git worktree appears in inventory");
        worktreeRow.props.onPress();
        tree = render();
        const openWorkspaceLink = nodes(tree).find(
          (n) =>
            n.type === "Pressable" &&
            n.props.accessibilityLabel === "Open workspace " + join(dir, "other"),
        );
        assert.ok(openWorkspaceLink, "real worktree path link is available");
        assert.equal(openWorkspaceLink.props.disabled, false);
        openWorkspaceLink.props.onPress();
        await pending.at(-1);
        await idle();
        assert.equal(opened[0].source.path, join(dir, "other"));
        assert.equal(opened[0].source.projectId, "project");
        assert.match(opened[0].idempotencyKey, /^pi-worktree:/);
        // Navigation follows the client's post-mutation refresh.
        const navigationDeadline = Date.now() + 10000;
        while (!navigated.length && Date.now() < navigationDeadline) await tick();
        assert.equal(navigated[0].workspaceId, "new-workspace");
        assert.equal(paidIntents, 2, "opening a workspace starts no model");

        // A mutation can finish after the view switches source. Its response must
        // not navigate from, or otherwise complete a caller in, the old view.
        releaseControl = undefined;
        holdControl = true;
        tree = render();
        nodes(tree)
          .find(
            (n) =>
              n.type === "Pressable" &&
              n.props.accessibilityLabel === "Open workspace " + join(dir, "other"),
          )
          .props.onPress();
        while (!releaseControl) await tick();
        props.agentId = "agent-b";
        render();
        const statusRequests = () => requests.filter((r) => r.name === "workflows_status").length;
        const statusBeforeRelease = statusRequests();
        releaseControl();
        holdControl = false;
        await pending.at(-1);
        await idle();
        // The late response is handled after the client's own status refresh.
        const lateDeadline = Date.now() + 10000;
        while (statusRequests() === statusBeforeRelease && Date.now() < lateDeadline) await tick();
        assert.ok(statusRequests() > statusBeforeRelease, "the late response was processed");
        const settleUntil = Date.now() + 500;
        while (Date.now() < settleUntil) await tick();
        assert.equal(navigated.length, 1, "late response cannot navigate after source switch");
        props.agentId = "agent";
        tree = render();
        const previous = requests.find((r) => r.name === "workflows_control").input;
        wrongWorkspace = true;
        await assert.rejects(
          rpc(handlers.get("workflows_control").contract, previous),
          /workspace/,
        );
        assert.equal(paidIntents, 2);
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
        await Promise.all([...additionalQueries.values()].map((row) => row.promise));
        assert.ok(
          additionalQueries.size > 0,
          "actual child evidence queries ran independently of workflow status",
        );
        // Since #100 an unavailable coordinator status is a query error, so the
        // Goal agent link survives transient polls. This fixture has no
        // coordinator; that error is expected, any other is not.
        assert.deepEqual(
          additionalQueryErrors.filter(
            (error) => error?.message !== "Coordinator status unavailable",
          ),
          [],
          "ancillary private RPC failures must not be ignored",
        );
      } finally {
        for (const cleanup of [
          releaseWorkflowStatus,
          finishWorkflowActions,
          stop,
          () => service.dispose(),
          () => endpoint.close(),
        ]) {
          try {
            await cleanup();
          } catch (error) {
            fixtureCleanupErrors.push(error);
          }
        }
      }
    } catch (error) {
      fixtureFailed = true;
      fixtureFailure = error;
    } finally {
      try {
        globalThis.__paeDelegatedGoalExecutorV1 = previousExecutor;
      } catch (error) {
        fixtureCleanupErrors.push(error);
      }
      try {
        configureGoalBackend(previousGoalSettings);
        assert.deepEqual(goalBackendSettings(), previousGoalSettings);
      } catch (error) {
        fixtureCleanupErrors.push(error);
      }
      if (!fixtureCleanupErrors.length) {
        try {
          await rm(dir, { recursive: true, force: true });
        } catch (error) {
          fixtureCleanupErrors.push(error);
        }
      }
    }
    if (fixtureCleanupErrors.length)
      throw new AggregateError(
        [...(fixtureFailed ? [fixtureFailure] : []), ...fixtureCleanupErrors],
        "Workflow fixture cleanup failed; owned state retained when settlement is uncertain",
      );
    if (fixtureFailed) throw fixtureFailure;
  },
);
