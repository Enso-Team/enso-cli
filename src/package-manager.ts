import { execFile, type ExecFileOptions } from "node:child_process";
import { dirname, join } from "node:path";
import { promisify } from "node:util";

const execute = promisify(execFile);

export function runPackageManager(command: string, args: string[], options: ExecFileOptions & { encoding?: "utf8" }) {
  if (process.platform === "win32" && (command === "npm" || command === "npx")) {
    const script = join(dirname(process.execPath), "node_modules", "npm", "bin", command + "-cli.js");
    return execute(process.execPath, [script, ...args], options);
  }
  return execute(command, args, options);
}
