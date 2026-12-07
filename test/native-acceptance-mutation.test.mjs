import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import test from "node:test";

test("native acceptance mutation replaces the stock runtime rejection", () => {
  const check = readFileSync(new URL("../nix/native-rpc-check.nix", import.meta.url), "utf8");
  const script = check.match(
    /node --input-type=module <<'JS'\n([^]*?acceptance-mutant-package[^]*?)\n    JS/,
  );
  assert.ok(script, "acceptance mutation script exists");
  // Select only the final heredoc, not earlier mutation scripts.
  const mutation = script[1]
    .slice(script[1].lastIndexOf("    import { readFileSync"))
    .replace(/^ {4}/gm, "");
  const directory = mkdtempSync(join(tmpdir(), "bridge-acceptance-mutation-"));
  try {
    const extension = join(directory, "acceptance-mutant-package/extension");
    mkdirSync(extension, { recursive: true });
    const file = join(extension, "prompt-dispatch.ts");
    writeFileSync(file, readFileSync(new URL("../extension/prompt-dispatch.ts", import.meta.url)));
    const result = spawnSync(process.execPath, ["--input-type=module"], {
      cwd: directory,
      input: mutation,
      encoding: "utf8",
    });
    assert.equal(result.status, 0, result.stderr);
    const mutant = readFileSync(file, "utf8");
    assert.ok(mutant.includes("pi.sendUserMessage(content); return { agentInvoked: false };"));
    assert.ok(!mutant.includes("This Pi runtime cannot report extension command outcomes."));
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
