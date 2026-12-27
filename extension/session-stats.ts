import type { ExtensionContext } from "@earendil-works/pi-coding-agent";

const emptyTotals = () => ({
  userMessages: 0,
  assistantMessages: 0,
  toolCalls: 0,
  toolResults: 0,
  totalMessages: 0,
  tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  cost: 0,
});

/**
 * Match Pi's AgentSession.getSessionStats() using the public extension API, counting only
 * entries appended since the previous call. Raw history is authoritative for billing,
 * including abandoned branches and compacted/context-edited messages.
 */
export function createSessionStats() {
  let totals = emptyTotals();
  let sessionId: string | undefined;
  let count = 0;
  let lastId: string | undefined;
  return (ctx: Pick<ExtensionContext, "sessionManager" | "getContextUsage"> | null) => {
    const entries = ctx?.sessionManager.getEntries() ?? [];
    const nextSessionId = ctx?.sessionManager.getSessionId();
    // A session switch or a history that no longer extends the counted prefix is recounted.
    if (sessionId !== nextSessionId || entries[count - 1]?.id !== lastId) {
      totals = emptyTotals();
      count = 0;
    }
    sessionId = nextSessionId;
    for (const entry of entries.slice(count)) {
      let usage;
      if (
        entry.type === "usage" ||
        entry.type === "compaction" ||
        entry.type === "branch_summary"
      ) {
        usage = entry.usage;
      } else if (entry.type === "message") {
        totals.totalMessages++;
        const message = entry.message;
        if (message.role === "user") totals.userMessages++;
        else if (message.role === "assistant") {
          totals.assistantMessages++;
          totals.toolCalls += Array.isArray(message.content)
            ? message.content.filter((block) => block.type === "toolCall").length
            : 0;
          usage = message.usage;
        } else if (message.role === "toolResult") {
          totals.toolResults++;
          usage = message.usage;
        }
      }
      // Nested tool details are already part of tool usage and are never counted again.
      if (usage) {
        totals.tokens.input += usage.input;
        totals.tokens.output += usage.output;
        totals.tokens.cacheRead += usage.cacheRead;
        totals.tokens.cacheWrite += usage.cacheWrite;
        totals.cost += usage.cost.total;
      }
    }
    count = entries.length;
    lastId = entries.at(-1)?.id;
    const { tokens } = totals;
    // reasoning and cacheWrite1h are subsets, not additional token buckets.
    tokens.total = tokens.input + tokens.output + tokens.cacheRead + tokens.cacheWrite;
    return {
      sessionFile: ctx?.sessionManager.getSessionFile(),
      sessionId,
      ...totals,
      tokens: { ...tokens },
      contextUsage: ctx?.getContextUsage(),
    };
  };
}
