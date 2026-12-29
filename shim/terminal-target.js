import { terminals } from "../plugin/server/terminal.js";

/** Paseo's projected launch target. The live server observation below is the authority. */
export function parseTerminalTarget(value = process.env.PI_PASEO_TMUX_TARGET) {
  if (value === undefined) return null;
  const target = JSON.parse(value);
  if (target?.version !== 1 || !terminals[target.backend])
    throw new Error("Invalid PI_PASEO_TMUX_TARGET v1 placement");
  return target;
}

export async function validateTerminalTarget(target) {
  const snapshot = await terminals[target.backend].snapshot(target.tmuxSocket);
  if (snapshot.serverId !== target.tmuxServerId)
    throw new Error("Terminal target server incarnation changed");
  if (
    !snapshot.panes.some(
      (pane) => pane.sessionId === target.tmuxSessionId && pane.containerId === target.tmuxWindowId,
    )
  )
    throw new Error("Terminal target window does not belong to the target session");
  return target;
}
