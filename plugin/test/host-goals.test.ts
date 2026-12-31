import test from "node:test";
import assert from "node:assert/strict";
import {
  goalOwnerCandidates,
  mergeHostGoals,
  skippedGoalsNotice,
  routeHostGoal,
  limitOwnerReads,
  type GoalOwner,
} from "../client/host-goals-model.ts";
import { projectGoals, layoutGoalGraph } from "../client/goals-overview-model.ts";
import {
  workflowOwnerQuery,
  workflowOwnerView,
  workflowOwnerPost,
} from "../client/workflow-controller.ts";
import type { WorkflowSnapshot } from "../shared/workflows.ts";
import type { DelegatedGoal } from "../client/delegated-goals.tsx";
const owner = (id: string): GoalOwner => ({
  id,
  agentId: `agent-${id}`,
  workspaceId: `workspace-${id}`,
  title: `Owner ${id}`,
});
const goal = (id: string, extra: Partial<DelegatedGoal> = {}): DelegatedGoal => ({
  id,
  revision: 9,
  text: id,
  status: "paused",
  tasks: [],
  child: null,
  tokenBudget: null,
  tokensUsed: 0,
  automaticTurns: 0,
  noProgressTurns: 0,
  summary: null,
  waiting: null,
  ...extra,
});
const snapshot = (sessionId: string, entries: DelegatedGoal[]): WorkflowSnapshot => ({
  protocol: 1,
  sessionId,
  serviceEpoch: `service-${sessionId}`,
  cwd: "/fixture",
  model: null,
  busy: false,
  idle: true,
  notice: null,
  operationId: null,
  operationAction: null,
  protectedPaths: [],
  dialog: null,
  worktrees: [],
  worktreeError: null,
  worktreeLoading: false,
  goal: null,
  lastCompletion: null,
  limits: { automaticTurns: null, noProgressTurns: null },
  capabilities: { delegatedGoals: true, delegatedGoalExecution: true },
  delegatedGoals: { version: 1, revision: 1, entries },
});
const result = (snapshot: WorkflowSnapshot, runtimeEpoch = "r") => ({
  available: true,
  sessionId: snapshot.sessionId,
  runtimeEpoch,
  snapshot,
});

