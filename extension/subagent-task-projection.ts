type RecordValue = Record<string, any>;

function isRecord(value: unknown): value is RecordValue {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function text(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function withoutWorkAgentMarker(value: unknown): unknown {
  if (!isRecord(value) || !("_paseoWorkAgent" in value)) return value;
  const { _paseoWorkAgent: _, ...args } = value;
  return args;
}

export class SubagentTaskProjection {
  project(event: unknown): RecordValue[] {
    if (!isRecord(event) || !text(event.type)) return [event as RecordValue];
    if (
      (event.type === "message_start" || event.type === "message_end") &&
      event.message?.role === "custom" &&
      event.message.display === false
    )
      return [];
    if (event.type === "tool_execution_start" && event.toolName === "subagent") {
      const args = withoutWorkAgentMarker(event.args);
      if (args !== event.args) return [{ ...event, args }];
    }
    return [event];
  }
}

export function projectSubagentMessages(messages: unknown[]): unknown[] {
  const output: unknown[] = [];
  for (const message of messages) {
    if (isRecord(message) && message.role === "custom" && message.display === false) continue;
    if (!isRecord(message)) {
      output.push(message);
      continue;
    }
    if (message.role === "assistant" && Array.isArray(message.content)) {
      const content = message.content.map((part: unknown) =>
        isRecord(part) && part.type === "toolCall" && part.name === "subagent"
          ? { ...part, arguments: withoutWorkAgentMarker(part.arguments) }
          : part,
      );
      output.push({ ...message, content });
      continue;
    }
    output.push(message);
  }
  return output;
}
