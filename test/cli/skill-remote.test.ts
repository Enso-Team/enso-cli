import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { setupCliTest, tempDir } from "../support/cli-harness.js";

setupCliTest();

function check(source: string, disabled = false) {
  const script = join(tempDir, "enso", "scripts/check-remote.mjs");
  mkdirSync(join(tempDir, "enso", "scripts"), { recursive: true });
  copyFileSync("skills/enso/scripts/check-remote.mjs", script);
  const mock = "globalThis.fetch = async () => {" + source + "}";
  const result = execFileSync(process.execPath, ["--import", "data:text/javascript," + encodeURIComponent(mock), script], {
    env: { ...process.env, ENSO_CLI_NO_UPDATE_CHECK: disabled ? "1" : "0" },
    encoding: "utf8"
  });
  return JSON.parse(result);
}

it("compares the complete skill against one remote revision and preserves edits", () => {
  const files = ["SKILL.md", "references/map.md", "scripts/check-remote.mjs"];
  mkdirSync(join(tempDir, "enso", "references"), { recursive: true });
  writeFileSync(join(tempDir, "enso", "SKILL.md"), "Enso");
  writeFileSync(join(tempDir, "enso", files[1]), "A → B");
  const tree = files.map(path => {
    const data = readFileSync(path.startsWith("scripts/") ? join("skills/enso", path) : join(tempDir, "enso", path));
    return { path: "skills/enso/" + path, type: "blob", sha: createHash("sha1").update(Buffer.concat([Buffer.from("blob " + data.length + "\0"), data])).digest("hex") };
  });
  const remote = "return Response.json(" + JSON.stringify({ tree, truncated: false, sha: "base" }) + ")";
  expect(check(remote)).toEqual({ status: "current", commit: "base", differences: [] });
  writeFileSync(join(tempDir, "enso", files[1]), "My edit");
  expect(check(remote)).toEqual({ status: "different", commit: "base", differences: [files[1]] });
  expect(readFileSync(join(tempDir, "enso", files[1]), "utf8")).toBe("My edit");
});

it("keeps connectivity failures and incomplete listings distinct from differences", () => {
  expect(check('throw Error("offline")')).toEqual({ status: "unavailable" });
  expect(check("return new Response(null, { status: 403 })")).toEqual({ status: "unavailable", httpStatus: 403 });
  expect(check("return Response.json({ truncated: true, tree: [], sha: 'partial' })")).toEqual({ status: "unavailable" });
  expect(check('throw Error("unexpected fetch")', true)).toEqual({ status: "disabled" });
});
