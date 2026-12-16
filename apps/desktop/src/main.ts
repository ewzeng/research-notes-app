import { app, BrowserWindow, dialog, ipcMain } from "electron";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import * as pty from "node-pty";

interface Settings { distribution: string; workspaceRoot: string; terminalBackground: string }
interface Connection { baseUrl: string; token: string; socket: string; pluginRoot: string; workspace: string }

let window: BrowserWindow | undefined;
let service: ChildProcess | undefined;
let terminal: pty.IPty | undefined;
let connection: Connection | undefined;
let settings: Settings;
let quitting = false;
let quitPromptActive = false;
const runtimeDir = __dirname;

if (!app.requestSingleInstanceLock()) app.quit();
app.on("second-instance", () => { window?.restore(); window?.focus(); });
app.on("window-all-closed", () => { if (process.platform !== "darwin") app.quit(); });
app.on("before-quit", (event) => {
  if (quitting) return;
  event.preventDefault();
  void confirmQuit();
});

void bootstrap();

async function bootstrap(): Promise<void> {
  try {
    await app.whenReady();
    settings = await loadSettings();
    connection = await startService(settings);
    createWindow();
    registerIpc();
  } catch (error) {
    dialog.showErrorBox("Math Research Notes could not start", error instanceof Error ? error.message : String(error));
    quitting = true;
    app.quit();
  }
}

