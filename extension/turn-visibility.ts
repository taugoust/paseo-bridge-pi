type Event = Record<string, any>;

/** Report every run immediately, independently of whether its input is visible.
 * Pi can retry or continue after agent_end, so only agent_settled completes it.
 */
export class TurnVisibilityProjection {
  private active = false;
  private end: Event | undefined;

  project(event: Event): Event[] {
    if (!event || typeof event !== "object") return [];
    if (event.type === "agent_start") {
      const alreadyActive = this.active;
      this.active = true;
      this.end = undefined;
      return alreadyActive ? [] : [event];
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
        output.push(terminal);
      }
      this.active = false;
      this.end = undefined;
      return output;
    }
    return [event];
  }
}
