function matchingEntries(branch, predicate) {
  return branch.filter((entry) => entry?.type === "message" && predicate(entry));
}

export function resolveForkEntryId(branch, reference) {
  if (!Array.isArray(branch) || branch.length === 0) return null;
  if (reference === undefined || reference === null) return branch.at(-1)?.id ?? null;
  if (typeof reference !== "object" || Array.isArray(reference)) return null;

  const messageId = typeof reference.messageId === "string" ? reference.messageId : null;
  if (messageId) {
    const matches = matchingEntries(branch, (entry) => {
      if (entry.message?.role === "user") return entry.id === messageId;
      return entry.message?.role === "assistant" && entry.message.responseId === messageId;
    });
    if (matches.length > 1) return null;
    if (matches.length === 1) return matches[0].id;
  }

  const callId = typeof reference.callId === "string" ? reference.callId : null;
  if (!callId) return null;
  const results = matchingEntries(
    branch,
    (entry) => entry.message?.role === "toolResult" && entry.message.toolCallId === callId,
  );
  if (results.length) return results.at(-1).id;

  const calls = matchingEntries(
    branch,
    (entry) =>
      entry.message?.role === "assistant" &&
      Array.isArray(entry.message.content) &&
      entry.message.content.some((block) => block?.type === "toolCall" && block.id === callId),
  );
  return calls.at(-1)?.id ?? null;
}
