import type { BuildStatus, NoteSummary, ProjectSummary } from "@research-notes/shared";
import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { cp, mkdir, readFile, readdir, rm } from "node:fs/promises";
import path from "node:path";
import { exists, replaceDirectory, sha256Files } from "./util.js";
import { HttpError } from "./util.js";
import type { WorkspaceStore } from "./workspace.js";

export interface CompileResult { code: number; output: string }
export type CompileRunner = (request: { note: NoteSummary; project: ProjectSummary; workDir: string }) => Promise<CompileResult>;

export class BuildManager {
  private readonly statuses = new Map<string, BuildStatus>();
  private running = false;
  private pendingNoteId: string | undefined;
  private selectedNoteId: string | undefined;

  constructor(
    private readonly store: WorkspaceStore,
    private readonly cacheRoot: string,
    private readonly emit: (status: BuildStatus) => void,
    private readonly compile: CompileRunner = runLatexmk
  ) {}

  select(noteId: string): void {
    this.selectedNoteId = noteId;
  }

  status(noteId: string): BuildStatus {
    return this.statuses.get(noteId) ?? {
      noteId,
      phase: "idle",
      message: "Not built yet",
      hasPreview: false,
      previewVersion: 0
    };
  }

  allStatuses(): BuildStatus[] {
    return [...this.statuses.values()];
  }

  async initialize(): Promise<void> {
    for (const note of this.store.snapshot.projects.flatMap((project) => project.notes)) {
      if (await exists(this.previewPath(note.id, "main.pdf")) && await exists(this.previewPath(note.id, "main.synctex.gz"))) {
        this.statuses.set(note.id, { noteId: note.id, phase: "stale", message: "Showing the last successful preview; build to verify saved source", hasPreview: true, previewVersion: 1 });
      }
    }
  }

  request(noteId: string, automatic = false): void {
    this.store.findNote(noteId);
    if (automatic && this.selectedNoteId !== noteId) {
      this.update(noteId, { phase: "stale", message: "Saved source changed; build when opened" });
      return;
    }
    this.pendingNoteId = noteId;
    this.update(noteId, { phase: "queued", message: "Build queued" });
    void this.drain();
  }

  previewPath(noteId: string, filename: "main.pdf" | "main.synctex.gz"): string {
    return path.join(this.cacheRoot, noteId, "published", "current", filename);
  }

  async clear(noteId?: string): Promise<void> {
    if (this.running) throw new HttpError(409, "Wait for the active build before clearing generated files.");
    if (noteId) {
      await rm(path.join(this.cacheRoot, noteId), { recursive: true, force: true });
      this.statuses.delete(noteId);
    } else {
      await rm(this.cacheRoot, { recursive: true, force: true });
      this.statuses.clear();
    }
  }

  private async drain(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      while (this.pendingNoteId) {
        const noteId = this.pendingNoteId;
        this.pendingNoteId = undefined;
        await this.build(noteId);
      }
    } finally {
      this.running = false;
    }
  }

  private async build(noteId: string): Promise<void> {
    const note = this.store.findNote(noteId);
    const project = this.store.projectForNote(noteId);
    const buildId = randomUUID();
    const noteCache = path.join(this.cacheRoot, noteId);
    const workDir = path.join(noteCache, "work");
    await mkdir(workDir, { recursive: true });
    const inputsBefore = await buildInputs(note, project);
    const hashBefore = await sha256Files(inputsBefore);
    this.update(noteId, {
      buildId,
      phase: "building",
      message: this.status(noteId).hasPreview ? "Building; showing previous preview" : "Building",
      startedAt: new Date().toISOString(),
      sourceHash: hashBefore
    });

    let result: CompileResult;
    try {
      result = await this.compile({ note, project, workDir });
    } catch (error) {
      result = { code: 1, output: error instanceof Error ? error.stack ?? error.message : String(error) };
    }

    const inputsAfter = await buildInputs(note, project);
    const hashAfter = await sha256Files(inputsAfter);
    if (hashAfter !== hashBefore) {
      this.pendingNoteId = noteId;
      this.update(noteId, { phase: "queued", message: "Source changed during build; rebuilding newest saved revision", logTail: tail(result.output) });
      return;
    }

    const pdf = path.join(workDir, "main.pdf");
    const synctex = path.join(workDir, "main.synctex.gz");
    if (result.code !== 0 || !(await exists(pdf)) || !(await exists(synctex))) {
      const hasPreview = await exists(this.previewPath(noteId, "main.pdf"));
      this.update(noteId, {
        phase: "failed",
        message: hasPreview ? "Build failed; preview is older than saved source" : "Build failed; no preview available",
        finishedAt: new Date().toISOString(),
        logTail: tail(result.output),
        hasPreview
      });
      return;
    }

    const staging = path.join(noteCache, "published", `.staging-${buildId}`);
    const current = path.join(noteCache, "published", "current");
    const previous = path.join(noteCache, "published", "previous");
    await rm(staging, { recursive: true, force: true });
    await mkdir(staging, { recursive: true });
    await cp(pdf, path.join(staging, "main.pdf"));
    await cp(synctex, path.join(staging, "main.synctex.gz"));
    await replaceDirectory(staging, current, previous);
    this.update(noteId, {
      buildId,
      phase: "success",
      message: "Preview matches saved source",
      finishedAt: new Date().toISOString(),
      sourceHash: hashAfter,
      logTail: tail(result.output),
      hasPreview: true,
      previewVersion: this.status(noteId).previewVersion + 1
    });
  }

  private update(noteId: string, patch: Partial<BuildStatus>): void {
    const current = this.status(noteId);
    const next = { ...current, ...patch, noteId };
    this.statuses.set(noteId, next);
    this.emit(next);
  }
}

