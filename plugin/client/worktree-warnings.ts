// Short summaries for the Worktrees tab's warnings. Pi sends one or more
// warning lines; each kind gets its own plain summary instead of one generic text.
const summaries: [RegExp, string][] = [
  [
    /^Some Goal worktree ancestry is unavailable/,
    "Some worktrees couldn't be matched to their goal.",
  ],
  [/^Cannot list worktrees for /, "Some repositories' worktrees couldn't be read."],
  [/^Repository discovery is limited/, "Only nearby repositories are shown."],
  [/^Showing the first 100 worktrees/, "Showing the first 100 worktrees."],
];

const loadingWarning = /^(Still loading some worktrees|Worktree (discovery|inventory) timed out)/;

export function worktreeWarningSummary(error: string): string | null {
  const found: string[] = [];
  for (const line of error
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)) {
    if (loadingWarning.test(line)) {
      continue;
    }
    const summary =
      summaries.find(([pattern]) => pattern.test(line))?.[1] ??
      "Some worktrees couldn't be listed.";
    if (!found.includes(summary)) found.push(summary);
  }
  return found.join(" ") || null;
}

// Only lines the summary doesn't already say (paths, unknown warnings) are
// worth a "Show" toggle. Empty means the summary is the whole story.
const covered = summaries
  .map(([pattern]) => pattern)
  .filter((pattern) => !pattern.test("Cannot list worktrees for "));
export function worktreeWarningDetail(error: string): string {
  return error
    .split("\n")
    .map((line) => line.trim())
    .filter(
      (line) =>
        line && !loadingWarning.test(line) && !covered.some((pattern) => pattern.test(line)),
    )
    .join("\n");
}
