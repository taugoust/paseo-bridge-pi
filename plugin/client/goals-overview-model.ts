import type { DelegatedGoal } from "./delegated-goals";
import { goalShortTitle } from "./goal-title.ts";

/** Presentation only: full repository values remain filter identities. */
export function goalRepoName(repo: string): string {
  return (
    repo
      .replace(/[\\/]+$/, "")
      .split(/[\\/]/)
      .at(-1) || repo
  );
}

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
    owner?: string;
    ownerOf?: (goal: DelegatedGoal) => string | undefined;
  } = {},
) {
  const filtered = entries.filter(
    (goal) =>
      (!options.owner || options.ownerOf?.(goal) === options.owner) &&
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
export function goalDescendants(
  subGoals: NonNullable<DelegatedGoal["subGoals"]> = [],
): NonNullable<DelegatedGoal["subGoals"]> {
  return subGoals.flatMap((goal) => [goal, ...goalDescendants(goal.subGoals)]);
}
export { layoutGoalGraph, goalGraphPath, graphNodeWidth } from "./goal-dependency-graph.ts";
