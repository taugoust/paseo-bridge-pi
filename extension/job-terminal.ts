import * as fs from "node:fs";
import * as path from "node:path";
import {
  presentationTerminalId,
  type TerminalPresentation,
} from "@taugoust/pi-terminal/presentation";

/** Finds the Paseo terminal tab of a background job, from the pane the job recorded at launch.
 * Returns undefined when the job has no pane, or its terminal server has since restarted. */
export function jobTerminalId(jobId: string, jobsDir: string): string | undefined {
  if (!/^job-[a-f0-9]{24}$/.test(jobId)) return undefined;
  try {
    const launch: TerminalPresentation | undefined = JSON.parse(
      fs.readFileSync(path.join(jobsDir, jobId, "launch.json"), "utf8"),
    ).presentation;
    return launch && presentationTerminalId(launch);
  } catch {
    return undefined;
  }
}
