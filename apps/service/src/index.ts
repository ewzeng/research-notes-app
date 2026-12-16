import { randomBytes } from "node:crypto";
import os from "node:os";
import path from "node:path";
import { BuildManager } from "./buildManager.js";
import { EditorBridge } from "./editor.js";
import { ServiceServer } from "./server.js";
import { SessionStore } from "./session.js";
import { WorkspaceStore } from "./workspace.js";

void main().catch((error) => {
  process.stderr.write(`${error instanceof Error ? error.stack ?? error.message : String(error)}\n`);
  process.exit(1);
});

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  if (!args.workspace) throw new Error("--workspace is required");
  const token = args.token ?? randomBytes(24).toString("base64url");
  const workspaceRoot = path.resolve(args.workspace);
  const cacheRoot = path.resolve(args.cache ?? path.join(os.homedir(), ".cache", "research-notes", "builds"));
  const stateRoot = path.resolve(args.state ?? path.join(os.homedir(), ".local", "state", "research-notes"));
  const socket = args.socket ?? path.join(os.tmpdir(), `research-notes-${process.getuid?.() ?? "user"}.sock`);

  const store = new WorkspaceStore(workspaceRoot);
  const snapshot = await store.initialize();
  const editor = new EditorBridge(socket);
  let server: ServiceServer;
  const builds = new BuildManager(store, cacheRoot, (status) => server?.emit({ type: "build", status }));
  await builds.initialize();
  const session = new SessionStore(stateRoot, snapshot.workspace.value.id);
  await session.load();
  server = new ServiceServer({ token, store, builds, editor, session });
  const port = await server.listen(Number(args.port ?? 0));

  process.stdout.write(`READY ${JSON.stringify({ port, token, socket, workspace: workspaceRoot })}\n`);
  const shutdown = async () => {
    await session.flush().catch(() => undefined);
    editor.disconnect();
    await server.close().catch(() => undefined);
    process.exit(0);
  };
  process.on("SIGTERM", () => void shutdown());
  process.on("SIGINT", () => void shutdown());
}

function parseArgs(values: string[]): Record<string, string> {
  const result: Record<string, string> = {};
  for (let i = 0; i < values.length; i += 1) {
    const current = values[i]!;
    if (!current.startsWith("--")) continue;
    const key = current.slice(2);
    const value = values[i + 1];
    if (value && !value.startsWith("--")) { result[key] = value; i += 1; }
    else result[key] = "true";
  }
  return result;
}
