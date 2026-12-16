import { createHash, randomUUID } from "node:crypto";
import { mkdir, open, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";

export class HttpError extends Error {
  constructor(public readonly status: number, message: string) {
    super(message);
  }
}

export async function exists(file: string): Promise<boolean> {
  try {
    await stat(file);
    return true;
  } catch {
    return false;
  }
}

export async function revisionOf(file: string): Promise<string> {
  const info = await stat(file);
  return `${info.mtimeMs}:${info.size}`;
}

export async function atomicWrite(file: string, data: string, expectedRevision?: string): Promise<string> {
  if (expectedRevision !== undefined) {
    const actual = await revisionOf(file).catch(() => "missing");
    if (actual !== expectedRevision) {
      throw new HttpError(409, `The file changed on disk (expected ${expectedRevision}, found ${actual}).`);
    }
  }
  await mkdir(path.dirname(file), { recursive: true });
  const temp = path.join(path.dirname(file), `.${path.basename(file)}.${randomUUID()}.tmp`);
  const handle = await open(temp, "wx", 0o600);
  try {
    await handle.writeFile(data, "utf8");
    await handle.sync();
  } finally {
    await handle.close();
  }
  await rename(temp, file);
  return revisionOf(file);
}

export function slugify(input: string): string {
  const value = input.normalize("NFKD").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  return value || "untitled";
}

export function uniqueId(prefix: "w" | "p" | "n" | "issue" | "arg"): string {
  return `${prefix}-${randomUUID()}`;
}

export async function sha256Files(files: string[]): Promise<string> {
  const hash = createHash("sha256");
  for (const file of [...files].sort()) {
    hash.update(file);
    try {
      hash.update(await readFile(file));
    } catch {
      hash.update("<missing>");
    }
  }
  return hash.digest("hex");
}

export async function replaceDirectory(staging: string, current: string, previous: string): Promise<void> {
  await rm(previous, { recursive: true, force: true });
  if (await exists(current)) await rename(current, previous);
  await rename(staging, current);
}

export function ensureInside(root: string, candidate: string): string {
  const resolvedRoot = path.resolve(root);
  const resolved = path.resolve(candidate);
  if (resolved !== resolvedRoot && !resolved.startsWith(`${resolvedRoot}${path.sep}`)) {
    throw new HttpError(400, "Path is outside the configured workspace.");
  }
  return resolved;
}

export async function copyFileExclusive(source: string, target: string): Promise<void> {
  const data = await readFile(source);
  const handle = await open(target, "wx");
  try {
    await handle.writeFile(data);
  } finally {
    await handle.close();
  }
}
