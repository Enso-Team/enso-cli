import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { configDir } from "../src/config.js";
import { runPackageManager } from "../src/package-manager.js";

afterEach(() => vi.unstubAllEnvs());

it.each(["npm", "npx"])("runs the installed %s without a shell", async command => {
  const { stdout } = await runPackageManager(command, ["--version"], { timeout: 10000 });
  expect(stdout.trim()).toMatch(/^\d+\.\d+\.\d+/);
}, 15000);

it("keeps pairing state in the desktop user's configuration directory", () => {
  vi.stubEnv("ENSO_CLI_CONFIG_DIR", undefined);
  const base = join(process.cwd(), "User Files");
  vi.stubEnv("LOCALAPPDATA", base);
  vi.stubEnv("XDG_CONFIG_HOME", base);
  if (process.platform === "win32") expect(configDir()).toBe(join(base, "Enso CLI"));
  if (process.platform === "linux") expect(configDir()).toBe(join(base, "enso-cli"));
  vi.stubEnv("ENSO_CLI_CONFIG_DIR", base);
  expect(configDir()).toBe(base);
});