test("host discovery includes eligible Pi owners but never archived or workspace-less conversations", () => {
  const agents = [
    { id: "a", provider: "pi", workspaceId: "one", title: "A" },
    {
      id: "b",
      provider: "pi",
      workspaceId: "two",
      title: "B",
      background: true,
      labels: { "paseo.independent.state": "dormant" },
    },
    { id: "c", provider: "pi", workspaceId: "three", title: "C", archivedAt: "yesterday" },
    { id: "missing", provider: "pi", title: "Missing workspace" },
    { id: "other", provider: "claude", workspaceId: "one", title: "Not Pi" },
  ];
  const owners = goalOwnerCandidates(agents);
  assert.deepEqual(
    owners.map((owner) => owner.id),
    ["a", "b"],
  );
  assert.ok(owners.every((owner) => owner.workspaceId && !owner.archivedAt));
});
test("multi-owner projection merges saved Goals, filters owners and resolves cross-owner dependency IDs", () => {
  const a = owner("a"),
    b = owner("b");
  const rows = [
    {
      owner: a,
      snapshot: snapshot("sa", [
        goal("ga", { status: "complete", management: { repos: ["repo-a"] } }),
      ]),
      loading: false,
    },
    {
      owner: b,
      snapshot: snapshot("sb", [
        goal("gb", { management: { repos: ["repo-b"], depends: ["ga", "missing"] } }),
      ]),
      loading: false,
    },
  ];
  const merged = mergeHostGoals(rows);
  assert.deepEqual(
    merged.entries.map((entry) => entry.id),
    ["ga", "gb"],
  );
  assert.equal(merged.byGoal.get("gb"), b);
  const filtered = projectGoals(merged.entries, {
    owner: b.id,
    ownerOf: (goal) => merged.byGoal.get(goal.id)?.id,
  });
  assert.deepEqual(
    filtered.lanes.paused.map((entry) => entry.id),
    ["gb"],
  );
  const graph = layoutGoalGraph(merged.entries, filtered.lanes.paused);
  assert.deepEqual(
    new Set(graph.edges.map((edge) => `${edge.from}/${edge.to}`)),
    new Set(["ga/gb", "missing/gb"]),
  );
  assert.equal(graph.nodes.find((node) => node.id === "ga")?.goal?.id, "ga");
  assert.equal(graph.nodes.find((node) => node.id === "missing")?.goal, undefined);
});
test("failed owners are named, retained data remains visible, and ambiguous IDs never acquire an arbitrary owner", async () => {
  const a = owner("a"),
    b = owner("b"),
    failed = owner("failed");
  const merged = mergeHostGoals([
    { owner: a, snapshot: snapshot("sa", [goal("ga")]), loading: false },
    { owner: b, snapshot: snapshot("sb", [goal("gb")]), loading: false, error: "offline" },
    { owner: failed, loading: false, error: "unavailable" },
  ]);
  assert.deepEqual(
    merged.entries.map((goal) => goal.id),
    ["ga", "gb"],
  );
  assert.deepEqual(
    merged.failures.map((failure) => failure.owner),
    [b, failed],
  );
  assert.ok(merged.owners.includes(failed));
  assert.equal(merged.skipped, 0);
  const partial = snapshot("sc", [goal("gc")]);
  partial.delegatedGoals = { ...partial.delegatedGoals!, skipped: 2 };
  const skipped = mergeHostGoals([
    {
      owner: a,
      snapshot: { ...partial, delegatedGoals: { ...partial.delegatedGoals, skipped: 1 } },
      loading: false,
    },
    { owner: b, snapshot: partial, loading: false },
  ]);
  assert.equal(skipped.skipped, 3);
  assert.equal(skippedGoalsNotice(skipped.skipped), "3 saved Goals could not be shown.");
  assert.equal(skippedGoalsNotice(1), "1 saved Goal could not be shown.");
  const duplicate = mergeHostGoals([
    { owner: a, snapshot: snapshot("sa", [goal("same")]), loading: false },
    { owner: b, snapshot: snapshot("sb", [goal("same")]), loading: false },
  ]);
  assert.equal(duplicate.byGoal.has("same"), false);
  assert.equal(duplicate.entries.length, 0);
  assert.deepEqual(
    duplicate.failures.map((failure) => failure.owner.id),
    ["a", "b"],
  );
  assert.equal(await routeHostGoal({ expectedGoalId: "same" }, duplicate.byGoal, new Map()), false);
});
test("Start/Pause/question payloads route to their owning conversation with that owner's exact workflow guards", async () => {
  const a = owner("route-a"),
    b = owner("route-b");
  const sa = snapshot("session-a", [goal("action-a")]),
    sb = snapshot("session-b", [goal("action-b")]);
  const qa = workflowOwnerQuery(
    { hostId: "routing-host", agentId: a.agentId, workspaceId: a.workspaceId! },
    async () => result(sa, "runtime-a"),
  );
  const qb = workflowOwnerQuery(
    { hostId: "routing-host", agentId: b.agentId, workspaceId: b.workspaceId! },
    async () => result(sb, "runtime-b"),
  );
  await qa.options.queryFn();
  await qb.options.queryFn();
  const calls: any[] = [];
  const posts = new Map(
    [qa, qb].map((query, i) => [
      [a, b][i].id,
      workflowOwnerPost(query, workflowOwnerView(query, { isError: false }), {
        isCurrent: () => true,
        redraw() {},
        refetch: () => query.options.queryFn(),
        control: async (input) => {
          calls.push(input);
          return { snapshot: [sa, sb][i], openedWorkspaceId: null };
        },
      }),
    ]),
  );
  const merged = mergeHostGoals([
    { owner: a, snapshot: sa, loading: false },
    { owner: b, snapshot: sb, loading: false },
  ]);
  for (const action of ["goals.start", "goals.pause", "goals.answer"]) {
    const fields = {
      operation: "start",
      action,
      expectedGoalId: "action-b",
      expectedEntryRevision: 9,
      ...(action === "goals.answer"
        ? {
            questionId: "q-b",
            questionRevision: 4,
            workerEpoch: "worker-b",
            answer: { kind: "questionnaire", cancelled: false, answers: [] },
          }
        : {}),
    };
    await routeHostGoal(fields, merged.byGoal, posts);
    const call = calls.at(-1);
    assert.equal(call.agentId, b.agentId);
    assert.equal(call.workspaceId, b.workspaceId);
    assert.equal(call.expectedRuntimeEpoch, "runtime-b");
    assert.equal(call.request.sessionId, "session-b");
    assert.equal(call.request.serviceEpoch, sb.serviceEpoch);
    for (const [key, value] of Object.entries(fields)) assert.deepEqual(call.request[key], value);
  }
  assert.equal(calls.length, 3);
  assert.equal(await routeHostGoal({ expectedGoalId: "unknown" }, merged.byGoal, posts), false);
});
test("owner refresh failure, removal and binding replacement invalidate already-rendered action callbacks", async () => {
  const original = snapshot("guard-session", [goal("guard-goal")]);
  let fails = true,
    epoch = "runtime-1",
    current = true,
    writes = 0;
  const ready = Promise.withResolvers<void>();
  const read = async () => {
    if (fails) throw Error("offline");
    return result(original, epoch);
  };
  const query = workflowOwnerQuery(
    { hostId: "guard-host", agentId: "guard-owner", workspaceId: "guard-workspace" },
    async () => {
      await ready.promise;
      return read();
    },
  );
  const work = workflowOwnerQuery(query.source, read, true);
  const first = query.options.queryFn();
  await assert.rejects(work.options.queryFn());
  fails = false;
  ready.resolve();
  await first;
  assert.equal(workflowOwnerView(query, { isError: false }).locked, true);
  await work.options.queryFn();
  assert.equal(workflowOwnerView(query, { isError: false }).locked, false);
  assert.equal(workflowOwnerView(query, { isError: false }).knownGoals, true);
  const post = workflowOwnerPost(query, workflowOwnerView(query, { isError: false }), {
    isCurrent: () => current,
    redraw() {},
    refetch: () => query.options.queryFn(),
    control: async () => {
      writes++;
      return { snapshot: original, openedWorkspaceId: null };
    },
  });
  const fields = {
    operation: "start",
    action: "goals.start",
    expectedGoalId: "guard-goal",
    expectedEntryRevision: 9,
  };
  fails = true;
  await assert.rejects(query.options.queryFn());
  assert.equal(await post(fields), false);
  assert.equal(workflowOwnerView(query, { isError: true }).snapshot, original);
  fails = false;
  epoch = "runtime-2";
  await query.options.queryFn();
  assert.equal(await post(fields), false);
  original.operationId = "active-operation";
  await query.options.queryFn();
  work.reconnect();
  assert.equal(workflowOwnerView(query, { isError: false }).data?.runtimeEpoch, "runtime-2");
  original.operationId = null;
  epoch = "runtime-1";
  await query.options.queryFn();
  current = false;
  assert.equal(await post(fields), false);
  assert.equal(writes, 0);
});
test("Work and Goals retain independent concurrent reads but share the owner control lock", async () => {
  for (const order of [
    [0, 1],
    [1, 0],
  ]) {
    const source = { hostId: String(order), agentId: "same-owner", workspaceId: "workspace" };
    const replies = [
      Promise.withResolvers<ReturnType<typeof result>>(),
      Promise.withResolvers<ReturnType<typeof result>>(),
    ];
    const views = replies.map((reply, i) =>
      workflowOwnerQuery(source, () => reply.promise, i === 0),
    );
    const otherSnapshot = snapshot("other-session", [goal("other-goal")]);
    const otherHost = workflowOwnerQuery({ ...source, hostId: `other-${order}` }, async () =>
      result(otherSnapshot),
    );
    assert.notDeepEqual(views[1].options.queryKey, otherHost.options.queryKey);
    assert.notDeepEqual(views[0].options.queryKey, views[1].options.queryKey);
    const snapshots = [snapshot("session", [goal("work")]), snapshot("session", [goal("goals")])];
    const reads = views.map((view) => view.options.queryFn());
    for (const i of order) {
      replies[i].resolve(result(snapshots[i]));
      await reads[i];
      assert.equal(workflowOwnerView(views[i], { isError: false }).snapshot, snapshots[i]);
    }
    await otherHost.options.queryFn();
    assert.equal(workflowOwnerView(otherHost, { isError: false }).snapshot, otherSnapshot);
    let writes = 0;
    const done = Promise.withResolvers<any>();
    const posts = views.map((view) =>
      workflowOwnerPost(view, workflowOwnerView(view, { isError: false }), {
        isCurrent: () => true,
        redraw() {},
        refetch: async () => {},
        control: () => {
          writes++;
          return done.promise;
        },
      }),
    );
    const first = posts[0]({ operation: "start", action: "worktree.open" });
    assert.equal(await posts[1]({ operation: "start", action: "goals.pause" }), false);
    assert.equal(writes, 1);
    done.resolve({ snapshot: snapshots[0], openedWorkspaceId: null });
    await first;
    views.forEach((view, i) =>
      assert.equal(workflowOwnerView(view, { isError: false }).snapshot, snapshots[i]),
    );
  }
});
test("a Goal detail reads its own full story and a list refresh never replaces it", async () => {
  const source = { hostId: "detail", agentId: "owner", workspaceId: "workspace" };
  const id = "11111111-1111-4111-8111-111111111111";
  const asked: (string | undefined)[] = [];
  const full = snapshot("session", [goal("full")]);
  const listed = snapshot("session", [goal("listed")]);
  const read = async (target: { inspectGoalId?: string }) => {
    asked.push(target.inspectGoalId);
    return result(target.inspectGoalId ? full : listed);
  };
  const detail = workflowOwnerQuery(source, read, false, id);
  const list = workflowOwnerQuery(source, read, false);
  assert.notDeepEqual(detail.options.queryKey, list.options.queryKey);
  await detail.options.queryFn();
  await list.options.queryFn();
  assert.deepEqual(asked, [id, undefined]);
  assert.equal(workflowOwnerView(detail, { isError: false }).snapshot, full);
  assert.equal(workflowOwnerView(list, { isError: false }).snapshot, listed);
});
test("host discovery limits concurrent owner reads and releases queued work", async () => {
  const limit = limitOwnerReads(2),
    releases: (() => void)[] = [],
    started: number[] = [];
  let active = 0,
    maximum = 0;
  const pending = [0, 1, 2, 3].map((id) =>
    limit(async () => {
      started.push(id);
      maximum = Math.max(maximum, ++active);
      await new Promise<void>((resolve) => releases.push(resolve));
      active--;
      return id;
    }),
  );
  assert.deepEqual(started, [0, 1]);
  releases.shift()!();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(started, [0, 1, 2]);
  releases.shift()!();
  await new Promise((resolve) => setImmediate(resolve));
  releases.splice(0).forEach((release) => release());
  assert.deepEqual(await Promise.all(pending), [0, 1, 2, 3]);
  assert.equal(maximum, 2);
});
