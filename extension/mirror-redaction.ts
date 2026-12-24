import { redactCommandLine, redactStrings } from "./redact-command.ts";

/** Mask secrets in a tool argument or result value, leaving image data untouched. */
function redactToolValue(value: unknown): unknown {
  if (typeof value === "string") return redactCommandLine(value);
  if (Array.isArray(value))
    return value.every((item) => typeof item === "string")
      ? redactStrings(value)
      : value.map(redactToolValue);
  if (value && typeof value === "object") {
    if ((value as { type?: unknown }).type === "image") return value;
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, redactToolValue(item)]),
    );
  }
  return value;
}

/** Mask tool calls in assistant messages and the content of tool results. User text is kept. */
export function redactMessageForMirror<T>(message: T): T {
  const m = message as any;
  if (!m || typeof m !== "object") return message;
  if (m.role === "toolResult")
    return { ...m, content: redactToolValue(m.content), details: redactToolValue(m.details) };
  if (m.role === "assistant" && Array.isArray(m.content))
    return {
      ...m,
      content: m.content.map((part: any) =>
        part?.type === "toolCall" ? { ...part, arguments: redactToolValue(part.arguments) } : part,
      ),
    };
  return message;
}

/** Mask tool call arguments and tool results in a Pi event before it reaches the Paseo mirror. */
export function redactPiEventForMirror<T>(event: T): T {
  const e = event as any;
  if (!e || typeof e !== "object") return event;
  const out = { ...e };
  if ("args" in out) out.args = redactToolValue(out.args);
  if ("partialResult" in out) out.partialResult = redactToolValue(out.partialResult);
  if (e.type === "tool_execution_end" && "result" in out) out.result = redactToolValue(out.result);
  if ("message" in out) out.message = redactMessageForMirror(out.message);
  if (Array.isArray(out.messages)) out.messages = out.messages.map(redactMessageForMirror);
  const update = out.assistantMessageEvent;
  if (update && typeof update === "object") {
    const next = { ...update };
    if ("partial" in next) next.partial = redactMessageForMirror(next.partial);
    if ("message" in next) next.message = redactMessageForMirror(next.message);
    if ("toolCall" in next && next.toolCall?.type === "toolCall")
      next.toolCall = { ...next.toolCall, arguments: redactToolValue(next.toolCall.arguments) };
    if (next.type === "toolcall_delta" && typeof next.delta === "string")
      next.delta = redactCommandLine(next.delta);
    out.assistantMessageEvent = next;
  }
  return out;
}
