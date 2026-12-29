import { TmuxTerminal } from "@taugoust/pi-terminal/tmux";

// Keep the bridge's inherited environment, five-second deadline and Node output limit.
export const terminal = new TmuxTerminal("tmux", { maxBuffer: null, timeoutMs: 5000 });
