import type { IssueKind, ServiceEvent, UiCommand } from "@research-notes/shared";
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import http, { type IncomingMessage, type ServerResponse } from "node:http";
import path from "node:path";
import { WebSocketServer, type WebSocket } from "ws";
import YAML from "yaml";
import type { BuildManager } from "./buildManager.js";
import type { EditorBridge } from "./editor.js";
import { searchWorkspace } from "./search.js";
import type { SessionStore } from "./session.js";
import { pdfToSource, sourceToPdf } from "./synctex.js";
import { exists, HttpError } from "./util.js";
import type { WorkspaceStore } from "./workspace.js";

interface Dependencies {
  token: string;
  store: WorkspaceStore;
  builds: BuildManager;
  editor: EditorBridge;
  session: SessionStore;
}

export class ServiceServer {
  readonly http = http.createServer((request, response) => void this.handle(request, response));
  private readonly sockets = new Set<WebSocket>();
  private readonly webSockets = new WebSocketServer({ noServer: true });

  constructor(private readonly deps: Dependencies) {
    this.http.on("upgrade", (request, socket, head) => {
      const url = new URL(request.url ?? "/", "http://localhost");
      if (url.pathname !== "/events" || url.searchParams.get("token") !== deps.token) return socket.destroy();
      this.webSockets.handleUpgrade(request, socket, head, (ws) => this.webSockets.emit("connection", ws, request));
    });
    this.webSockets.on("connection", (socket) => {
      this.sockets.add(socket);
      socket.on("close", () => this.sockets.delete(socket));
    });
  }

  emit(event: ServiceEvent): void {
    const value = JSON.stringify(event);
    for (const socket of this.sockets) if (socket.readyState === socket.OPEN) socket.send(value);
  }

  async listen(port = 0): Promise<number> {
    await new Promise<void>((resolve, reject) => {
      this.http.once("error", reject);
      this.http.listen(port, "127.0.0.1", () => resolve());
    });
    const address = this.http.address();
    if (!address || typeof address === "string") throw new Error("Unable to determine service port.");
    return address.port;
  }

  async close(): Promise<void> {
    for (const socket of this.sockets) socket.close();
    await new Promise<void>((resolve, reject) => this.http.close((error) => error ? reject(error) : resolve()));
  }