export async function runLatexmk({ note, project, workDir }: { note: NoteSummary; project: ProjectSummary; workDir: string }): Promise<CompileResult> {
  const engine = project.compiler?.engine ?? "pdflatex";
  const engineFlag = engine === "pdflatex" ? "-pdf" : engine === "xelatex" ? "-xelatex" : "-lualatex";
  const args = ["-g", engineFlag, "-synctex=1", "-interaction=nonstopmode", "-file-line-error", "-halt-on-error", `-outdir=${workDir}`, "main.tex"];
  return new Promise((resolve, reject) => {
    const child = spawn("latexmk", args, {
      cwd: note.directory,
      env: { ...process.env, TEXINPUTS: `${project.directory}:${process.env.TEXINPUTS ?? ""}` },
      stdio: ["ignore", "pipe", "pipe"]
    });
    let output = "";
    child.stdout.on("data", (chunk) => output += String(chunk));
    child.stderr.on("data", (chunk) => output += String(chunk));
    child.on("error", reject);
    child.on("close", (code) => resolve({ code: code ?? 1, output }));
  });
}

async function buildInputs(note: NoteSummary, project: ProjectSummary): Promise<string[]> {
  const files = new Set<string>([
    path.join(note.directory, "main.tex"),
    path.join(note.directory, "note.yaml"),
    path.join(project.directory, "preamble.tex"),
    path.join(project.directory, "researchnotes.sty")
  ]);
  const queue = [path.join(note.directory, "main.tex"), path.join(project.directory, "preamble.tex")];
  while (queue.length) {
    const sourceFile = queue.pop()!;
    let source = "";
    try { source = await readFile(sourceFile, "utf8"); } catch { continue; }
    const re = /\\(?:input|include|includegraphics|bibliography|addbibresource)(?:\[[^\]]*\])?\{([^}]+)\}/g;
    for (const match of source.matchAll(re)) {
      for (const raw of match[1]!.split(",")) {
        const candidate = await resolveInput(path.dirname(sourceFile), raw.trim());
        if (candidate && !files.has(candidate)) {
          files.add(candidate);
          if (/\.(?:tex|sty)$/.test(candidate)) queue.push(candidate);
        }
      }
    }
  }
  const figures = path.join(note.directory, "figures");
  if (await exists(figures)) for (const file of await walk(figures)) files.add(file);
  return [...files];
}

async function resolveInput(base: string, raw: string): Promise<string | undefined> {
  const direct = path.resolve(base, raw);
  const candidates = [direct, `${direct}.tex`, `${direct}.bib`, `${direct}.pdf`, `${direct}.png`, `${direct}.jpg`, `${direct}.svg`];
  for (const candidate of candidates) if (await exists(candidate)) return candidate;
  return undefined;
}

async function walk(root: string): Promise<string[]> {
  const result: string[] = [];
  for (const entry of await readdir(root, { withFileTypes: true })) {
    const target = path.join(root, entry.name);
    if (entry.isDirectory()) result.push(...await walk(target));
    else if (entry.isFile()) result.push(target);
  }
  return result;
}

function tail(output: string, max = 12_000): string {
  return output.length <= max ? output : output.slice(-max);
}
