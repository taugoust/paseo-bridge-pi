/** Current producers may include explicit completion/cleanup metadata and a poll
 * revision. This UI does not use them. Discard only those known additive fields;
 * all remaining data still goes through the existing strict workflow schema.
 * In particular, completion is never treated as merge evidence/removal consent.
 */
export function workflowUiPayload(value: unknown): unknown {
  if (!value || typeof value !== "object" || Array.isArray(value)) return value;
  const {
    worktreeCompletions: _completions,
    worktreeCompletionError: _error,
    revision: _revision,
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
    const catalog = snapshot.delegatedGoals as Record<string, unknown>;
    if (Array.isArray(catalog.entries))
      snapshot.delegatedGoals = {
        ...catalog,
        entries: catalog.entries.map((entry) => {
          if (!entry || typeof entry !== "object" || Array.isArray(entry)) return entry;
          // Older producers included this runtime-only proof. It grants no UI authority.
          const { stopProof: _proof, ...view } = entry;
          return view;
        }),
      };
  }
  return snapshot;
}
