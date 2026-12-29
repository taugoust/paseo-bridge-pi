import * as fs from "node:fs";
import {
  herdrProjectId,
  herdrWorkspaceId,
  type TerminalPresentation,
} from "@taugoust/pi-terminal/presentation";
import {
  environmentPaneRef,
  terminalTopologyId,
  type TerminalPaneRef,
} from "@taugoust/pi-terminal/topology";
import { terminals } from "../plugin/server/terminal.js";

export type RuntimePlacement = {
  presentation?: TerminalPresentation;
  /** Paseo projects this terminal, so imports name its workspace. */
  projected?: boolean;
  projectId?: string;
  workspaceId?: string;
  infrastructure?: true;
};

/** Host identity is not future-job routing. A worker manifest wins over inherited env. */
export async function resolveRuntimePlacement(
  env = process.env,
  previous?: RuntimePlacement,
): Promise<RuntimePlacement> {
  let ref: TerminalPaneRef | undefined;
  let saved;
  if (env.PI_TUI_WORKER_MANIFEST) {
    const manifest = JSON.parse(fs.readFileSync(env.PI_TUI_WORKER_MANIFEST, "utf8"));
    if (manifest.runtimeId !== env.PI_HARNESS_RUNTIME_ID)
      throw new Error("Worker presentation does not match this runtime");
    const worker = manifest.placement;
    if (!worker) throw new Error("Worker presentation is not committed yet");
    if (worker.backend === "hc") {
      ref = { backend: "hc", socketPath: worker.socketPath, address: worker.paneId };
      saved = worker.herdr && { ...worker.herdr, tabId: worker.windowId };
    } else {
      // Harness worker manifests name only hc placements; others run in tmux.
      const backend = worker.backend ?? "tmux";
      const host = terminals[backend as keyof typeof terminals].hostPane(env);
      ref = host && { backend, socketPath: host.server, paneId: host.pane };
    }
  } else ref = environmentPaneRef(env);
  if (!ref) return {};
  if (ref.backend !== "hc") {
    let pane;
    try {
      pane = await terminals[ref.backend].locatePane(ref.socketPath, ref.paneId, {
        tags: ["@pi_infrastructure"],
      });
    } catch {
      return {};
    }
    if (!pane) return {};
    const projected = ref.backend !== "tmux" || env.PASEO_TMUX_TOPOLOGY === "1";
    const id = (kind: string, part: string) =>
      terminalTopologyId(kind, ref.backend, pane.presentation.socketPath, pane.serverId, part);
    return {
      presentation: pane.presentation,
      projected,
      ...(projected
        ? { projectId: id("prj", pane.sessionId), workspaceId: id("wks", pane.containerId) }
        : {}),
      ...(pane.tags["@pi_infrastructure"] === "1" ? { infrastructure: true } : {}),
    };
  }
  const socketPath = fs.realpathSync(ref.socketPath);
  const address = ref.address;
  let herdr =
    previous?.presentation?.backend === "hc" &&
    previous.presentation.socketPath === socketPath &&
    previous.presentation.address === address
      ? previous.presentation.herdr
      : undefined;
  herdr ??= saved && { backend: "herdr", ...saved };
  const viewerSocket = saved?.socketPath ?? env.HERDR_SOCKET_PATH;
  const viewerPane = saved?.paneId ?? env.HERDR_PANE_ID;
  if (viewerSocket && viewerPane) {
    try {
      const viewer = await terminals.herdr.locatePane(viewerSocket, viewerPane);
      if (viewer) {
        const { terminalId, ...current } = viewer.presentation as Extract<
          TerminalPresentation,
          { backend: "herdr" }
        >;
        herdr = current;
      }
    } catch {
      // A closed viewer is not worker death. Keep the last committed group.
    }
  }
  return {
    presentation: { backend: "hc", socketPath, address, ...(herdr ? { herdr } : {}) },
    projected: true,
    ...(herdr ? { projectId: herdrProjectId(herdr), workspaceId: herdrWorkspaceId(herdr) } : {}),
  };
}
