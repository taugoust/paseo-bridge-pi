// A Pi /reload closes the bridge's endpoint servers and starts new ones. A
// request that finds the socket missing or refusing was never sent, so it is
// safe to try again for a short, bounded time instead of failing hard.

export const ENDPOINT_RETRY_WINDOW_MS = 1_000;
const RETRY_DELAY_MS = 50;

export function endpointRestarting(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  return code === "ENOENT" || code === "ECONNREFUSED";
}

export async function retryWhileEndpointRestarts<T>(
  attempt: () => Promise<T>,
  windowMs = ENDPOINT_RETRY_WINDOW_MS,
): Promise<T> {
  const deadline = Date.now() + windowMs;
  for (;;) {
    try {
      return await attempt();
    } catch (error) {
      if (!endpointRestarting(error) || Date.now() + RETRY_DELAY_MS > deadline) throw error;
      await new Promise((resolve) => setTimeout(resolve, RETRY_DELAY_MS));
    }
  }
}
