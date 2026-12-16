import type { SearchHit } from "@research-notes/shared";
import { spawn } from "node:child_process";
import path from "node:path";
import type { WorkspaceStore } from "./workspace.js";

export interface SearchOptions {
  query: string;
  projectId?: string;
  tags?: string[];
  includeArchived?: boolean;
  issueFilter?: "open" | "retained";
}

export async function searchWorkspace(store: WorkspaceStore, options: SearchOptions): Promise<SearchHit[]> {
  const query = options.query.trim();
  const notes = store.snapshot.projects
    .filter((project) => !options.projectId || project.id === options.projectId)
    .flatMap((project) => project.notes.map((note) => ({ project, note })))
    .filter(({ note }) => options.includeArchived || !note.archived)
    .filter(({ note }) => !options.tags?.length || options.tags.every((tag) => note.tags.some((item) => item.toLowerCase() === tag.toLowerCase())))
    .filter(({ note }) => options.issueFilter !== "open" || note.scan.issues.some((issue) => issue.state === "open"))
    .filter(({ note }) => options.issueFilter !== "retained" || note.scan.issues.some((issue) => issue.state === "resolved"));
  const allowed = new Map(notes.map(({ project, note }) => [path.join(note.directory, "main.tex"), { project, note }]));
  const hits: SearchHit[] = [];

  if (query) {
    for (const { project, note } of notes) {
      if (note.title.toLowerCase().includes(query.toLowerCase())) hits.push(metaHit(project.id, note.id, note.title, path.join(note.directory, "note.yaml"), "title"));
      if (note.tags.some((tag) => tag.toLowerCase().includes(query.toLowerCase()))) hits.push(metaHit(project.id, note.id, note.title, path.join(note.directory, "note.yaml"), "tag"));
      for (const issue of note.scan.issues.filter((item) => item.explanation.toLowerCase().includes(query.toLowerCase()))) {
        hits.push({ noteId: note.id, projectId: project.id, title: note.title, file: issue.location.file, line: issue.location.line, text: issue.explanation, matchKind: "issue" });
      }
    }
    const sourceHits = await ripgrep(query, [...allowed.keys()]);
    for (const hit of sourceHits) {
      const owner = allowed.get(hit.file);
      if (owner) hits.push({ ...hit, noteId: owner.note.id, projectId: owner.project.id, title: owner.note.title, matchKind: "source" });
    }
  } else {
    for (const { project, note } of notes) hits.push(metaHit(project.id, note.id, note.title, path.join(note.directory, "note.yaml"), "title"));
  }
  return hits.slice(0, 500);
}

async function ripgrep(query: string, files: string[]): Promise<Array<{ file: string; line: number; text: string }>> {
  if (!files.length) return [];
  return new Promise((resolve, reject) => {
    const child = spawn("rg", ["--json", "--fixed-strings", "--ignore-case", "--", query, ...files], { stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => stdout += String(chunk));
    child.stderr.on("data", (chunk) => stderr += String(chunk));
    child.on("error", reject);
    child.on("close", (code) => {
      if (code !== 0 && code !== 1) return reject(new Error(`rg failed: ${stderr}`));
      const result: Array<{ file: string; line: number; text: string }> = [];
      for (const line of stdout.split("\n").filter(Boolean)) {
        const event = JSON.parse(line) as { type: string; data?: { path?: { text: string }; line_number?: number; lines?: { text: string } } };
        if (event.type === "match" && event.data?.path?.text && event.data.line_number && event.data.lines) {
          result.push({ file: event.data.path.text, line: event.data.line_number, text: event.data.lines.text.trimEnd() });
        }
      }
      resolve(result);
    });
  });
}

function metaHit(projectId: string, noteId: string, title: string, file: string, matchKind: "title" | "tag"): SearchHit {
  return { projectId, noteId, title, file, line: 1, text: title, matchKind };
}
