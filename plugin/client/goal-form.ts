import type { GoalManagement } from "../shared/goal-management";

/** UI-only draft state. Never starts a goal or infers permission to run a child. */
export type GoalFormSnapshot = {
  objective: string;
  brief: string;
  management: GoalManagement;
  managementError: string | null;
  budget: string;
  automaticTurns: string;
  noProgressTurns: string;
  limitsError: string | null;
  continuationLimits: { automaticTurns: number | null; noProgressTurns: number | null };
  objectiveError: string | null;
  budgetError: string | null;
  canSubmit: boolean;
  tokenBudget: number | undefined;
};

export function openGoalForm(
  seed: {
    objective?: string;
    brief?: string;
    management?: GoalManagement;
    tokenBudget?: number | null;
    continuationLimits?: { automaticTurns?: number | null; noProgressTurns?: number | null };
  } = {},
) {
  let objective = seed.objective ?? "";
  let brief = seed.brief ?? "";
  let management: GoalManagement = structuredClone(seed.management ?? {});
  let budget = seed.tokenBudget == null ? "" : String(seed.tokenBudget);
  let automaticTurns =
    seed.continuationLimits?.automaticTurns == null
      ? ""
      : String(seed.continuationLimits.automaticTurns);
  let noProgressTurns =
    seed.continuationLimits?.noProgressTurns == null
      ? ""
      : String(seed.continuationLimits.noProgressTurns);
  let closed = false;
  const listeners = new Set<() => void>();
  function derive(): GoalFormSnapshot {
    const trimmed = objective.trim();
    const amount = budget.trim() ? Number(budget.trim()) : undefined;
    const objectiveError = !trimmed
      ? null
      : trimmed.length > 4000
        ? "Use at most 4,000 characters"
        : null;
    const budgetError =
      amount !== undefined &&
      (!/^\d+$/.test(budget.trim()) ||
        !Number.isSafeInteger(amount) ||
        amount < 1 ||
        amount > 1_000_000)
        ? "Use a whole number from 1 to 1,000,000, or leave empty for unlimited"
        : null;
    const parseLimit = (text: string) => (text.trim() ? Number(text.trim()) : null);
    const limitsError = [automaticTurns, noProgressTurns].some(
      (text) =>
        text.trim() &&
        (!/^\d+$/.test(text.trim()) || !Number.isSafeInteger(Number(text)) || Number(text) < 1),
    )
      ? "Use a positive whole number, or leave empty for the default"
      : null;
    const managementError = [management.wait, management.scheduled].some(
      (date) =>
        date &&
        (!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(date) ||
          !Number.isFinite(Date.parse(date))),
    )
      ? "Use an ISO 8601 date and time with a timezone"
      : brief.length > 4000
        ? "Use at most 4,000 characters for the brief"
        : null;
    return {
      objective,
      brief,
      management,
      managementError,
      budget,
      automaticTurns,
      noProgressTurns,
      limitsError,
      continuationLimits: {
        automaticTurns: parseLimit(automaticTurns),
        noProgressTurns: parseLimit(noProgressTurns),
      },
      objectiveError,
      budgetError,
      tokenBudget: budgetError ? undefined : amount,
      canSubmit: !!trimmed && !objectiveError && !budgetError && !limitsError && !managementError,
    };
  }
  let state = derive();
  function publish() {
    if (closed) return;
    state = derive();
    for (const listener of listeners) listener();
  }
  return {
    getState: () => state,
    subscribe(listener: () => void) {
      if (!closed) listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    setObjective(value: string) {
      if (!closed) {
        objective = value;
        publish();
      }
    },
    setBrief(value: string) {
      if (!closed) {
        brief = value;
        publish();
      }
    },
    setManagement(value: GoalManagement) {
      if (!closed) {
        management = { ...management, ...structuredClone(value) };
        publish();
      }
    },
    setBudget(value: string) {
      if (!closed) {
        budget = value;
        publish();
      }
    },
    setAutomaticTurns(value: string) {
      if (!closed) {
        automaticTurns = value;
        publish();
      }
    },
    setNoProgressTurns(value: string) {
      if (!closed) {
        noProgressTurns = value;
        publish();
      }
    },
    close() {
      closed = true;
      listeners.clear();
    },
  };
}
