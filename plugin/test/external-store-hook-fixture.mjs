// Controlled React boundary for the compiled-client fixture, not product React.
// Subscribe for real, retain hook-local state, refresh on notifications and render,
// rebind changed subscriptions, and release the active subscription on unmount.
export function createExternalStoreHook(useState, registerCleanup) {
  return function useSyncExternalStore(subscribe, getSnapshot) {
    const [slot, update] = useState(() => ({
      record: {
        snapshot: getSnapshot(),
        getSnapshot,
        subscribe: null,
        unsubscribe: null,
        registered: false,
        disposed: false,
      },
    }));
    const record = slot.record;
    record.getSnapshot = getSnapshot;
    const changed = () => {
      if (record.disposed) return;
      const next = record.getSnapshot();
      if (!Object.is(record.snapshot, next)) {
        record.snapshot = next;
        update((previous) => ({ ...previous }));
      }
    };
    if (record.subscribe !== subscribe) {
      record.unsubscribe?.();
      record.subscribe = subscribe;
      record.unsubscribe = subscribe(changed);
      if (typeof record.unsubscribe !== "function")
        throw Error("External store must supply subscription cleanup");
    }
    if (!record.registered) {
      record.registered = true;
      registerCleanup(() => {
        record.disposed = true;
        record.unsubscribe?.();
        record.unsubscribe = null;
      });
    }
    // Catch updates between the render read and subscription, and new getters.
    changed();
    return record.snapshot;
  };
}
