type Event = Record<string, any>;

function hasVisibleFinalText(message: any): boolean {
  return (
    message?.role === "assistant" &&
    ["stop", "length"].includes(message.stopReason) &&
    Array.isArray(message.content) &&
    message.content.some(
      (part: any) => part?.type === "text" && typeof part.text === "string" && part.text.trim(),
    )
  );
}

function failed(message: any): boolean {
  return message?.role === "assistant" && ["error", "aborted"].includes(message.stopReason);
}

/** Report every run immediately, independently of whether its input is visible.
 * Pi can retry or continue after agent_end, so only agent_settled completes it.
 */
export class TurnVisibilityProjection {
  private active = false;
  private origin: "unknown" | "user" | "internal" = "unknown";
  private visibleFinal = false;
  private end: Event | undefined;

  project(event: Event): Event[] {
    if (!event || typeof event !== "object") return [];
    if (event.type === "agent_start") {
      const alreadyActive = this.active;
      if (!alreadyActive) {
        this.origin = "unknown";
        this.visibleFinal = false;
      }
      this.active = true;
      this.end = undefined;
      return alreadyActive ? [] : [event];
    }
    if (this.active && (event.type === "message_start" || event.type === "message_end")) {
      const message = event.message;
      if (message?.role === "user") {
        this.origin = "user";
      } else if (this.origin === "unknown") {
        if (message?.role === "custom" && message.display === false) {
          this.origin = "internal";
        } else if (message?.role === "assistant") {
          // Continuations without an input event remain ordinary visible runs.
          this.origin = "user";
        }
      }
      if (event.type === "message_end" && hasVisibleFinalText(message)) {
        this.visibleFinal = true;
      }
    }
    if (event.type === "agent_end") {
      this.end = event;
      return []; // Pi may still retry or continue; wait for agent_settled.
    }
    if (event.type === "agent_settled") {
      const output: Event[] = [];
      if (this.end) {
        // Paseo accepts this legacy boundary for both client-originated and
        // autonomous turns. Sending both boundary types would double-complete.
        const { willRetry: _willRetry, ...terminal } = this.end;
        const lastAssistant = Array.isArray(terminal.messages)
          ? [...terminal.messages].reverse().find((message) => message?.role === "assistant")
          : undefined;
        const silent =
          this.origin === "internal" &&
          !this.visibleFinal &&
          !hasVisibleFinalText(lastAssistant) &&
          !failed(lastAssistant);
        output.push(silent ? { ...terminal, silent: true } : terminal);
      }
      this.active = false;
      this.origin = "unknown";
      this.visibleFinal = false;
      this.end = undefined;
      return output;
    }
    return [event];
  }
}
