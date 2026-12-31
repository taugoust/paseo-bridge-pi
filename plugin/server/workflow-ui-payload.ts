import { delegatedGoalEntrySchema, maxDelegatedGoalEntries } from "../shared/workflows";
/** Current producers may include explicit completion/cleanup metadata. This UI
 * does not implement that lifecycle. Discard only those known additive fields;
 * all remaining data still goes through the existing strict workflow schema.
 * In particular, completion is never treated as merge evidence/removal consent.
 */
export function workflowUiPayload(value: unknown): unknown {
  if (!value || typeof value !== "object" || Array.isArray(value)) return value;
  const {
    worktreeCompletions: _completions,
    worktreeCompletionError: _error,
    ...snapshot
  } = value as Record<string, unknown>;
  if (
    snapshot.capabilities &&
    typeof snapshot.capabilities === "object" &&
    !Array.isArray(snapshot.capabilities)
  ) {
    const { ownedWorktreeCompletion: _completion, ...capabilities } =
      snapshot.capabilities as Record<string, unknown>;
    snapshot.capabilities = capabilities;
  }
  if (
    snapshot.delegatedGoals &&
    typeof snapshot.delegatedGoals === "object" &&
    !Array.isArray(snapshot.delegatedGoals)
  ) {
    const { skipped: _skipped, ...catalog } = snapshot.delegatedGoals as Record<string, unknown>;
    if (Array.isArray(catalog.entries)) {
      // One malformed saved Goal must not hide the others. Count what is skipped.
      let skipped = 0;
      const entries = catalog.entries.flatMap((entry) => {
        if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
          skipped++;
          return [];
        }
        // Older producers included this runtime-only proof. It grants no UI authority.
        const { stopProof: _proof, ...view } = entry;
        if (delegatedGoalEntrySchema.safeParse(view).success) return [view];
        skipped++;
        return [];
      });
      skipped += Math.max(0, entries.length - maxDelegatedGoalEntries);
      snapshot.delegatedGoals = {
        ...catalog,
        entries: entries.slice(0, maxDelegatedGoalEntries),
        ...(skipped ? { skipped } : {}),
      };
    }
  }
  return snapshot;
}
