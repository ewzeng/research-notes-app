import { randomUUID } from "node:crypto";
import type {
  IssueKind,
  NoteMetadata,
  NoteSummary,
  ProjectMetadata,
  ProjectSummary,
  WorkspaceConfig,
  WorkspaceSnapshot
} from "@research-notes/shared";
import { mkdir, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import YAML from "yaml";
import { atomicWrite, ensureInside, exists, HttpError, revisionOf, slugify, uniqueId } from "./util.js";
import { DEFAULT_PREAMBLE, noteTex, PROJECT_README, RESEARCH_NOTES_INCORRECT_STYLE, RESEARCH_NOTES_STYLE } from "./templates.js";
import { scanTex } from "./texScanner.js";

export interface RecycleItem {
  id: string;
  kind: "note" | "project";
  title: string;
  deletedAt: string;
  projectId?: string;
  projectTitle?: string;
}

interface RecycleRecord extends RecycleItem {
  schema_version: 1;
  originalPath: string;
}

export class WorkspaceStore {
  private snapshotValue?: WorkspaceSnapshot;
  private readonly previousScans = new Map<string, NoteSummary["scan"]>();

  constructor(public readonly root: string) {}

  get snapshot(): WorkspaceSnapshot {
    if (!this.snapshotValue) throw new HttpError(503, "Workspace has not been loaded.");
    return this.snapshotValue;
  }

  async initialize(title = "Math Research Notes"): Promise<WorkspaceSnapshot> {
    await mkdir(this.root, { recursive: true });
    const workspaceFile = path.join(this.root, "workspace.yaml");
    if (!(await exists(workspaceFile))) {
      const config: WorkspaceConfig = { schema_version: 1, id: uniqueId("w"), title, projects: [] };
      await atomicWrite(workspaceFile, YAML.stringify(config));
    }
    const snapshot = await this.refresh();
    let updated = false;
    for (const project of snapshot.projects) {
      const styleFile = path.join(project.directory, "researchnotes.sty");
      try {
        let style = await readFile(styleFile, "utf8");
        const originalStyle = style;
        if (style.includes("% Research Notes incorrect-section markup v1")) {
          style = style
            .replace("% Research Notes incorrect-section markup v1", "% Research Notes incorrect-section markup v2")
            .replace("  title=Incorrect,\n  fonttitle=\\bfseries,\n  coltitle=red!68!black,\n", "")
            .replace("  borderline west={1.4pt}{0pt}{red!70!black}\n", "");
        }
        if (style.includes("% Research Notes incorrect-section markup v2")) {
          const boxPrefix = "\\newtcolorbox{researchincorrect}{\n  enhanced,\n  breakable,\n";
          const withParagraphLayout = "\\newtcolorbox{researchincorrect}{\n  enhanced,\n  breakable,\n  parbox=false,\n";
          style = style
            .replace(boxPrefix, withParagraphLayout)
            .replace("% Research Notes incorrect-section markup v2", "% Research Notes incorrect-section markup v3");
        }
        if (style.includes("% Research Notes incorrect-section markup v3")) {
          style = style
            .replace("  after skip=2pt,\n}", "  after skip=2pt,\n  oversize,\n}")
            .replace("% Research Notes incorrect-section markup v3", "% Research Notes incorrect-section markup v4");
        }
        const additions = [
          ...(style.includes("\\renewcommand{\\maketitle}{}") ? [] : ["\\renewcommand{\\maketitle}{}"]),
          ...(style.includes("% Research Notes incorrect-section markup v4") ? [] : [RESEARCH_NOTES_INCORRECT_STYLE.trim()])
        ];
        if (additions.length) style = `${style.trimEnd()}\n${additions.join("\n")}\n`;
        if (style !== originalStyle) {
          await atomicWrite(styleFile, style);
          updated = true;
        }
      } catch { /* older or manually incomplete project */ }
    }
    return updated ? this.refresh() : snapshot;
  }

  async refresh(): Promise<WorkspaceSnapshot> {
    const diagnostics: string[] = [];
    const workspaceFile = path.join(this.root, "workspace.yaml");
    const workspace = parseWorkspace(await readYaml(workspaceFile), workspaceFile);
    const workspaceRevision = await revisionOf(workspaceFile);
    const projects: ProjectSummary[] = [];
    const globalIds = new Set<string>([workspace.id]);

    for (const relative of workspace.projects) {
      try {
        const directory = ensureInside(this.root, path.resolve(this.root, relative));
        const metadataFile = path.join(directory, "project.yaml");
        const metadata = parseProject(await readYaml(metadataFile), metadataFile);
        if (globalIds.has(metadata.id)) throw new Error(`Duplicate project/note ID: ${metadata.id}`);
        globalIds.add(metadata.id);
        const notes = await this.loadNotes(directory, metadata.id, globalIds, diagnostics);
        projects.push({ ...metadata, directory, revision: await revisionOf(metadataFile), notes });
      } catch (error) {
        diagnostics.push(errorMessage(error));
      }
    }

    this.snapshotValue = {
      workspace: { value: workspace, revision: workspaceRevision },
      projects,
      diagnostics,
      scannedAt: new Date().toISOString()
    };
    return this.snapshotValue;
  }

  async createProject(title: string): Promise<ProjectSummary> {
    const cleanTitle = requiredText(title, "Project title");
    const workspace = this.snapshot.workspace;
    const projectsDir = path.join(this.root, "projects");
    const directory = await unusedDirectory(projectsDir, slugify(cleanTitle));
    await mkdir(path.join(directory, "notes"), { recursive: true });
    const metadata: ProjectMetadata = { schema_version: 1, id: uniqueId("p"), title: cleanTitle, compiler: { engine: "pdflatex" } };
    await writeFile(path.join(directory, "project.yaml"), YAML.stringify(metadata), { flag: "wx" });
    await writeFile(path.join(directory, "preamble.tex"), DEFAULT_PREAMBLE, { flag: "wx" });
    await writeFile(path.join(directory, "researchnotes.sty"), RESEARCH_NOTES_STYLE, { flag: "wx" });
    await writeFile(path.join(directory, "README.md"), PROJECT_README, { flag: "wx" });
    const relative = path.relative(this.root, directory);
    const next = { ...workspace.value, projects: [...workspace.value.projects, relative] };
    await atomicWrite(path.join(this.root, "workspace.yaml"), YAML.stringify(next), workspace.revision);
    await this.refresh();
    return this.findProject(metadata.id);
  }

  async updateProject(id: string, patch: { title?: string; engine?: NonNullable<ProjectMetadata["compiler"]>["engine"] }, revision: string): Promise<ProjectSummary> {
    const project = this.findProject(id);
    const next: ProjectMetadata = {
      schema_version: 1,
      id: project.id,
      title: patch.title === undefined ? project.title : requiredText(patch.title, "Project title"),
      compiler: { engine: patch.engine ?? project.compiler?.engine ?? "pdflatex" }
    };
    await atomicWrite(path.join(project.directory, "project.yaml"), YAML.stringify(next), revision);
    await this.refresh();
    return this.findProject(id);
  }

  async createNote(projectId: string, title: string, overview = false): Promise<NoteSummary> {
    const project = this.findProject(projectId);
    const cleanTitle = requiredText(title, "Note title");
    const directory = await unusedDirectory(path.join(project.directory, "notes"), slugify(cleanTitle));
    await mkdir(path.join(directory, "figures"), { recursive: true });
    const metadata: NoteMetadata = {
      schema_version: 1,
      id: uniqueId("n"),
      title: cleanTitle,
      tags: [],
      pinned: false,
      archived: false
    };
    await writeFile(path.join(directory, "note.yaml"), YAML.stringify(metadata), { flag: "wx" });
    await writeFile(path.join(directory, "main.tex"), noteTex(overview), { flag: "wx" });
    await this.refresh();
    return this.findNote(metadata.id);
  }

  async deleteNote(id: string): Promise<WorkspaceSnapshot> {
    const note = this.findNote(id);
    const project = this.findProject(note.projectId);
    const record: RecycleRecord = {
      schema_version: 1,
      id: `trash-${randomUUID()}`,
      kind: "note",
      title: note.title,
      deletedAt: new Date().toISOString(),
      originalPath: path.relative(this.root, note.directory),
      projectId: project.id,
      projectTitle: project.title
    };
    await this.moveToRecycleBin(note.directory, record);
    return this.refresh();
  }

  async deleteProject(id: string): Promise<WorkspaceSnapshot> {
    const project = this.findProject(id);
    const workspace = this.snapshot.workspace;
    const originalPath = path.relative(this.root, project.directory);
    const record: RecycleRecord = {
      schema_version: 1,
      id: `trash-${randomUUID()}`,
      kind: "project",
      title: project.title,
      deletedAt: new Date().toISOString(),
      originalPath
    };
    await this.moveToRecycleBin(project.directory, record);
    const projects = workspace.value.projects.filter((relative) => path.resolve(this.root, relative) !== path.resolve(project.directory));
    try {
      await atomicWrite(path.join(this.root, "workspace.yaml"), YAML.stringify({ ...workspace.value, projects }), workspace.revision);
    } catch (error) {
      await this.moveFromRecycleBin(record.id, project.directory);
      throw error;
    }
    return this.refresh();
  }

  async listRecycleBin(): Promise<RecycleItem[]> {
    const directory = path.join(this.root, ".recycle-bin");
    let entries: import("node:fs").Dirent[];
    try { entries = await readdir(directory, { withFileTypes: true }); } catch { return []; }
    const items: RecycleItem[] = [];
    for (const entry of entries.filter((item) => item.isDirectory())) {
      try {
        const record = await this.readRecycleRecord(entry.name);
        if (await exists(path.join(directory, entry.name, "payload"))) {
          const { schema_version: _schemaVersion, originalPath: _originalPath, ...item } = record;
          items.push(item);
        }
      } catch { /* Ignore malformed entries; keep their files available for manual recovery. */ }
    }
    return items.sort((a, b) => b.deletedAt.localeCompare(a.deletedAt));
  }

  async restoreFromRecycleBin(id: string): Promise<WorkspaceSnapshot> {
    const record = await this.readRecycleRecord(id);
    if (path.isAbsolute(record.originalPath)) throw new HttpError(400, "Invalid Recycle Bin path.");
    const target = ensureInside(this.root, path.resolve(this.root, record.originalPath));
    const entryDirectory = path.join(this.root, ".recycle-bin", record.id);
    const payload = path.join(entryDirectory, "payload");
    if (!(await exists(payload))) throw new HttpError(404, "Recycle Bin item is missing its data.");

    if (record.kind === "note") {
      const project = record.projectId ? this.snapshot.projects.find((item) => item.id === record.projectId) : undefined;
      if (!project) throw new HttpError(409, "Restore the containing project before restoring this note.");
      if (path.dirname(target) !== path.join(project.directory, "notes")) throw new HttpError(400, "Invalid note restore path.");
      if (await exists(target)) throw new HttpError(409, "A note already exists at the original location. Rename or move it before restoring.");
      await mkdir(path.dirname(target), { recursive: true });
      await rename(payload, target);
      await rm(entryDirectory, { recursive: true, force: true });
      return this.refresh();
    }

    const projectsDirectory = path.join(this.root, "projects");
    const relativeToProjects = path.relative(projectsDirectory, target);
    if (!relativeToProjects || relativeToProjects === ".." || relativeToProjects.startsWith(`..${path.sep}`) || path.isAbsolute(relativeToProjects) || path.dirname(target) !== projectsDirectory) {
      throw new HttpError(400, "Invalid project restore path.");
    }
    if (await exists(target)) throw new HttpError(409, "A project already exists at the original location. Rename or move it before restoring.");
    const workspace = this.snapshot.workspace;
    const relative = path.relative(this.root, target);
    if (workspace.value.projects.some((item) => path.resolve(this.root, item) === target)) throw new HttpError(409, "This project is already listed in the workspace.");
    await mkdir(path.dirname(target), { recursive: true });
    await rename(payload, target);
    try {
      await atomicWrite(path.join(this.root, "workspace.yaml"), YAML.stringify({ ...workspace.value, projects: [...workspace.value.projects, relative] }), workspace.revision);
    } catch (error) {
      await rename(target, payload);
      throw error;
    }
    await rm(entryDirectory, { recursive: true, force: true });
    return this.refresh();
  }

  private async moveToRecycleBin(source: string, record: RecycleRecord): Promise<void> {
    const recycleRoot = path.join(this.root, ".recycle-bin");
    const entryDirectory = path.join(recycleRoot, record.id);
    const payload = path.join(entryDirectory, "payload");
    await mkdir(recycleRoot, { recursive: true });
    await mkdir(entryDirectory);
    try {
      await rename(source, payload);
      await writeFile(path.join(entryDirectory, "trash.yaml"), YAML.stringify(record), { flag: "wx" });
    } catch (error) {
      if (await exists(payload)) await rename(payload, source).catch(() => undefined);
      await rm(entryDirectory, { recursive: true, force: true }).catch(() => undefined);
      throw error;
    }
  }

  private async moveFromRecycleBin(id: string, target: string): Promise<void> {
    const entryDirectory = path.join(this.root, ".recycle-bin", id);
    const payload = path.join(entryDirectory, "payload");
    if (await exists(payload)) await rename(payload, target);
    await rm(entryDirectory, { recursive: true, force: true });
  }

  private async readRecycleRecord(id: string): Promise<RecycleRecord> {
    if (!/^trash-[0-9a-f-]{36}$/.test(id)) throw new HttpError(400, "Invalid Recycle Bin item.");
    const file = path.join(this.root, ".recycle-bin", id, "trash.yaml");
    let value: unknown;
    try { value = YAML.parse(await readFile(file, "utf8")); } catch { throw new HttpError(404, "Recycle Bin item not found."); }
    if (!value || typeof value !== "object") throw new HttpError(400, "Malformed Recycle Bin item.");
    const record = value as Partial<RecycleRecord>;
    if (record.schema_version !== 1 || record.id !== id || (record.kind !== "note" && record.kind !== "project") || typeof record.title !== "string" || typeof record.deletedAt !== "string" || typeof record.originalPath !== "string") {
      throw new HttpError(400, "Malformed Recycle Bin item.");
    }
    return record as RecycleRecord;
  }

  async updateNote(id: string, patch: Partial<Pick<NoteMetadata, "title" | "tags" | "pinned" | "archived">>, revision: string): Promise<NoteSummary> {
    const note = this.findNote(id);
    const next: NoteMetadata = {
      schema_version: 1,
      id: note.id,
      title: patch.title === undefined ? note.title : requiredText(patch.title, "Note title"),
      tags: patch.tags?.map((tag) => requiredText(tag, "Tag")) ?? note.tags,
      pinned: patch.pinned ?? note.pinned,
      archived: patch.archived ?? note.archived
    };
    await atomicWrite(path.join(note.directory, "note.yaml"), YAML.stringify(next), revision);
    await this.refresh();
    return this.findNote(id);
  }

  findProject(id: string): ProjectSummary {
    const project = this.snapshot.projects.find((item) => item.id === id);
    if (!project) throw new HttpError(404, `Unknown project: ${id}`);
    return project;
  }

  findNote(id: string): NoteSummary {
    for (const project of this.snapshot.projects) {
      const note = project.notes.find((item) => item.id === id);
      if (note) return note;
    }
    throw new HttpError(404, `Unknown note: ${id}`);
  }

  projectForNote(id: string): ProjectSummary {
    const project = this.snapshot.projects.find((item) => item.notes.some((note) => note.id === id));
    if (!project) throw new HttpError(404, `Unknown note: ${id}`);
    return project;
  }

  private async loadNotes(projectDir: string, projectId: string, globalIds: Set<string>, diagnostics: string[]): Promise<NoteSummary[]> {
    const notesDir = path.join(projectDir, "notes");
    if (!(await exists(notesDir))) return [];
    const entries = await readdir(notesDir, { withFileTypes: true });
    const notes: NoteSummary[] = [];
    for (const entry of entries.filter((item) => item.isDirectory())) {
      const directory = path.join(notesDir, entry.name);
      try {
        const metadataFile = path.join(directory, "note.yaml");
        const mainFile = path.join(directory, "main.tex");
        const metadata = parseNote(await readYaml(metadataFile), metadataFile);
        if (globalIds.has(metadata.id)) throw new Error(`Duplicate project/note ID: ${metadata.id}`);
        globalIds.add(metadata.id);
        let scan = scanTex(await readFile(mainFile, "utf8"), mainFile);
        if (!scan.complete) {
          const old = this.previousScans.get(metadata.id);
          if (old?.complete) scan = { ...old, complete: false, diagnostics: [...scan.diagnostics, "Showing the previous saved scan; results are stale."] };
        } else {
          this.previousScans.set(metadata.id, scan);
        }
        notes.push({
          ...metadata,
          projectId,
          directory,
          revision: await revisionOf(metadataFile),
          scan,
          cautionCounts: countCautions(scan.issues)
        });
      } catch (error) {
        diagnostics.push(`${directory}: ${errorMessage(error)}`);
      }
    }
    return notes.sort((a, b) => Number(b.pinned) - Number(a.pinned) || a.title.localeCompare(b.title));
  }
}

async function readYaml(file: string): Promise<unknown> {
  try {
    return YAML.parse(await readFile(file, "utf8"));
  } catch (error) {
    throw new Error(`Cannot read valid YAML from ${file}: ${errorMessage(error)}`);
  }
}

function parseWorkspace(value: unknown, file: string): WorkspaceConfig {
  const obj = object(value, file);
  if (obj.schema_version !== 1 || typeof obj.id !== "string" || typeof obj.title !== "string" || !stringArray(obj.projects)) {
    throw new Error(`Malformed workspace metadata: ${file}`);
  }
  return obj as unknown as WorkspaceConfig;
}

function parseProject(value: unknown, file: string): ProjectMetadata {
  const obj = object(value, file);
  if (obj.schema_version !== 1 || typeof obj.id !== "string" || typeof obj.title !== "string") throw new Error(`Malformed project metadata: ${file}`);
  const engine = objectOrUndefined(obj.compiler)?.engine;
  if (engine !== undefined && engine !== "pdflatex" && engine !== "xelatex" && engine !== "lualatex") throw new Error(`Unknown compiler engine in ${file}`);
  return obj as unknown as ProjectMetadata;
}

function parseNote(value: unknown, file: string): NoteMetadata {
  const obj = object(value, file);
  if (
    obj.schema_version !== 1 || typeof obj.id !== "string" || typeof obj.title !== "string" || !stringArray(obj.tags) ||
    typeof obj.pinned !== "boolean" || typeof obj.archived !== "boolean"
  ) throw new Error(`Malformed note metadata: ${file}`);
  return obj as unknown as NoteMetadata;
}

function object(value: unknown, file: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`Expected a mapping in ${file}`);
  return value as Record<string, unknown>;
}

function objectOrUndefined(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function stringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

function countCautions(issues: NoteSummary["scan"]["issues"]): Record<IssueKind | "resolved", number> {
  const counts = { "needs-checking": 0, gap: 0, "false-statement": 0, resolved: 0 };
  for (const issue of issues) issue.state === "resolved" ? counts.resolved += 1 : counts[issue.kind] += 1;
  return counts;
}

async function unusedDirectory(parent: string, base: string): Promise<string> {
  await mkdir(parent, { recursive: true });
  for (let n = 1; ; n += 1) {
    const candidate = path.join(parent, n === 1 ? base : `${base}-${n}`);
    if (!(await exists(candidate))) return candidate;
  }
}

function requiredText(value: string, label: string): string {
  const clean = value.trim();
  if (!clean) throw new HttpError(400, `${label} is required.`);
  return clean;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
