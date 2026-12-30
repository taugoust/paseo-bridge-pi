import * as fs from "node:fs";
import * as path from "node:path";
import {
  presentationTerminalId,
  type TerminalPresentation,
} from "@taugoust/pi-terminal/presentation";
import {
  findTopologyPane,
  topologyPaneId,
  type TopologySnapshot,
} from "@taugoust/pi-terminal/topology";
import { terminals } from "../plugin/server/terminal.js";

/** Finds the Paseo terminal tabs of background jobs for one listing, from the pane each job
 * recorded at launch. A Herdr viewer resolves to its current topology ID, as Paseo publishes it,
 * and each Herdr server is observed at most once. A tab is undefined when the job has no pane,
 * its viewer is closed, or its terminal server has since restarted. */
export function jobTerminals(jobsDir: string, herdr = terminals.herdr) {
  const snapshots = new Map<string, Promise<TopologySnapshot | undefined>>();
  return async (jobId: string): Promise<string | undefined> => {
    if (!/^job-[a-f0-9]{24}$/.test(jobId)) return undefined;
    let launch: TerminalPresentation | undefined;
    try {
      launch = JSON.parse(
        fs.readFileSync(path.join(jobsDir, jobId, "launch.json"), "utf8"),
      ).presentation;
    } catch {
      return undefined;
    }
    if (launch?.backend !== "hc" || !launch.herdr) return launch && presentationTerminalId(launch);
    const viewer = launch.herdr;
    if (!snapshots.has(viewer.socketPath))
      snapshots.set(
        viewer.socketPath,
        herdr.snapshot(viewer.socketPath).catch((error) => {
          if (herdr.isMissingServerError(error, viewer.socketPath)) return undefined;
          throw error;
        }),
      );
    const snapshot = await snapshots.get(viewer.socketPath)!;
    if (!snapshot) return undefined;
    const hosted = findTopologyPane(snapshot, launch);
    // Paseo publishes a viewer it cannot associate with hc as a native pane. The job's own
    // recorded viewer in the same server epoch is that pane.
    const pane =
      hosted?.hosted!.terminal.labels["pi.job"] === jobId
        ? hosted
        : snapshot.serverId === viewer.socketInode
          ? snapshot.panes.find((candidate) => candidate.id === viewer.paneId)
          : undefined;
    return pane && topologyPaneId(snapshot, pane);
  };
}
