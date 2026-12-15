import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const packageJson = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));

test("root typecheck accepts explicit TypeScript import extensions", () => {
  assert.match(packageJson.scripts.typecheck, /--allowImportingTsExtensions(?:\s|$)/);
  assert.match(packageJson.scripts.typecheck, /--noEmit(?:\s|$)/);
});
