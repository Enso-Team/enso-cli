import { chmodSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import { z } from "zod/v3";

export const defaultBridgeUrl = process.env.ENSO_BRIDGE_URL ?? "http://127.0.0.1:17650";

const configSchema = z.object({
  bridgeUrl: z.string().url(),
  token: z.string().min(1),
  linkedAt: z.string().optional()
});

export type EnsoConfig = z.infer<typeof configSchema>;

export function configDir(): string {
  if (process.env.ENSO_CLI_CONFIG_DIR) return process.env.ENSO_CLI_CONFIG_DIR;
  if (process.platform === "win32") {
    const local = process.env.LOCALAPPDATA;
    return join(local && isAbsolute(local) ? local : join(homedir(), "AppData", "Local"), "Enso CLI");
  }
  if (process.platform === "linux") {
    const config = process.env.XDG_CONFIG_HOME;
    return join(config && isAbsolute(config) ? config : join(homedir(), ".config"), "enso-cli");
  }
  return join(homedir(), "Library", "Application Support", "Enso CLI");
}

export function configPath(): string {
  return join(configDir(), "config.json");
}

export function readConfig(): EnsoConfig | null {
  try {
    return configSchema.parse(JSON.parse(readFileSync(configPath(), "utf8")));
  } catch {
    return null;
  }
}

export function writeConfig(config: EnsoConfig): void {
  const directory = dirname(configPath());
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  chmodSync(directory, 0o700);
  const temporaryPath = `${configPath()}.${process.pid}.tmp`;
  writeFileSync(temporaryPath, `${JSON.stringify(config, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
  chmodSync(temporaryPath, 0o600);
  renameSync(temporaryPath, configPath());
  chmodSync(configPath(), 0o600);
}

export function removeConfig(): void {
  rmSync(configPath(), { force: true });
}