function createWindow(): void {
  window = new BrowserWindow({
    width: 1600,
    height: 1000,
    minWidth: 980,
    minHeight: 640,
    backgroundColor: "#f3f0e8",
    webPreferences: {
      preload: path.join(runtimeDir, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  });
  window.webContents.on("before-input-event", (event, input) => {
    if (input.type === "keyDown" && input.alt && input.key === "F4") {
      event.preventDefault();
      void confirmQuit();
    }
  });
  const devUrl = process.env.VITE_DEV_SERVER_URL;
  if (devUrl) void window.loadURL(devUrl);
  else void window.loadFile(path.join(runtimeDir, "index.html"));
  window.on("close", (event) => {
    if (quitting) return;
    event.preventDefault();
    void confirmQuit();
  });
}

function registerIpc(): void {
  ipcMain.handle("connection", () => ({ baseUrl: connection!.baseUrl, token: connection!.token }));
  ipcMain.handle("terminal:start", () => startTerminal());
  ipcMain.on("terminal:write", (_event, data: string) => terminal?.write(data));
  ipcMain.on("terminal:resize", (_event, size: { cols: number; rows: number }) => terminal?.resize(Math.max(20, size.cols), Math.max(5, size.rows)));
  ipcMain.handle("settings:get", () => settings);
  ipcMain.handle("settings:set", async (_event, value: Settings) => {
    settings = { distribution: value.distribution.trim(), workspaceRoot: value.workspaceRoot.trim(), terminalBackground: normalizeHexColor(value.terminalBackground) };
    await saveSettings(settings);
  });
  ipcMain.handle("save-pdf", async (_event, input: { noteId: string; title: string }) => {
    const result = await dialog.showSaveDialog(window!, { defaultPath: `${safeFilename(input.title)}.pdf`, filters: [{ name: "PDF", extensions: ["pdf"] }] });
    if (result.canceled || !result.filePath) return { canceled: true };
    const response = await fetch(`${connection!.baseUrl}/api/preview?noteId=${encodeURIComponent(input.noteId)}`, { headers: { authorization: `Bearer ${connection!.token}` } });
    if (!response.ok) throw new Error(`Cannot save preview: ${await response.text()}`);
    await writeFile(result.filePath, Buffer.from(await response.arrayBuffer()), { flag: "w" });
    return { canceled: false, path: result.filePath };
  });
}

async function startService(config: Settings): Promise<Connection> {
  const distributionArgs = config.distribution ? ["-d", config.distribution] : [];
  const serviceWindows = app.isPackaged ? path.join(process.resourcesPath, "service", "index.cjs") : path.resolve(runtimeDir, "../../service/dist/index.cjs");
  const pluginWindows = app.isPackaged ? path.join(process.resourcesPath, "service", "nvim-plugin") : path.resolve(runtimeDir, "../../service/nvim-plugin");
  const serviceLinux = toWslPath(distributionArgs, serviceWindows);
  const pluginRoot = toWslPath(distributionArgs, pluginWindows);
  const home = wslOutput(distributionArgs, ["sh", "-lc", "printf %s \"$HOME\""]);
  const workspaceRoot = config.workspaceRoot || `${home}/research`;
  const token = crypto.randomUUID().replaceAll("-", "");
  const socket = `/tmp/research-notes-${token.slice(0, 12)}.sock`;
  const child = spawn("wsl.exe", [...distributionArgs, "--", "node", serviceLinux, "--workspace", workspaceRoot, "--token", token, "--socket", socket], { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
  service = child;
  return new Promise((resolve, reject) => {
    let output = "";
    const timer = setTimeout(() => reject(new Error(`WSL service did not start.\n${output}`)), 20_000);
  child.stdout!.on("data", (chunk) => {
      output += String(chunk);
      const match = /^READY (\{.*\})$/m.exec(output);
      if (match) {
        clearTimeout(timer);
        const ready = JSON.parse(match[1]!) as { port: number; token: string; socket: string; workspace: string };
        resolve({ baseUrl: `http://127.0.0.1:${ready.port}`, token: ready.token, socket: ready.socket, pluginRoot, workspace: ready.workspace });
      }
    });
    child.stderr!.on("data", (chunk) => output += String(chunk));
    child.on("error", (error) => { clearTimeout(timer); reject(error); });
    child.on("exit", (code) => { if (!connection) { clearTimeout(timer); reject(new Error(`WSL service exited with ${code}.\n${output}`)); } });
  });
}

function startTerminal(): void {
  if (terminal) return;
  const distributionArgs = settings.distribution ? ["-d", settings.distribution] : [];
  const args = [
    ...distributionArgs,
    "--cd", connection!.workspace,
    "--", "env",
    `RESEARCH_NOTES_SERVICE_URL=${connection!.baseUrl}`,
    `RESEARCH_NOTES_TOKEN=${connection!.token}`,
    "nvim", "--listen", connection!.socket,
    "--cmd", `set runtimepath+=${connection!.pluginRoot}`,
    "--cmd", "lua require('researchnotes').setup()"
  ];
  terminal = pty.spawn("wsl.exe", args, { name: "xterm-256color", cols: 100, rows: 30, cwd: process.env.USERPROFILE ?? process.cwd(), env: process.env as Record<string, string> });
  terminal.onData((data) => { if (!quitting && window && !window.isDestroyed()) window.webContents.send("terminal:data", data); });
  terminal.onExit(({ exitCode }) => {
    terminal = undefined;
    if (!quitting && window && !window.isDestroyed()) window.webContents.send("terminal:exit", exitCode);
  });
}

async function confirmQuit(): Promise<void> {
  if (quitting || quitPromptActive) return;
  quitPromptActive = true;
  try {
    try {
      // Once the terminal exits, Neovim is gone and there are no live buffers
      // left to inspect. Avoid waiting on its stale RPC socket during app exit.
      if (terminal && connection) {
        const response = await fetch(`${connection.baseUrl}/api/editor/dirty`, { headers: { authorization: `Bearer ${connection.token}` } });
        if (!response.ok) throw new Error("Unable to check Neovim buffers.");
        const dirty = (await response.json() as { files: string[] }).files;
        if (dirty.length) {
          const choice = await dialog.showMessageBox(window!, {
            type: "warning",
            message: `${dirty.length} Neovim buffer${dirty.length === 1 ? " has" : "s have"} unsaved changes.`,
            detail: dirty.join("\n"),
            buttons: ["Save all and quit", "Discard and quit", "Cancel"],
            defaultId: 0,
            cancelId: 2
          });
          if (choice.response === 2) return;
          if (choice.response === 0) await api("POST", "/api/editor/save-all", {});
        }
      } else if (terminal && !connection) {
        const choice = await dialog.showMessageBox(window!, { type: "warning", message: "The WSL service is disconnected.", detail: "Quit without checking Neovim buffers?", buttons: ["Quit", "Cancel"], cancelId: 1 });
        if (choice.response === 1) return;
      }
    } catch {
      // Neovim may have exited while the dirty-buffer check was in flight.
      if (terminal) {
        const choice = await dialog.showMessageBox(window!, { type: "warning", message: "The WSL service is disconnected.", detail: "Quit without checking Neovim buffers?", buttons: ["Quit", "Cancel"], cancelId: 1 });
        if (choice.response === 1) return;
      }
    }
    quitting = true;
    terminal?.kill();
    service?.kill("SIGTERM");
    app.quit();
  } finally {
    quitPromptActive = false;
  }
}

async function api(method: string, route: string, body?: unknown): Promise<void> {
  const response = await fetch(`${connection!.baseUrl}${route}`, { method, headers: { authorization: `Bearer ${connection!.token}`, "content-type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) });
  if (!response.ok) throw new Error(await response.text());
}

function toWslPath(distributionArgs: string[], windowsPath: string): string {
  const normalizedPath = windowsPath.replaceAll("\\", "/");
  return wslOutput(distributionArgs, ["wslpath", "-a", "-u", normalizedPath]);
}
function wslOutput(distributionArgs: string[], args: string[]): string {
  const result = spawnSync("wsl.exe", [...distributionArgs, "--", ...args], { encoding: "utf8", windowsHide: true });
  if (result.status !== 0) throw new Error(result.stderr || "Unable to call WSL.");
  return result.stdout.trim();
}
async function loadSettings(): Promise<Settings> {
  const file = settingsFile();
  const defaults: Settings = { distribution: process.env.RESEARCH_NOTES_WSL_DISTRO ?? "", workspaceRoot: process.env.RESEARCH_NOTES_WORKSPACE ?? "", terminalBackground: "#222436" };
  if (!existsSync(file)) return defaults;
  const saved = JSON.parse(await readFile(file, "utf8")) as Partial<Settings>;
  return { distribution: saved.distribution ?? defaults.distribution, workspaceRoot: saved.workspaceRoot ?? defaults.workspaceRoot, terminalBackground: normalizeHexColor(saved.terminalBackground) };
}
async function saveSettings(value: Settings): Promise<void> { await mkdir(path.dirname(settingsFile()), { recursive: true }); await writeFile(settingsFile(), `${JSON.stringify(value, null, 2)}\n`); }
function settingsFile(): string { return path.join(app.getPath("userData"), "config.json"); }
function normalizeHexColor(value: unknown): string { return typeof value === "string" && /^#[0-9a-fA-F]{6}$/.test(value) ? value : "#222436"; }
function safeFilename(value: string): string { return value.replace(/[<>:"/\\|?*]/g, "-").trim() || "note"; }
