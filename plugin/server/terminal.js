import { HerdrTopologyBackend, TmuxTopologyBackend } from "@taugoust/pi-terminal/topology";

// Keep the bridge's inherited environment, five-second deadline and Node output limit.
export const terminals = {
  tmux: new TmuxTopologyBackend("tmux", { maxBuffer: null, timeoutMs: 5000 }),
  herdr: new HerdrTopologyBackend(),
};
