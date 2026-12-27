type RecordValue = Record<string, any>;

function isRecord(value: unknown): value is RecordValue {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function text(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

// A tool named `subagent` alone is not ownership proof.
function isHarnessControl(args: unknown): boolean {
  if (!isRecord(args)) return false;
  if (args.operation === "resume") return /^subagent-task-[0-9a-f]{24}$/.test(args.task_id ?? "");
  if (args.action !== undefined || args.operation !== undefined) return false;
  if (text(args.task)) return true;
  const source = Array.isArray(args.tasks)
    ? args.tasks
    : Array.isArray(args.chain)
      ? args.chain
      : [];
  return source.some((item) => isRecord(item) && text(item.task));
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
    if (
      event.type === "tool_execution_start" &&
      event.toolName === "subagent" &&
      typeof event.toolCallId === "string" &&
      isHarnessControl(event.args)
    )
      return [{ ...event, args: { ...event.args, _paseoWorkAgent: true } }];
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
        isRecord(part) &&
        part.type === "toolCall" &&
        part.name === "subagent" &&
        typeof part.id === "string" &&
        isHarnessControl(part.arguments)
          ? { ...part, arguments: { ...part.arguments, _paseoWorkAgent: true } }
          : part,
      );
      output.push({ ...message, content });
      continue;
    }
    output.push(message);
  }
  return output;
}
