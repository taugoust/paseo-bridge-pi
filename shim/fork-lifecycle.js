import { findForkRuntimeRecord, killForkPaneForAgent } from "./tmux-fork.js";

export function reconcileForkArchive(agentId, options = {}) {
  const record = (options.findRuntimeRecord ?? findForkRuntimeRecord)(agentId);
  if (!record) return "not-fork";
  return (options.killForkPane ?? killForkPaneForAgent)(agentId, {
    ...options,
    runtimeRecord: record,
  })
    ? "killed"
    : "stale";
}