  private async handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    setCors(response);
    if (request.method === "OPTIONS") return send(response, 204, undefined);
    try {
      if (request.headers.authorization !== `Bearer ${this.deps.token}`) throw new HttpError(401, "Unauthorized");
      const url = new URL(request.url ?? "/", "http://localhost");
      const route = `${request.method} ${url.pathname}`;
      const body = request.method === "GET" || request.method === "HEAD" ? {} : await readJson(request);

      if (route === "GET /health") return json(response, { ok: true });
      if (route === "GET /api/workspace") return json(response, this.deps.store.snapshot);
      if (route === "POST /api/refresh") {
        const snapshot = await this.deps.store.refresh();
        this.emit({ type: "workspace", snapshot });
        return json(response, snapshot);
      }
      if (route === "POST /api/projects") return json(response, await this.deps.store.createProject(text(body, "title")), 201);
      if (route === "POST /api/notes") return json(response, await this.deps.store.createNote(text(body, "projectId"), text(body, "title"), Boolean(body.overview)), 201);
      if (route === "POST /api/recycle-bin/delete-note") {
        const note = this.deps.store.findNote(text(body, "id"));
        await this.deps.editor.closeBuffersUnder(note.directory);
        const snapshot = await this.deps.store.deleteNote(note.id);
        this.emit({ type: "workspace", snapshot });
        return json(response, snapshot);
      }
      if (route === "POST /api/recycle-bin/delete-project") {
        const project = this.deps.store.findProject(text(body, "id"));
        await this.deps.editor.closeBuffersUnder(project.directory);
        const snapshot = await this.deps.store.deleteProject(project.id);
        this.emit({ type: "workspace", snapshot });
        return json(response, snapshot);
      }
      if (route === "GET /api/recycle-bin") return json(response, await this.deps.store.listRecycleBin());
      if (route === "POST /api/recycle-bin/restore") {
        const snapshot = await this.deps.store.restoreFromRecycleBin(text(body, "id"));
        this.emit({ type: "workspace", snapshot });
        return json(response, snapshot);
      }
      if (route === "PATCH /api/project") {
        const project = this.deps.store.findProject(text(body, "id"));
        if (text(body, "revision") !== project.revision) throw new HttpError(409, "Project metadata changed on disk.");
        const next = { schema_version: 1 as const, id: project.id, title: optionalText(body, "title") ?? project.title, compiler: { engine: optionalText(body, "engine") ?? project.compiler?.engine ?? "pdflatex" } };
        if (await this.deps.editor.replaceMetadataBufferIfOpen(path.join(project.directory, "project.yaml"), YAML.stringify(next))) {
          await this.deps.store.refresh();
          return json(response, this.deps.store.findProject(project.id));
        }
        return json(response, await this.deps.store.updateProject(project.id, body, project.revision));
      }
      if (route === "PATCH /api/note") {
        const note = this.deps.store.findNote(text(body, "id"));
        if (text(body, "revision") !== note.revision) throw new HttpError(409, "Note metadata changed on disk.");
        const next = { schema_version: 1 as const, id: note.id, title: optionalText(body, "title") ?? note.title, tags: Array.isArray(body.tags) ? body.tags : note.tags, pinned: typeof body.pinned === "boolean" ? body.pinned : note.pinned, archived: typeof body.archived === "boolean" ? body.archived : note.archived };
        if (await this.deps.editor.replaceMetadataBufferIfOpen(path.join(note.directory, "note.yaml"), YAML.stringify(next))) {
          await this.deps.store.refresh();
          return json(response, this.deps.store.findNote(note.id));
        }
        return json(response, await this.deps.store.updateNote(note.id, body, note.revision));
      }
      if (route === "GET /api/search") return json(response, await searchWorkspace(this.deps.store, {
        query: url.searchParams.get("q") ?? "",
        ...(url.searchParams.get("projectId") ? { projectId: url.searchParams.get("projectId")! } : {}),
        ...(url.searchParams.get("tags") ? { tags: url.searchParams.get("tags")!.split(",") } : {}),
        includeArchived: url.searchParams.get("archived") === "true",
        ...(url.searchParams.get("issues") ? { issueFilter: url.searchParams.get("issues") as "open" | "retained" } : {})
      }));
      if (route === "GET /api/issues") return json(response, this.deps.store.snapshot.projects.flatMap((project) => project.notes.flatMap((note) => note.scan.issues.map((issue) => ({ ...issue, noteId: note.id, noteTitle: note.title, projectId: project.id, stale: !note.scan.complete })))));
      if (route === "GET /api/backlinks") {
        const noteId = url.searchParams.get("noteId") ?? "";
        const backlinks = this.deps.store.snapshot.projects.flatMap((project) =>
          project.notes.flatMap((note) =>
            note.scan.links
              .filter((link) => link.noteId === noteId)
              .map((link) => ({ ...link, sourceNoteId: note.id, sourceTitle: note.title, projectId: project.id }))
          )
        );
        return json(response, backlinks);
      }
      if (route === "POST /api/editor/open") {
        const note = this.deps.store.findNote(text(body, "noteId"));
        const anchor = optionalText(body, "anchor");
        const line = number(body.line);
        const column = number(body.column);
        await this.deps.editor.open(note, { ...(anchor ? { anchor } : {}), ...(line ? { line } : {}), ...(column ? { column } : {}) });
        this.deps.builds.select(note.id);
        if (this.deps.builds.status(note.id).phase === "stale" || !this.deps.builds.status(note.id).hasPreview) this.deps.builds.request(note.id);
        return json(response, { ok: true });
      }
      if (route === "GET /api/editor/context") return json(response, await this.deps.editor.context());
      if (route === "GET /api/editor/dirty") return json(response, { files: await this.deps.editor.dirtyFiles() });
      if (route === "POST /api/editor/insert-issue") {
        const note = this.deps.store.findNote(text(body, "noteId"));
        return json(response, await this.deps.editor.insertIssue(note, issueKind(body.kind), text(body, "explanation"), expectedContext(body)));
      }
      if (route === "POST /api/editor/insert-link") {
        const note = this.deps.store.findNote(text(body, "noteId"));
        this.deps.store.findNote(text(body, "targetNoteId"));
        await this.deps.editor.insertLink(note, text(body, "targetNoteId"), text(body, "anchor"), text(body, "label"), expectedContext(body));
        return json(response, { ok: true });
      }
      if (route === "POST /api/editor/save-build") {
        const noteId = text(body, "noteId");
        await this.deps.editor.save();
        await this.deps.store.refresh();
        this.deps.builds.request(noteId);
        return json(response, { ok: true });
      }
      if (route === "POST /api/editor/save-all") { await this.deps.editor.saveAll(); return json(response, { ok: true }); }
      if (route === "POST /api/editor/saved") {
        const file = text(body, "file");
        const snapshot = await this.deps.store.refresh();
        this.emit({ type: "workspace", snapshot });
        const note = snapshot.projects.flatMap((project) => project.notes).find((item) => path.resolve(item.directory, "main.tex") === path.resolve(file));
        if (note) this.deps.builds.request(note.id, true);
        return json(response, { ok: true });
      }
      if (route === "POST /api/build") { this.deps.builds.request(text(body, "noteId")); return json(response, { ok: true }); }
      if (route === "GET /api/build/status") return json(response, this.deps.builds.status(url.searchParams.get("noteId") ?? ""));
      if (route === "POST /api/build/clear") { await this.deps.builds.clear(optionalText(body, "noteId")); return json(response, { ok: true }); }
      if (route === "GET /api/preview") return this.sendPreview(response, url.searchParams.get("noteId") ?? "", "main.pdf");
      if (route === "GET /api/synctex-file") return this.sendPreview(response, url.searchParams.get("noteId") ?? "", "main.synctex.gz");
      if (route === "POST /api/synctex/source-to-pdf") {
        const context = await this.deps.editor.context();
        return json(response, await sourceToPdf(this.deps.store, this.deps.builds, text(body, "noteId"), { file: context.file, line: context.row, column: context.column + 1 }));
      }
      if (route === "POST /api/synctex/pdf-to-source") {
        const note = this.deps.store.findNote(text(body, "noteId"));
        const source = await pdfToSource(this.deps.store, this.deps.builds, note.id, { page: requiredNumber(body, "page"), x: requiredNumber(body, "x"), y: requiredNumber(body, "y") });
        await this.deps.editor.open(note, { line: source.line, column: source.column });
        return json(response, source);
      }
      if (route === "GET /api/session") return json(response, this.deps.session.get());
      if (route === "PUT /api/session") return json(response, this.deps.session.update(body));
      if (route === "POST /api/ui/command") { this.emit({ type: "ui-command", command: uiCommand(body.command) }); return json(response, { ok: true }); }
      if (route === "POST /api/editor/diagnostics") { await this.deps.editor.showDiagnostics(String(body.log ?? "").split("\n")); return json(response, { ok: true }); }
      throw new HttpError(404, `Unknown route: ${route}`);
    } catch (error) {
      const status = error instanceof HttpError ? error.status : 500;
      json(response, { error: error instanceof Error ? error.message : String(error) }, status);
    }
  }

  private async sendPreview(response: ServerResponse, noteId: string, filename: "main.pdf" | "main.synctex.gz"): Promise<void> {
    this.deps.store.findNote(noteId);
    const file = this.deps.builds.previewPath(noteId, filename);
    if (!(await exists(file))) throw new HttpError(404, "No successful preview exists.");
    const info = await stat(file);
    response.writeHead(200, { "content-type": filename.endsWith(".pdf") ? "application/pdf" : "application/gzip", "content-length": info.size, "cache-control": "no-store" });
    createReadStream(file).pipe(response);
  }
}

