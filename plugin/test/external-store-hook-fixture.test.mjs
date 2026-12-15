import assert from "node:assert/strict";
import test from "node:test";
import { createExternalStoreHook } from "./external-store-hook-fixture.mjs";

function fixture() {
  const slots = [],
    cleanups = [];
  let index = 0,
    updates = 0;
  const hook = createExternalStoreHook(
    (initial) => {
      const slot = index++;
      if (!(slot in slots)) slots[slot] = initial();
      return [
        slots[slot],
        (value) => {
          slots[slot] = typeof value === "function" ? value(slots[slot]) : value;
          updates++;
        },
      ];
    },
    (cleanup) => cleanups.push(cleanup),
  );
  return {
    render(subscribe, snapshot) {
      index = 0;
      return hook(subscribe, snapshot);
    },
    updates: () => updates,
    unmount() {
      for (const cleanup of cleanups) cleanup();
    },
  };
}
function store(value) {
  const listeners = new Set();
  let subscriptions = 0,
    removals = 0;
  return {
    snapshot: () => value,
    subscribe(listener) {
      subscriptions++;
      listeners.add(listener);
      return () => {
        removals++;
        listeners.delete(listener);
      };
    },
    set(next) {
      value = next;
      for (const listener of listeners) listener();
    },
    subscriptions: () => subscriptions,
    removals: () => removals,
    listeners,
  };
}

test("external-store fixture subscribes, schedules changed snapshots, rebinds and cleans up", () => {
  const f = fixture(),
    a = store("first"),
    b = store("second");
  assert.equal(f.render(a.subscribe, a.snapshot), "first");
  assert.equal(a.subscriptions(), 1);
  const late = [...a.listeners][0];
  a.set("first");
  assert.equal(f.updates(), 0);
  a.set("updated");
  assert.equal(f.updates(), 1);
  assert.equal(f.render(a.subscribe, a.snapshot), "updated");
  assert.equal(a.subscriptions(), 1);
  assert.equal(f.render(b.subscribe, b.snapshot), "second");
  assert.equal(a.removals(), 1);
  assert.equal(b.subscriptions(), 1);
  b.set("latest");
  assert.equal(f.render(b.subscribe, b.snapshot), "latest");
  f.unmount();
  assert.equal(b.removals(), 1);
  assert.equal(b.listeners.size, 0);
  const before = f.updates();
  late();
  b.set("after unmount");
  assert.equal(f.updates(), before);
});

test("external-store fixture observes subscription races and changed snapshot getters", () => {
  const f = fixture();
  let value = 1,
    disposed = false;
  const subscribe = (notify) => {
    value = 2;
    notify();
    return () => {
      disposed = true;
    };
  };
  assert.equal(
    f.render(subscribe, () => value),
    2,
  );
  assert.equal(
    f.render(subscribe, () => value * 10),
    20,
  );
  f.unmount();
  assert.equal(disposed, true);
});
