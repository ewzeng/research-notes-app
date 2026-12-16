import { spawn } from "node:child_process";
import type { BuildManager } from "./buildManager.js";
import type { WorkspaceStore } from "./workspace.js";

export interface PdfPosition { page: number; x: number; y: number }
export interface SourcePosition { file: string; line: number; column: number }

export async function sourceToPdf(store: WorkspaceStore, builds: BuildManager, noteId: string, source: SourcePosition): Promise<PdfPosition> {
  store.findNote(noteId);
  const pdf = builds.previewPath(noteId, "main.pdf");
  const output = await runSynctex(["view", "-i", `${source.line}:${source.column}:${source.file}`, "-o", pdf]);
  return {
    page: numberField(output, "Page"),
    x: numberField(output, "x"),
    y: numberField(output, "y")
  };
}

export async function pdfToSource(store: WorkspaceStore, builds: BuildManager, noteId: string, position: PdfPosition): Promise<SourcePosition> {
  store.findNote(noteId);
  const pdf = builds.previewPath(noteId, "main.pdf");
  const output = await runSynctex(["edit", "-o", `${position.page}:${position.x}:${position.y}:${pdf}`]);
  return {
    file: stringField(output, "Input"),
    line: numberField(output, "Line"),
    column: numberField(output, "Column")
  };
}

function runSynctex(args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn("synctex", args, { stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    child.stdout.on("data", (chunk) => output += String(chunk));
    child.stderr.on("data", (chunk) => output += String(chunk));
    child.on("error", reject);
    child.on("close", (code) => code === 0 ? resolve(output) : reject(new Error(`SyncTeX failed:\n${output}`)));
  });
}

function stringField(output: string, key: string): string {
  const match = new RegExp(`^${key}:(.*)$`, "m").exec(output);
  if (!match) throw new Error(`SyncTeX did not return ${key}.`);
  return match[1]!.trim();
}

function numberField(output: string, key: string): number {
  const value = Number(stringField(output, key));
  if (!Number.isFinite(value)) throw new Error(`Invalid SyncTeX ${key}.`);
  return value;
}
