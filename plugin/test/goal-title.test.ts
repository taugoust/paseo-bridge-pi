import test from "node:test";
import assert from "node:assert/strict";
import { goalShortTitle } from "../client/goal-title.ts";

test("goal short title uses the first sentence or first line", () => {
  assert.equal(goalShortTitle("A clear outcome. More details here"), "A clear outcome.");
  assert.equal(goalShortTitle("A clear outcome: more details here"), "A clear outcome:");
  assert.equal(goalShortTitle("Ready? More details"), "Ready?");
  assert.equal(goalShortTitle("Done! More details"), "Done!");
  assert.equal(goalShortTitle("First line\nSecond line. More"), "First line");
});

test("goal short title cuts long first sentences at a word boundary", () => {
  const title = goalShortTitle(`${"word ".repeat(20)}finish. Extra details`);
  assert.ok(title.length <= 80);
  assert.equal(title, `${"word ".repeat(15).trimEnd()}…`);
});
