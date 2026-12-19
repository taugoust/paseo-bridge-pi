import type { DelegatedGoal } from "./delegated-goals";
import { goalShortTitle } from "./goal-title.ts";

export const goalLanes = ["running", "queued", "paused", "done"] as const;
export type GoalLane = (typeof goalLanes)[number];
export const goalDone = (goal: DelegatedGoal) =>
  goal.status === "complete" || goal.status === "cleared";
export function goalLane(goal: DelegatedGoal): GoalLane {
  if (goalDone(goal)) return "done";
  if (goal.startState?.state === "queued") return "queued";
  return goal.status === "active" ? "running" : "paused";
}
export function goalWaits(goal: DelegatedGoal, entries: readonly DelegatedGoal[], now: number) {
  const after = (goal.management?.depends ?? []).filter(
    (id) => !entries.some((other) => other.id === id && other.status === "complete"),
  );
  const dates = [goal.management?.wait, goal.management?.scheduled].filter(
    (date): date is string => !!date && Date.parse(date) > now,
  );
  return { after, until: dates.length ? Math.max(...dates.map(Date.parse)) : undefined };
}
export type GoalNeed =
  | {
      kind: "question";
      goal: DelegatedGoal;
      question: NonNullable<NonNullable<DelegatedGoal["story"]>["questions"]>[number];
    }
  | { kind: "merge"; goal: DelegatedGoal; pr: NonNullable<DelegatedGoal["prs"]>[number] }
  | { kind: "decision"; goal: DelegatedGoal };
export function goalNeeds(entries: readonly DelegatedGoal[]): GoalNeed[] {
  return entries.flatMap((goal): GoalNeed[] => [
    ...(goal.story?.questions ?? [])
      .filter((q) => q.status === "pending")
      .map((question): GoalNeed => ({ kind: "question", goal, question })),
    ...(goal.prs ?? [])
      .filter((pr) => pr.state === "open" && pr.ci === "green")
      .map((pr): GoalNeed => ({ kind: "merge", goal, pr })),
    ...(["blocked", "usage_limited", "budget_limited"].includes(goal.status)
      ? [{ kind: "decision" as const, goal }]
      : []),
  ]);
}
const lastAt = (goal: DelegatedGoal) =>
  Math.max(
    0,
    ...(goal.story?.timeline ?? []).map((event) => event.at),
    ...(goal.story?.activity ?? []).map((event) => event.at),
  );
export function projectGoals(
  entries: readonly DelegatedGoal[],
  options: {
    repo?: string;
    search?: string;
    showDone?: boolean;
    doneLimit?: number;
  } = {},
) {
  const filtered = entries.filter(
    (goal) =>
      (!options.repo || goal.management?.repos?.includes(options.repo)) &&
      (!options.search ||
        goalShortTitle(goal.text).toLocaleLowerCase().includes(options.search.toLocaleLowerCase())),
  );
  const lanes = Object.fromEntries(
    goalLanes.map((lane) => [lane, filtered.filter((goal) => goalLane(goal) === lane)]),
  ) as Record<GoalLane, DelegatedGoal[]>;
  lanes.done.sort((a, b) => lastAt(b) - lastAt(a) || a.id.localeCompare(b.id));
  const counts = Object.fromEntries(
    goalLanes.map((lane) => [lane, entries.filter((goal) => goalLane(goal) === lane).length]),
  ) as Record<GoalLane, number>;
  const doneTotal = lanes.done.length;
  lanes.done = options.showDone ? lanes.done.slice(0, options.doneLimit ?? 20) : [];
  return {
    lanes,
    counts,
    needs: goalNeeds(filtered),
    doneTotal,
    repos: [...new Set(entries.flatMap((goal) => goal.management?.repos ?? []))].sort(),
  };
}
export type GoalGraphNode = {
  id: string;
  goal?: DelegatedGoal;
  layer: number;
  x: number;
  y: number;
  cyclic: boolean;
};
export type GoalGraphEdge = { from: string; to: string; points: { x: number; y: number }[] };
export const graphNodeWidth = 250,
  graphNodeHeight = 116;
/** Only saved inter-Goal dependencies. Include filtered prerequisites (even done)
 * and explicit unknown nodes, never task dependencies or worker containment. */
