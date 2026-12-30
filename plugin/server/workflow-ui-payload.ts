import { delegatedGoalEntrySchema } from "../shared/workflows";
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
  let skipped = 0;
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
    const catalog = snapshot.delegatedGoals as Record<string, unknown>;
    if (Array.isArray(catalog.entries))
      snapshot.delegatedGoals = {
        ...catalog,
        entries: catalog.entries.flatMap((entry) => {
          if (!entry || typeof entry !== "object" || Array.isArray(entry)) return [entry];
          // Older producers included this runtime-only proof. It grants no UI authority.
          const { stopProof: _proof, ...view } = entry;
          // One malformed saved Goal must not hide the others. Say how many were skipped.
          if (delegatedGoalEntrySchema.safeParse(view).success) return [view];
          skipped++;
          return [];
        }),
      };
  }
  if (skipped && !snapshot.notice)
    snapshot.notice = `${skipped} saved Goal${skipped === 1 ? "" : "s"} could not be shown.`;
  return snapshot;
}
