// A reload hands the bridge to a newly loaded module. Endpoint servers created by
// the old module keep running its connection callbacks, so the new module closes
// them and starts its own.

/** Open requests on a retired endpoint get this long to finish. */
export const ENDPOINT_DRAIN_MS = 5_000;

/** Stop accepting at once, let open requests finish for drainMs, then destroy
 * them. Resolves once the server has closed, so its close and unlink cannot race
 * a new listener on the same path. Connections the caller does not track cannot
 * be destroyed, so the wait is bounded either way. */
export function retireServer(server, sockets, drainMs = ENDPOINT_DRAIN_MS) {
  if (!server) return Promise.resolve();
  return new Promise((resolve) => {
    let done = false;
    const destroy = () => {
      for (const socket of sockets?.() ?? []) socket.destroy();
    };
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(drain);
      clearTimeout(limit);
      resolve();
    };
    const drain = setTimeout(destroy, drainMs);
    const limit = setTimeout(finish, drainMs + 1_000);
    drain.unref?.();
    limit.unref?.();
    try {
      server.close(() => finish());
    } catch {
      finish();
    }
  });
}

/** Retire an endpoint object. One made by an older module may only offer close(). */
export function retireEndpoint(endpoint, drainMs = ENDPOINT_DRAIN_MS) {
  if (!endpoint) return Promise.resolve();
  if (typeof endpoint.retire === "function") return endpoint.retire(drainMs);
  endpoint.close();
  return Promise.resolve();
}