export function layoutGoalGraph(
  entries: readonly DelegatedGoal[],
  visible: readonly DelegatedGoal[],
) {
  const all = new Map(entries.map((goal) => [goal.id, goal]));
  const included = new Set<string>();
  function include(id: string) {
    if (included.has(id)) return;
    included.add(id);
    for (const dep of all.get(id)?.management?.depends ?? []) include(dep);
  }
  visible.forEach((goal) => include(goal.id));
  const edges = [...included].flatMap((to) =>
    (all.get(to)?.management?.depends ?? []).map((from) => ({ from, to })),
  );
  const remaining = new Map([...included].map((id) => [id, 0]));
  const children = new Map<string, string[]>();
  for (const edge of edges) {
    remaining.set(edge.to, remaining.get(edge.to)! + 1);
    children.set(edge.from, [...(children.get(edge.from) ?? []), edge.to]);
  }
  const ready = [...included].filter((id) => remaining.get(id) === 0);
  const depth = new Map<string, number>();
  const layers = new Map<string, number>();
  for (let cursor = 0; cursor < ready.length; cursor++) {
    const id = ready[cursor];
    const layer = depth.get(id) ?? 0;
    layers.set(id, layer);
    for (const child of children.get(id) ?? []) {
      depth.set(child, Math.max(depth.get(child) ?? 0, layer + 1));
      remaining.set(child, remaining.get(child)! - 1);
      if (remaining.get(child) === 0) ready.push(child);
    }
  }
  const pending = new Set([...included].filter((id) => !layers.has(id)));
  const cycleLayer = Math.max(-1, ...layers.values()) + 1;
  pending.forEach((id) => layers.set(id, cycleLayer));
  const rows = new Map<number, string[]>();
  for (const id of included) {
    const layer = layers.get(id)!;
    rows.set(layer, [...(rows.get(layer) ?? []), id]);
  }
  const columns = Math.max(1, ...[...rows.values()].map((row) => row.length));
  const baseWidth = columns * 280 + 40;
  const nodes: GoalGraphNode[] = [...included].map((id) => {
    const layer = layers.get(id)!,
      row = rows.get(layer)!;
    return {
      id,
      goal: all.get(id),
      layer,
      cyclic: pending.has(id),
      x: (baseWidth - row.length * 280) / 2 + row.indexOf(id) * 280,
      y: 58 + layer * 212,
    };
  });
  const byId = new Map(nodes.map((node) => [node.id, node]));
  let longEdges = 0;
  const routed: GoalGraphEdge[] = edges.map(({ from, to }, index) => {
    const a = byId.get(from)!,
      b = byId.get(to)!;
    const start = { x: a.x + graphNodeWidth / 2, y: a.y + graphNodeHeight };
    const end = { x: b.x + graphNodeWidth / 2, y: b.y };
    const offset = 18 + ((index + 1) / (edges.length + 1)) * 58;
    // Long edges travel outside every card row, rather than disappearing behind
    // intermediate nodes. Each edge has its own polyline and arrowhead.
    const points =
      b.layer === a.layer + 1
        ? [start, { x: start.x, y: start.y + offset }, { x: end.x, y: start.y + offset }, end]
        : [
            start,
            { x: start.x, y: start.y + offset },
            { x: baseWidth + ++longEdges * 12, y: start.y + offset },
            { x: baseWidth + longEdges * 12, y: end.y - 20 },
            { x: end.x, y: end.y - 20 },
            end,
          ];
    return { from, to, points };
  });
  return {
    nodes,
    edges: routed,
    width: baseWidth + longEdges * 12 + 30,
    height: Math.max(240, 58 + rows.size * 212),
  };
}
export function goalGraphPath(edges: readonly GoalGraphEdge[], selected?: string) {
  const ids = new Set(selected ? [selected] : []);
  function walk(id: string, upstream: boolean, visited: Set<string>) {
    if (visited.has(id)) return;
    visited.add(id);
    ids.add(id);
    for (const edge of edges) {
      if ((upstream ? edge.to : edge.from) === id)
        walk(upstream ? edge.from : edge.to, upstream, visited);
    }
  }
  if (selected) {
    walk(selected, true, new Set());
    walk(selected, false, new Set());
  }
  return ids;
}