function setCors(response: ServerResponse): void {
  response.setHeader("access-control-allow-origin", "*");
  response.setHeader("access-control-allow-headers", "authorization,content-type");
  response.setHeader("access-control-allow-methods", "GET,POST,PATCH,PUT,OPTIONS");
}
function send(response: ServerResponse, status: number, body: string | undefined): void { response.writeHead(status); response.end(body); }
function json(response: ServerResponse, value: unknown, status = 200): void { response.writeHead(status, { "content-type": "application/json" }); response.end(JSON.stringify(value)); }
async function readJson(request: IncomingMessage): Promise<Record<string, any>> {
  let value = "";
  for await (const chunk of request) {
    value += String(chunk);
    if (value.length > 1_000_000) throw new HttpError(413, "Request is too large.");
  }
  if (!value) return {};
  const parsed = JSON.parse(value) as unknown;
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new HttpError(400, "Expected a JSON object.");
  return parsed as Record<string, any>;
}
function text(body: Record<string, any>, key: string): string { if (typeof body[key] !== "string" || !body[key].trim()) throw new HttpError(400, `${key} is required.`); return body[key]; }
function optionalText(body: Record<string, any>, key: string): string | undefined { return typeof body[key] === "string" && body[key] ? body[key] : undefined; }
function number(value: unknown): number | undefined { return typeof value === "number" && Number.isFinite(value) ? value : undefined; }
function requiredNumber(body: Record<string, any>, key: string): number { const value = number(body[key]); if (value === undefined) throw new HttpError(400, `${key} must be a number.`); return value; }
function issueKind(value: unknown): IssueKind { if (value !== "needs-checking" && value !== "gap" && value !== "false-statement") throw new HttpError(400, "Invalid issue kind."); return value; }
function uiCommand(value: unknown): UiCommand { const commands: UiCommand[] = ["switch-project", "switch-note", "search", "insert-link", "add-issue", "source-to-pdf", "focus-cycle"]; if (!commands.includes(value as UiCommand)) throw new HttpError(400, "Invalid UI command."); return value as UiCommand; }
function expectedContext(body: Record<string, any>): { buffer: number; changedtick: number } | undefined { return number(body.buffer) !== undefined && number(body.changedtick) !== undefined ? { buffer: number(body.buffer)!, changedtick: number(body.changedtick)! } : undefined; }
