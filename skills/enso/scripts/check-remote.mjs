import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const prefix = "skills/enso/";

function localFiles(directory = root, path = "") {
  const files = new Map();
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const name = path + entry.name;
    const file = join(directory, entry.name);
    if (entry.isDirectory()) {
      for (const [child, id] of localFiles(file, name + "/")) files.set(child, id);
    } else if (entry.isFile()) {
      const bytes = readFileSync(file);
      files.set(name, createHash("sha1").update(`blob ${bytes.length}\0`).update(bytes).digest("hex"));
    }
  }
  return files;
}

async function check() {
  if (process.env.ENSO_CLI_NO_UPDATE_CHECK === "1") return { status: "disabled" };
  const response = await fetch("https://api.github.com/repos/Enso-Team/enso-cli/git/trees/main?recursive=1", {
    signal: AbortSignal.timeout(4000),
    headers: { "User-Agent": "enso-skill-check" }
  });
  if (!response.ok) return { status: "unavailable", httpStatus: response.status };
  const { tree, truncated, sha } = await response.json();
  if (truncated !== false || !sha || !Array.isArray(tree)) return { status: "unavailable" };
  const remote = new Map();
  for (const entry of tree) {
    if (entry.type === "blob" && entry.path.startsWith(prefix)) remote.set(entry.path.slice(prefix.length), entry.sha);
  }
  if (!remote.get("SKILL.md")) return { status: "unavailable" };
  const local = localFiles();
  const paths = new Set([...local.keys(), ...remote.keys()]);
  const differences = [...paths].filter(path => local.get(path) !== remote.get(path)).sort();
  return { status: differences.length ? "different" : "current", commit: sha, differences };
}

console.log(JSON.stringify(await check().catch(() => ({ status: "unavailable" }))));
