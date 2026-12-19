const MAX_GOAL_TITLE_LENGTH = 80;

/** A compact title derived from the first sentence of a goal objective. */
export function goalShortTitle(objective: string): string {
  const firstLine = objective.split("\n", 1)[0].trim();
  const sentenceEnd = firstLine.search(/[.!?:] /);
  // A cut sentence keeps its question or exclamation mark but not a closing period or colon.
  const sentence =
    sentenceEnd < 0 ? firstLine : firstLine.slice(0, sentenceEnd + 1).replace(/[.:]$/, "");

  if (sentence.length <= MAX_GOAL_TITLE_LENGTH) return sentence;

  const titlePrefix = sentence.slice(0, MAX_GOAL_TITLE_LENGTH - 1);
  const lastSpace = titlePrefix.lastIndexOf(" ");
  const shortened = lastSpace > 0 ? titlePrefix.slice(0, lastSpace) : titlePrefix;
  return `${shortened.trimEnd()}…`;
}
