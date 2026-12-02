/**
 * Paseo only needs to know a turn ended. Pi's turn_end event also carries the
 * whole model context and branch entries, which can be many megabytes.
 */
export function turnEndFrame(_event: unknown): { type: "turn_end" } {
  return { type: "turn_end" };
}
