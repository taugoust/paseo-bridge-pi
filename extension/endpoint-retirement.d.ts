import type * as net from "node:net";

export const ENDPOINT_DRAIN_MS: number;
export function retireServer(
  server: net.Server | null | undefined,
  sockets?: () => Iterable<net.Socket> | undefined,
  drainMs?: number,
): Promise<void>;
export function retireEndpoint(
  endpoint: { close(): void; retire?(drainMs?: number): Promise<void> } | null | undefined,
  drainMs?: number,
): Promise<void>;
