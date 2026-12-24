import { EventEmitter } from "node:events";
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readConfig, removeConfig } from "../../src/config.js";
import { run, setupCliTest, tempDir } from "../support/cli-harness.js";

const spawn = vi.hoisted(() => vi.fn());
const execute = vi.hoisted(() => vi.fn());
vi.mock("node:child_process", async () => {
  const { promisify } = await import("node:util");
  return { spawn, execFile: Object.assign(vi.fn(), { [promisify.custom]: execute }) };
});
setupCliTest();
const platformDescriptor = Object.getOwnPropertyDescriptor(process, "platform")!;
beforeEach(() => Object.defineProperty(process, "platform", { value: "darwin", configurable: true }));
afterEach(() => { vi.unstubAllEnvs(); Object.defineProperty(process, "platform", platformDescriptor); });

describe("agent setup app discovery", () => {
  it("launches the installed Mac app and pairs through its token file", async () => {
    execute.mockReset();
    execute.mockImplementation(async (command: string) => {
      if (command === "open") return { stdout: "", stderr: "" };
      if (command === "npx") return { stdout: JSON.stringify([{ name: "enso", status: "installed", path: "/skills/codex/enso" }]), stderr: "" };
      throw new Error("Manager is unavailable");
    });
    const tokenPath = join(tempDir, "app-token.json");
    writeFileSync(tokenPath, JSON.stringify({ token: "app-token", bridgeUrl: "http://127.0.0.1:17650" }));
    let unavailable = true;
    vi.mocked(fetch).mockImplementation(async () => {
      if (unavailable) { unavailable = false; throw new Error("Connection refused"); }
      return Response.json({ ok: true, data: { contractVersion: 3, tokenPath, agentAccess: "enabled", capabilities: ["mark.update"] } });
    });
    const result = await run(["setup", "--agent", "codex", "--installer", "npm"]);
    expect(result.code).toBe(0);
    expect(execute).toHaveBeenCalledWith("open", ["-a", "Enso"], { timeout: 10000 });
    expect(readConfig()?.token).toBe("app-token");
    expect(JSON.parse(result.stdout).data).toMatchObject({ pairing: "linked", ready: true });
  });

  it("returns an exact missing-app blocker when app launch fails", async () => {
    execute.mockReset();
    execute.mockRejectedValue(new Error("Application not found"));
    vi.mocked(fetch).mockRejectedValue(new Error("Connection refused"));
    const result = await run(["setup", "--agent", "codex"]);
    expect(result.code).toBe(1);
    expect(JSON.parse(result.stderr).error).toMatchObject({ code: "app_missing", details: { stage: "app", hint: "Install or launch Enso, then run enso setup" } });
    expect(execute).toHaveBeenCalledTimes(1);
  });

  it.each(["linux", "win32"])("pairs a fresh %s install after launching the desktop app", async platform => {
    removeConfig();
    Object.defineProperty(process, "platform", { value: platform, configurable: true });
    const executable = join(tempDir, "My Apps", platform === "linux" ? "Enso.AppImage" : "Enso.exe");
    vi.stubEnv("ENSO_APP_PATH", executable);
    let running = false;
    spawn.mockReset().mockImplementation(() => {
      const child = Object.assign(new EventEmitter(), { unref: vi.fn() });
      queueMicrotask(() => { running = true; child.emit("spawn"); });
      return child;
    });
    const tokenPath = join(tempDir, "bridge-token.json");
    writeFileSync(tokenPath, JSON.stringify({ token: "desktop-token" }));
    vi.mocked(fetch).mockImplementation(async (url, init) => {
      const { port, pathname } = new URL(String(url));
      if (!running || port !== "17651") throw new Error("Connection refused");
      if (pathname === "/v1/health") return Response.json({ ok: true, data: { contractVersion: 3, tokenPath } });
      expect(new Headers(init?.headers).get("authorization")).toBe("Bearer desktop-token");
      return Response.json({ ok: true, data: { appVersion: "1.9.0" } });
    });
    execute.mockReset().mockResolvedValue({ stdout: JSON.stringify([{ status: "installed" }]), stderr: "" });
    const result = await run(["setup", "--agent", "codex", "--installer", "npm"]);
    expect(result.code, result.stderr).toBe(0);
    expect(spawn).toHaveBeenCalledWith(executable, [], { detached: true, stdio: "ignore" });
    expect(readConfig()?.bridgeUrl).toBe("http://127.0.0.1:17651");
    if (platform === "win32") {
      const bin = join(dirname(process.execPath), "node_modules", "npm", "bin");
      expect(execute.mock.calls[0][0]).toBe(process.execPath);
      expect(execute.mock.calls[0][1][0]).toBe(join(bin, "npx-cli.js"));
      expect(execute.mock.calls[1][1]).toEqual([join(bin, "npm-cli.js"), "root", "--global"]);
    } else {
      expect(execute.mock.calls[0][0]).toBe("npx");
    }
  });

  it.each(["linux", "win32"])("explains how to start Enso on %s", async platform => {
    Object.defineProperty(process, "platform", { value: platform, configurable: true });
    vi.stubEnv("LOCALAPPDATA", tempDir);
    vi.stubEnv("ENSO_APP_PATH", undefined);
    execute.mockReset();
    vi.mocked(fetch).mockRejectedValue(new Error("Connection refused"));
    const result = await run(["setup", "--agent", "codex"]);
    expect(result.code).toBe(1);
    expect(JSON.parse(result.stderr).error).toMatchObject({
      code: "app_launch_required", details: { stage: "app", hint: expect.stringContaining("ENSO_APP_PATH") }
    });
    expect(execute).not.toHaveBeenCalled();
  });
});
