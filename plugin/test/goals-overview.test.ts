import test from "node:test";
import assert from "node:assert/strict";
import {
  goalLane,
  goalRepoName,
  goalNeeds,
  goalWaits,
  projectGoals,
  layoutGoalGraph,
  goalGraphPath,
  graphNodeWidth,
} from "../client/goals-overview-model.ts";
import type { DelegatedGoal } from "../client/delegated-goals.tsx";
import { curveIntersectsNode } from "../client/goal-dependency-graph.ts";
import { goalWaitDate, goalWaitDateOptions } from "../client/goal-history.ts";
function goal(id: string, extra: Partial<DelegatedGoal> = {}): DelegatedGoal {
  return {
    id,
    revision: 1,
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
  };
}
test("projection distinguishes authorized queues, paused readiness, active and terminal; filters only loaded titles/repos and bounds recent done", () => {
  const entries = [
    goal("active", { status: "active" }),
    goal("queue", {
      startState: { state: "queued", runId: "run" },
      management: { repos: ["repo"] },
    }),
    goal("ready"),
    goal("limited", { status: "usage_limited" }),
    ...Array.from({ length: 25 }, (_, i) =>
      goal(`done${i}`, {
        status: "complete",
        story: {
          version: 1,
          timeline: [{ id: `${i}`, kind: "completed", text: "done", at: i }],
          activity: [],
        },
      }),
    ),
  ];
  assert.deepEqual(entries.slice(0, 4).map(goalLane), ["running", "queued", "paused", "paused"]);
  const projection = projectGoals(entries, { showDone: true });
  assert.deepEqual(projection.counts, { running: 1, queued: 1, paused: 2, done: 25 });
  assert.equal(projection.lanes.done.length, 20);
  assert.equal(projection.lanes.done[0].id, "done24");
  assert.equal(projectGoals(entries).lanes.done.length, 0);
  const filtered = projectGoals(entries, { repo: "repo", search: "QUEUE" });
  assert.deepEqual(
    filtered.lanes.queued.map((entry) => entry.id),
    ["queue"],
  );
  assert.deepEqual(filtered.counts, projection.counts);
  assert.equal(
    projectGoals([goal("multiline", { text: "Visible title\nUnsearched objective body" })], {
      search: "objective body",
    }).lanes.paused.length,
    0,
  );
});
test("repository display names never change full-path filter identity, including duplicate basenames", () => {
  const a = "/home/theo/Workspace/project",
    b = "/other/checkout/project";
  assert.equal(goalRepoName(a), "project");
  assert.equal(goalRepoName(b + "/"), "project");
  assert.equal(goalRepoName("C:\\work\\project"), "project");
  const entries = [
    goal("a", { management: { repos: [a] } }),
    goal("b", { management: { repos: [b] } }),
    goal("none"),
  ];
  assert.deepEqual(projectGoals(entries).repos, [a, b]);
  assert.deepEqual(
    projectGoals(entries, { repo: b }).lanes.paused.map((goal) => goal.id),
    ["b"],
  );
  assert.equal(projectGoals(entries, { repo: "project" }).lanes.paused.length, 0);
});
test("needs-you includes only pending questions, green open PRs and recorded decision statuses", () => {
  const question = {
    id: "q",
    revision: 1,
    at: 1,
    workerEpoch: "epoch",
    status: "pending" as const,
    request: { kind: "questionnaire" as const, questions: [] },
  };
  const pr = {
    ref: "#1",
    url: "https://example.test/pr",
    state: "open" as const,
    ci: "green" as const,
    checkedAt: 1,
  };
  const entries = [
    goal("a", {
      status: "active",
      story: {
        version: 1,
        timeline: [],
        activity: [],
        questions: [question, { ...question, id: "answered", status: "answered" }],
      },
      prs: [pr, { ...pr, ref: "#2", ci: "pending" }, { ...pr, ref: "#3", state: "merged" }],
    }),
    goal("blocked", { status: "blocked" }),
    goal("budget", { status: "budget_limited" }),
    goal("usage", { status: "usage_limited" }),
    goal("paused"),
    goal("waiting", { status: "active", waiting: "workers" }),
  ];
  assert.deepEqual(
    goalNeeds(entries).map(({ kind, goal }) => [kind, goal.id]),
    [
      ["question", "a"],
      ["merge", "a"],
      ["decision", "blocked"],
      ["decision", "budget"],
      ["decision", "usage"],
    ],
  );
});
test("wait reasons include unresolved/cleared prerequisites and future dates, not completed or expired ones", () => {
  const entry = goal("q", {
    management: {
      depends: ["done", "cleared", "missing"],
      wait: "2026-01-01T00:00:00Z",
      scheduled: "2026-03-01T00:00:00Z",
    },
  });
  assert.deepEqual(
    goalWaits(
      entry,
      [goal("done", { status: "complete" }), goal("cleared", { status: "cleared" })],
      Date.parse("2026-02-01"),
    ),
    { after: ["cleared", "missing"], until: Date.parse("2026-03-01") },
  );
});
test("graph preserves individual dependency edges, including skipped layers, unknown nodes and done ancestors; never tasks/workers", () => {
  const entries = [
    goal("a", { status: "complete" }),
    goal("b", { management: { depends: ["a"] } }),
    goal("c", {
      management: { depends: ["a", "b", "unknown"] },
      planning: { dependencies: [{ taskId: "t2", waitsFor: ["t1"] }], blockers: [] },
    }),
    goal("independent"),
  ];
  const graph = layoutGoalGraph(entries, [entries[2], entries[3]]);
  assert.deepEqual(
    new Set(graph.nodes.map((node) => node.id)),
    new Set(["a", "b", "c", "unknown", "independent"]),
  );
  assert.equal(graph.nodes.find((node) => node.id === "unknown")?.goal, undefined);
  assert.deepEqual(
    new Set(graph.edges.map((edge) => `${edge.from}/${edge.to}`)),
    new Set(["a/b", "a/c", "b/c", "unknown/c"]),
  );
  const node = (id: string) => graph.nodes.find((node) => node.id === id)!;
  assert.equal(node("a").layer, 0);
  assert.equal(node("b").layer, 1);
  assert.equal(node("c").layer, 2);
  const long = graph.edges.find((edge) => edge.from === "a" && edge.to === "c")!;
  assert.ok(long.curves.length > 1, "the direct skipped-layer path would hit b");
  for (const edge of graph.edges) {
    assert.equal(edge.start.y, node(edge.from).y + node(edge.from).height);
    assert.equal(edge.end.y, node(edge.to).y);
    assert.deepEqual(edge.curves[0].start, edge.start);
    assert.deepEqual(edge.curves.at(-1)?.end, edge.end);
    for (const curve of edge.curves) {
      for (const other of graph.nodes.filter(
        (node) => node.id !== edge.from && node.id !== edge.to,
      ))
        assert.equal(curveIntersectsNode(curve, other), false);
      for (const point of [curve.start, curve.control1, curve.control2, curve.end]) {
        assert.ok(point.x >= 0 && point.x <= graph.width);
        assert.ok(point.y >= 0 && point.y <= graph.height);
      }
    }
  }
  assert.deepEqual(goalGraphPath(graph.edges, "b"), new Set(["a", "b", "c"]));
});
test("graph is bounded on cyclic or self dependencies and discloses affected nodes", () => {
  const entries = [
    goal("a", { management: { depends: ["b"] } }),
    goal("b", { management: { depends: ["a"] } }),
  ];
  const graph = layoutGoalGraph(entries, entries);
  assert.equal(graph.edges.length, 2);
  assert.ok(graph.nodes.every((node) => node.cyclic));
});
test("parent barycentres remove a crossing and layers share a centre; list order is topological", () => {
  const entries = [
    goal("a"),
    goal("b"),
    goal("d", { management: { depends: ["b"] } }),
    goal("c", { management: { depends: ["a"] } }),
  ];
  const graph = layoutGoalGraph(entries, entries);
  assert.deepEqual(
    graph.nodes.map((node) => node.id),
    ["a", "b", "c", "d"],
  );
  const centre = (layer: number) => {
    const nodes = graph.nodes.filter((node) => node.layer === layer);
    return (
      (Math.min(...nodes.map((node) => node.x)) +
        Math.max(...nodes.map((node) => node.x + graphNodeWidth))) /
      2
    );
  };
  assert.equal(centre(0), centre(1));
  for (const edge of graph.edges)
    assert.ok(
      graph.nodes.findIndex((node) => node.id === edge.from) <
        graph.nodes.findIndex((node) => node.id === edge.to),
    );
});
test("barycentres use centred parent coordinates across differently sized layers", () => {
  const entries = [
    goal("a"),
    goal("b"),
    goal("c"),
    goal("d"),
    goal("e", { management: { depends: ["a"] } }),
    goal("f", { management: { depends: ["d"] } }),
    goal("x", { management: { depends: ["f", "b"] } }),
    goal("y", { management: { depends: ["e", "c"] } }),
  ];
  const graph = layoutGoalGraph(entries, entries);
  const centre = (id: string) => graph.nodes.find((node) => node.id === id)!.x + graphNodeWidth / 2;
  assert.equal((centre("f") + centre("b")) / 2, (centre("e") + centre("c")) / 2);
  assert.deepEqual(
    graph.nodes.filter((node) => node.layer === 2).map((node) => node.id),
    ["x", "y"],
    "equal parent barycentres preserve stable order",
  );
});
test("edges have distinct centre-adjacent ports and use measured source heights", () => {
  const entries = [
    goal("a"),
    goal("b", { management: { depends: ["a"] } }),
    goal("c", { management: { depends: ["a"] } }),
    goal("d", { management: { depends: ["a", "b", "c"] } }),
  ];
  const graph = layoutGoalGraph(entries, entries, { a: 143, b: 72, c: 95, d: 60 });
  for (const node of graph.nodes) {
    assert.equal(node.height, { a: 143, b: 72, c: 95, d: 60 }[node.id]);
    const outgoing = graph.edges.filter((edge) => edge.from === node.id),
      incoming = graph.edges.filter((edge) => edge.to === node.id);
    assert.equal(new Set(outgoing.map((edge) => edge.start.x)).size, outgoing.length);
    assert.equal(new Set(incoming.map((edge) => edge.end.x)).size, incoming.length);
    for (const edge of outgoing) {
      assert.equal(edge.start.y, node.y + node.height);
      assert.ok(Math.abs(edge.start.x - (node.x + graphNodeWidth / 2)) <= 24);
    }
    for (const edge of incoming)
      assert.ok(Math.abs(edge.end.x - (node.x + graphNodeWidth / 2)) <= 24);
    assert.ok(node.y + node.height < graph.height);
  }
  assert.equal(
    new Set(graph.edges.map((edge) => JSON.stringify(edge.curves))).size,
    graph.edges.length,
  );
});
test("unobstructed layer-skipping edges stay direct instead of detouring to the canvas edge", () => {
  const entries = [
    goal("a"),
    goal("b"),
    goal("c", { management: { depends: ["b"] } }),
    goal("d", { management: { depends: ["a", "c"] } }),
    goal("e", { management: { depends: ["c"] } }),
    goal("f", { management: { depends: ["c"] } }),
  ];
  const graph = layoutGoalGraph(entries, entries),
    edge = graph.edges.find((edge) => edge.from === "a" && edge.to === "d")!;
  assert.equal(edge.curves.length, 1);
  const curve = edge.curves[0];
  assert.equal(curve.control1.x, edge.start.x);
  assert.equal(curve.control2.x, edge.end.x);
  assert.ok(
    graph.nodes.find((node) => node.id === "d")!.layer >
      graph.nodes.find((node) => node.id === "a")!.layer + 1,
  );
});
test("wait dates use locale day/month and add a minute-resolution time only today or tomorrow", () => {
  const now = new Date(2026, 11, 21, 23, 30).getTime();
  for (const day of [21, 22]) {
    const options = goalWaitDateOptions(new Date(2026, 11, day, 23, 45).getTime(), now);
    assert.equal(options.hour, "numeric");
    assert.equal(options.minute, "2-digit");
    assert.equal(options.second, undefined);
  }
  const later = new Date(2026, 11, 25, 21, 8, 42).getTime();
  const options = goalWaitDateOptions(later, now);
  assert.deepEqual(options, { day: "numeric", month: "short" });
  for (const locale of ["en-GB", "fr-FR", "zh-CN"])
    assert.equal(
      goalWaitDate(later, now, locale),
      new Intl.DateTimeFormat(locale, options).format(later),
    );
});
