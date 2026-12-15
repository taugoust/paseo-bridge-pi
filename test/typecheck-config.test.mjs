import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const packageJson = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));

test("root typecheck accepts a local TypeScript import with an explicit extension", () => {
  const [compiler, ...configuredArgs] = packageJson.scripts.typecheck.trim().split(/\s+/);
  const compilerArgs = configuredArgs.filter(
    (argument) => !argument.endsWith(".ts") || argument.startsWith("--"),
  );
  const directory = mkdtempSync(join(tmpdir(), "bridge-ts-import-check-"));
  const dependency = join(directory, "dependency.ts");
  const entry = join(directory, "entry.ts");
  try {
    writeFileSync(dependency, "export const value = 1;\n");
    writeFileSync(entry, 'import { value } from "./dependency.ts";\nvoid value;\n');
    const result = spawnSync(compiler, [...compilerArgs, entry], {
      encoding: "utf8",
    });
    assert.equal(result.status, 0, `${result.stdout}${result.stderr}`);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
