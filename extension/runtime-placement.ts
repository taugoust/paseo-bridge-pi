import * as fs from "node:fs";
import { HerdrPlacement } from "@taugoust/pi-terminal/herdr";
import {
  herdrProjectId,
  herdrWorkspaceId,
  type TerminalPresentation,
} from "@taugoust/pi-terminal/presentation";
import { resolveTmuxIdentity } from "../shim/runtime-registry.js";

export type RuntimePlacement = Awaited<ReturnType<typeof resolveTmuxIdentity>> & {
  backend?: "hc";
  presentation?: Extract<TerminalPresentation, { backend: "hc" }>;
  projectId?: string;
  workspaceId?: string;
};

/** Host identity is not future-job routing. A worker manifest wins over inherited env. */
export async function resolveRuntimePlacement(
  env = process.env,
  previous?: RuntimePlacement,
): Promise<RuntimePlacement> {
  let worker;
  if (env.PI_TUI_WORKER_MANIFEST) {
    const manifest = JSON.parse(fs.readFileSync(env.PI_TUI_WORKER_MANIFEST, "utf8"));
    if (manifest.runtimeId !== env.PI_HARNESS_RUNTIME_ID)
      throw new Error("Worker presentation does not match this runtime");
    worker = manifest.placement;
    if (!worker) throw new Error("Worker presentation is not committed yet");
    if (worker.backend !== "hc") return resolveTmuxIdentity(env);
  }
  if (!worker && !(env.HC_TERMINAL_SOCKET && env.HC_TERMINAL_ID)) return resolveTmuxIdentity(env);
  const socketPath = fs.realpathSync(worker?.socketPath ?? env.HC_TERMINAL_SOCKET!);
  const address = worker?.paneId ?? env.HC_TERMINAL_ID!;
  if (typeof address !== "string" || !address) throw new Error("Missing hc host address");
  const saved = worker?.herdr;
  let herdr =
    previous?.presentation?.socketPath === socketPath && previous.presentation.address === address
      ? previous.presentation.herdr
      : undefined;
  if (
    !herdr &&
    saved &&
    /^\d+$/.test(saved.socketInode ?? "") &&
    [saved.socketPath, saved.workspaceId, saved.paneId, worker.windowId].every(
      (value) => typeof value === "string" && value,
    )
  ) {
    herdr = {
      backend: "herdr",
      socketPath: saved.socketPath,
      socketInode: saved.socketInode,
      workspaceId: saved.workspaceId,
      tabId: worker.windowId,
      paneId: saved.paneId,
    };
  }
  const viewerSocket = saved?.socketPath ?? env.HERDR_SOCKET_PATH;
  const viewerPane = saved?.paneId ?? env.HERDR_PANE_ID;
  if (viewerSocket && viewerPane) {
    try {
      const canonical = fs.realpathSync(viewerSocket);
      const socketInode = fs.statSync(canonical, { bigint: true }).ino.toString();
      const current = await new HerdrPlacement("hc").locatePane(canonical, viewerPane);
      herdr = { ...current, socketInode };
    } catch {
      // A closed viewer is not worker death. Keep the last committed group.
    }
  }
  const presentation: Extract<TerminalPresentation, { backend: "hc" }> = {
    backend: "hc",
    socketPath,
    address,
    ...(herdr ? { herdr } : {}),
  };
  return {
    backend: "hc",
    presentation,
    ...(herdr ? { projectId: herdrProjectId(herdr), workspaceId: herdrWorkspaceId(herdr) } : {}),
  };
}
