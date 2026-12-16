import type { BuildStatus, IssueKind, NoteSummary, ProjectSummary, SearchHit, ServiceEvent, SessionState, UiCommand, WorkspaceSnapshot } from "@research-notes/shared";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ApiClient } from "./api";
import { PdfPanel, type PdfJump } from "./PdfPanel";
import { TerminalPanel } from "./TerminalPanel";

type Overlay = "projects" | "notes" | "recent" | "search" | "issues" | "links" | "add-issue" | "insert-link" | "settings" | "create-project" | "create-note" | "shortcuts" | "build-log" | "recycle-bin" | undefined;
type FocusMode = "app" | "editor" | "pdf";
type RecycleItem = { id: string; kind: "note" | "project"; title: string; deletedAt: string; projectTitle?: string };

export function App() {
  const [api, setApi] = useState<ApiClient>();
  const [workspace, setWorkspace] = useState<WorkspaceSnapshot>();
  const [session, setSession] = useState<SessionState>();
  const [activeProjectId, setActiveProjectId] = useState<string>();
  const [activeNoteId, setActiveNoteId] = useState<string>();
  const [statuses, setStatuses] = useState<Record<string, BuildStatus>>({});
  const [overlay, setOverlay] = useState<Overlay>();
  const [connected, setConnected] = useState(false);
  const [message, setMessage] = useState<string>();
  const [jump, setJump] = useState<PdfJump>();
  const [includeArchived, setIncludeArchived] = useState(false);
  const [focusMode, setFocusMode] = useState<FocusMode>("app");
  const [terminalBackground, setTerminalBackground] = useState("#222436");
  const appPanelRef = useRef<HTMLElement>(null);
  const sidebarRef = useRef<HTMLElement>(null);
  const sourceRef = useRef<HTMLElement | undefined>(undefined);
  const sourceFocusRef = useRef<(() => void) | undefined>(undefined);
  const pdfRef = useRef<HTMLElement | undefined>(undefined);
  const pdfPanelRef = useRef<HTMLElement>(null);
  const focusModeRef = useRef<FocusMode>("app");

  const changeFocusMode = useCallback((mode: FocusMode) => {
    focusModeRef.current = mode;
    setFocusMode(mode);
  }, []);

  const handleSourceReady = useCallback((element: HTMLElement, focus: () => void) => {
    sourceRef.current = element;
    sourceFocusRef.current = focus;
  }, []);

  const activeProject = workspace?.projects.find((project) => project.id === activeProjectId);
  const activeNote = activeProject?.notes.find((note) => note.id === activeNoteId) ?? workspace?.projects.flatMap((project) => project.notes).find((note) => note.id === activeNoteId);
  const status = activeNote ? statuses[activeNote.id] : undefined;

  useEffect(() => {
    void window.researchNotes.getSettings().then((settings) => setTerminalBackground(settings.terminalBackground));
    let dispose = () => {};
    void window.researchNotes.connection().then(async (connection) => {
      const client = new ApiClient(connection.baseUrl, connection.token);
      setApi(client);
      const [snapshot, savedSession] = await Promise.all([client.workspace(), client.session()]);
      setWorkspace(snapshot);
      setSession(savedSession);
      const firstProject = snapshot.projects.find((project) => project.id === savedSession.activeProjectId) ?? snapshot.projects[0];
      const firstNote = firstProject?.notes.find((note) => note.id === savedSession.activeNoteId) ?? firstProject?.notes.find((note) => !note.archived);
      setActiveProjectId(firstProject?.id);
      setActiveNoteId(firstNote?.id);
      if (firstNote) {
        await client.post("/api/editor/open", { noteId: firstNote.id });
        const initialStatus = await client.buildStatus(firstNote.id);
        setStatuses((old) => ({ ...old, [firstNote.id]: initialStatus }));
      }
      dispose = client.events((event) => handleEvent(event), setConnected);
      function handleEvent(event: ServiceEvent) {
        if (event.type === "workspace") setWorkspace(event.snapshot);
        if (event.type === "build") setStatuses((old) => ({ ...old, [event.status.noteId]: event.status }));
        if (event.type === "diagnostic") setMessage(event.message);
        if (event.type === "ui-command") {
          const map: Partial<Record<UiCommand, Overlay>> = {
            "switch-project": "projects", "switch-note": "notes", search: "search", "insert-link": "insert-link", "add-issue": "add-issue"
          };
          if (event.command === "source-to-pdf" || event.command === "focus-cycle") window.dispatchEvent(new CustomEvent("research-notes-command", { detail: event.command }));
          else setOverlay(map[event.command]);
        }
      }
    }).catch((error) => setMessage(error instanceof Error ? error.message : String(error)));
    return () => dispose();
  }, []);

  const persistSession = useCallback((patch: Partial<SessionState>) => {
    if (!api || !session) return;
    const next = { ...session, ...patch };
    setSession(next);
    void api.put("/api/session", patch);
  }, [api, session]);

  const openNote = useCallback(async (noteId: string, anchor?: string, pushHistory = true) => {
    if (!api || !workspace) return;
    const project = workspace.projects.find((item) => item.notes.some((note) => note.id === noteId));
    if (!project) { setMessage(`The link target ${noteId} is missing.`); return; }
    if (pushHistory && activeNoteId && session) {
      persistSession({ historyBack: [...session.historyBack, { noteId: activeNoteId }].slice(-100), historyForward: [] });
    }
    setActiveProjectId(project.id);
    setActiveNoteId(noteId);
    setOverlay(undefined);
    await api.post("/api/editor/open", { noteId, ...(anchor ? { anchor } : {}) });
    const recent = [noteId, ...(session?.recentNoteIds ?? []).filter((id) => id !== noteId)].slice(0, 20);
    persistSession({ activeProjectId: project.id, activeNoteId: noteId, recentNoteIds: recent });
    const nextStatus = await api.buildStatus(noteId);
    setStatuses((old) => ({ ...old, [noteId]: nextStatus }));
  }, [api, workspace, activeNoteId, session, persistSession]);

  const finishCreateNote = useCallback(async (note: NoteSummary, snapshot: WorkspaceSnapshot) => {
    if (!api) return;
    setWorkspace(snapshot);
    setActiveProjectId(note.projectId);
    setActiveNoteId(note.id);
    setOverlay(undefined);
    await api.post("/api/editor/open", { noteId: note.id });
    const recent = [note.id, ...(session?.recentNoteIds ?? []).filter((id) => id !== note.id)].slice(0, 20);
    persistSession({ activeProjectId: note.projectId, activeNoteId: note.id, recentNoteIds: recent });
    const status = await api.buildStatus(note.id);
    setStatuses((old) => ({ ...old, [note.id]: status }));
  }, [api, session, persistSession]);

  const deleteNote = useCallback(async (note: NoteSummary) => {
    if (!api || !window.confirm(`Move “${note.title}” to the Recycle Bin? You can restore it later.`)) return;
    try {
      const snapshot = await api.post<WorkspaceSnapshot>("/api/recycle-bin/delete-note", { id: note.id });
      setWorkspace(snapshot);
      setMessage(`Moved “${note.title}” to the Recycle Bin.`);
      if (activeNoteId === note.id) {
        const next = snapshot.projects.flatMap((item) => item.notes).find((item) => !item.archived);
        if (next) await openNote(next.id, undefined, false);
        else {
          const nextProject = snapshot.projects.find((item) => item.id === note.projectId) ?? snapshot.projects[0];
          setActiveProjectId(nextProject?.id);
          setActiveNoteId(undefined);
          persistSession({ activeProjectId: nextProject?.id, activeNoteId: undefined });
        }
      }
    } catch (error) { setMessage(errorMessage(error)); }
  }, [api, activeNoteId, openNote, persistSession]);

  const deleteProject = useCallback(async (project: ProjectSummary) => {
    const detail = project.notes.length ? ` The project and all ${project.notes.length} note${project.notes.length === 1 ? "" : "s"} will be recoverable from the Recycle Bin.` : " It will be recoverable from the Recycle Bin.";
    if (!api || !window.confirm(`Move project “${project.title}” to the Recycle Bin?${detail}`)) return;
    try {
      const snapshot = await api.post<WorkspaceSnapshot>("/api/recycle-bin/delete-project", { id: project.id });
      setWorkspace(snapshot);
      setMessage(`Moved project “${project.title}” to the Recycle Bin.`);
      if (activeProjectId === project.id || activeNote?.projectId === project.id) {
        const next = snapshot.projects.flatMap((item) => item.notes).find((item) => !item.archived);
        if (next) await openNote(next.id, undefined, false);
        else {
          const nextProject = snapshot.projects[0];
          setActiveProjectId(nextProject?.id);
          setActiveNoteId(undefined);
          persistSession({ activeProjectId: nextProject?.id, activeNoteId: undefined });
        }
      }
    } catch (error) { setMessage(errorMessage(error)); }
  }, [api, activeProjectId, activeNote?.projectId, openNote, persistSession]);

  const sourceToPdfAction = useCallback(async () => {
    if (!api || !activeNoteId) return;
    try {
      const position = await api.post<{ page: number; x: number; y: number }>("/api/synctex/source-to-pdf", { noteId: activeNoteId });
      setJump({ ...position, nonce: Date.now() });
      pdfRef.current?.focus();
    } catch (error) { setMessage(errorMessage(error)); }
  }, [api, activeNoteId]);

  const goBack = useCallback(async () => {
    const target = session?.historyBack.at(-1);
    if (!target || !activeNoteId || !session) return;
    await openNote(target.noteId, target.anchor, false);
    persistSession({ historyBack: session.historyBack.slice(0, -1), historyForward: [{ noteId: activeNoteId }, ...session.historyForward].slice(0, 100) });
  }, [session, activeNoteId, openNote, persistSession]);

  const goForward = useCallback(async () => {
    const target = session?.historyForward[0];
    if (!target || !activeNoteId || !session) return;
    await openNote(target.noteId, target.anchor, false);
    persistSession({ historyBack: [...session.historyBack, { noteId: activeNoteId }].slice(-100), historyForward: session.historyForward.slice(1) });
  }, [session, activeNoteId, openNote, persistSession]);

  useEffect(() => {
    const handler = (event: Event) => {
      const command = (event as CustomEvent<UiCommand>).detail;
      if (command === "source-to-pdf") void sourceToPdfAction();
      if (command === "focus-cycle") cycleFocus();
    };
    window.addEventListener("research-notes-command", handler);
    return () => window.removeEventListener("research-notes-command", handler);
  }, [sourceToPdfAction]);

  useEffect(() => {
    const keydown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && overlay) { event.preventDefault(); event.stopPropagation(); setOverlay(undefined); return; }
      if (event.key === "F6") { event.preventDefault(); event.stopPropagation(); cycleFocus(); return; }
      if (focusModeRef.current === "pdf" && event.ctrlKey && !event.altKey) {
        const zoomIn = event.code === "Equal" || event.code === "NumpadAdd" || event.key === "+";
        const zoomOut = event.code === "Minus" || event.code === "NumpadSubtract" || event.key === "-" || event.key === "_";
        if (zoomIn || zoomOut) { event.preventDefault(); event.stopPropagation(); window.dispatchEvent(new CustomEvent("research-notes-pdf-zoom", { detail: zoomIn ? 1 : -1 })); return; }
      }
      if (event.ctrlKey && !event.shiftKey && !event.altKey) {
        const panelByCode: Partial<Record<string, FocusMode>> = { Digit1: "app", Digit2: "editor", Digit3: "pdf" };
        const panel = panelByCode[event.code];
        if (panel) { event.preventDefault(); event.stopPropagation(); focusPanel(panel); return; }
        if (event.code === "Digit4") { event.preventDefault(); event.stopPropagation(); focusPanel("app"); setOverlay("shortcuts"); return; }
      }
      // Keep application shortcuts out of Vim's input stream while the editor
      // owns focus. Panel switching and Alt+F4 remain deliberate global keys.
      if (focusModeRef.current === "editor") return;
      if (!event.ctrlKey || !event.shiftKey || event.altKey) return;
      const command: Record<string, Overlay | "build"> = { p: "projects", n: "notes", f: "search", i: "add-issue", l: "insert-link", b: "build" };
      const selected = command[event.key.toLowerCase()];
      if (!selected) return;
      event.preventDefault();
      event.stopPropagation();
      if (selected === "build" && api && activeNoteId) void api.post("/api/editor/save-build", { noteId: activeNoteId }).catch((error) => setMessage(errorMessage(error)));
      else setOverlay(selected as Overlay);
    };
    window.addEventListener("keydown", keydown, true);
    return () => window.removeEventListener("keydown", keydown, true);
  }, [api, activeNoteId, overlay]);

  const splitRatio = session?.sourceRatio ?? 0.5;
  const sidebarWidth = session?.sidebarWidth ?? 280;
  const collapsed = session?.sidebarCollapsed ?? false;

  if (!api || !workspace || !session) return <div className="loading">Starting Math Research Notes…{message && <p>{message}</p>}</div>;

  return <div className="app" onFocusCapture={(event) => {
    const target = event.target as Node;
    if (sourceRef.current?.contains(target)) changeFocusMode("editor");
    else if (pdfPanelRef.current?.contains(target)) changeFocusMode("pdf");
    else changeFocusMode("app");
  }}>
    <header ref={appPanelRef} className="topbar" tabIndex={-1}>
      <button className="icon-button" onClick={() => persistSession({ sidebarCollapsed: !collapsed })} aria-label="Toggle sidebar">☰</button>
      <button disabled={!session.historyBack.length} onClick={() => void goBack()} title="Back">←</button>
      <button disabled={!session.historyForward.length} onClick={() => void goForward()} title="Forward">→</button>
      <div className="breadcrumbs">
        <button onClick={() => setOverlay("projects")}>{activeProject?.title ?? "Choose project"}</button><span>/</span>
        <button onClick={() => setOverlay("notes")}>{activeNote?.title ?? "Choose note"}</button>
      </div>
      <div className={`mode-indicator mode-${focusMode}`} title="Focus mode follows the active panel. Ctrl+1/2/3 switches panels; F6 cycles.">{focusMode === "editor" ? "VIM MODE" : focusMode === "pdf" ? "PDF MODE" : "APP MODE"}</div>
      <div className={`connection ${connected ? "online" : "offline"}`}>{connected ? "Connected" : "Disconnected"}</div>
      <button className="status-button" disabled={!status?.logTail} onClick={() => setOverlay("build-log")} title="View build log"><BuildBadge status={status} /></button>
      <button disabled={!activeNote} onClick={() => void api.post("/api/build", { noteId: activeNote!.id }).catch((error) => setMessage(errorMessage(error)))}>Build saved</button>
      <button disabled={!activeNote} onClick={() => void api.post("/api/editor/save-build", { noteId: activeNote!.id }).catch((error) => setMessage(errorMessage(error)))}>Save & build</button>
      <button disabled={!activeNote || !status?.hasPreview} onClick={() => void sourceToPdfAction()}>Source → PDF</button>
      <button disabled={!activeNote || !status?.hasPreview} onClick={() => void window.researchNotes.savePdf(activeNote!.id, activeNote!.title)}>Save PDF as…</button>
      <button onClick={() => setOverlay("shortcuts")} aria-label="Keyboard shortcuts" title="Keyboard shortcuts (Ctrl+4)">?</button>
      <button onClick={() => setOverlay("settings")} aria-label="Settings">⚙</button>
    </header>

    <main className="workspace">
      {!collapsed && <>
        <aside ref={sidebarRef} className="sidebar" style={{ width: sidebarWidth }} tabIndex={0}>
          <Sidebar project={activeProject} activeNoteId={activeNoteId} includeArchived={includeArchived} onToggleArchived={setIncludeArchived} onOpen={(id) => void openNote(id)}
            onCreateProject={() => setOverlay("create-project")} onCreateNote={() => activeProject && setOverlay("create-note")}
            onRefresh={() => void api.post<WorkspaceSnapshot>("/api/refresh").then(setWorkspace).catch((error) => setMessage(errorMessage(error)))}
            onPatchProject={(project, patch) => void patchProject(api, project, patch, setWorkspace, setMessage)} onPatchNote={(note, patch) => void patchNote(api, note, patch, setWorkspace, setMessage)}
            onDeleteProject={(project) => void deleteProject(project)} onDeleteNote={(note) => void deleteNote(note)} onOverlay={setOverlay} />
        </aside>
        <Splitter direction="vertical" onDelta={(delta) => persistSession({ sidebarWidth: clamp(sidebarWidth + delta, 190, 520) })} />
      </>}
      <section className="panels">
        <div className="source-panel" style={{ width: `${splitRatio * 100}%` }}><PanelTitle label="LaTeX — Neovim" /><TerminalPanel onReady={handleSourceReady} backgroundColor={terminalBackground} /></div>
        <Splitter direction="vertical" onDelta={(delta) => persistSession({ sourceRatio: clamp(splitRatio + delta / Math.max(1, window.innerWidth - sidebarWidth), 0.2, 0.8) })} />
        <div ref={pdfPanelRef} className="preview-panel" tabIndex={-1}><PanelTitle label="Compiled PDF" stale={status?.phase === "failed" || status?.phase === "stale"} />
          <PdfPanel api={api} noteId={activeNoteId} version={status?.previewVersion ?? 0} initialView={activeNoteId ? session.pdfByNote[activeNoteId] : undefined} jump={jump}
            onReady={(element) => { pdfRef.current = element; }} onNoteLink={(id, anchor) => void openNote(id, anchor)}
            onPdfPoint={(position) => { if (activeNoteId) void api.post("/api/synctex/pdf-to-source", { noteId: activeNoteId, ...position }).catch((error) => setMessage(errorMessage(error))); }}
            onViewChange={(value) => activeNoteId && persistSession({ pdfByNote: { ...session.pdfByNote, [activeNoteId]: value } })} />
        </div>
      </section>
    </main>

    {message && <div className="toast" role="alert" onClick={() => setMessage(undefined)}>{message}<span>×</span></div>}
    {overlay && <OverlayView kind={overlay} api={api} workspace={workspace} session={session} project={activeProject} note={activeNote} buildLog={status?.logTail} onClose={() => setOverlay(undefined)} onOpen={openNote}
      onSelectProject={(id) => { setActiveProjectId(id); setActiveNoteId(undefined); persistSession({ activeProjectId: id, activeNoteId: undefined }); setOverlay(undefined); }} onWorkspace={setWorkspace} onMessage={setMessage} onSourceToPdf={sourceToPdfAction} onCreatedNote={finishCreateNote} terminalBackground={terminalBackground} onTerminalBackground={setTerminalBackground} />}
  </div>;

  function cycleFocus() {
    const panels: Array<{ mode: FocusMode; element: HTMLElement | null | undefined }> = [
      { mode: "app", element: sidebarRef.current ?? appPanelRef.current },
      { mode: "editor", element: sourceRef.current },
      { mode: "pdf", element: pdfRef.current ?? pdfPanelRef.current }
    ].filter((item): item is { mode: FocusMode; element: HTMLElement } => Boolean(item.element));
    const index = panels.findIndex(({ element }) => element === document.activeElement || element.contains(document.activeElement));
    focusPanel(panels[(index + 1) % panels.length]!.mode);
  }

  function focusPanel(mode: FocusMode) {
    changeFocusMode(mode);
    if (mode === "editor") {
      if (sourceFocusRef.current) sourceFocusRef.current();
      else sourceRef.current?.focus();
      return;
    }
    const target = mode === "app" ? sidebarRef.current ?? appPanelRef.current : pdfRef.current ?? pdfPanelRef.current;
    target?.focus();
  }
}

function Sidebar({ project, activeNoteId, includeArchived, onToggleArchived, onOpen, onCreateProject, onCreateNote, onRefresh, onPatchProject, onPatchNote, onDeleteProject, onDeleteNote, onOverlay }: {
  project: ProjectSummary | undefined; activeNoteId: string | undefined; includeArchived: boolean; onToggleArchived(value: boolean): void; onOpen(id: string): void;
  onCreateProject(): void; onCreateNote(): void; onRefresh(): void; onPatchProject(project: ProjectSummary, patch: Partial<ProjectSummary>): void; onPatchNote(note: NoteSummary, patch: Partial<NoteSummary>): void;
  onDeleteProject(project: ProjectSummary): void; onDeleteNote(note: NoteSummary): void; onOverlay(value: Overlay): void;
}) {
  const notes = project?.notes.filter((note) => includeArchived || !note.archived) ?? [];
  return <>
    <div className="sidebar-actions"><button onClick={onCreateProject}>+ Project</button><button disabled={!project} onClick={onCreateNote}>+ Note</button><button onClick={onRefresh} title="Refresh external changes">↻</button></div>
    <div className="side-links"><button onClick={() => onOverlay("recent")}>◷ Recent notes</button><button onClick={() => onOverlay("search")}>⌕ Saved-file search</button><button onClick={() => onOverlay("issues")}>⚠ Issues</button><button onClick={() => onOverlay("links")}>↩ Backlinks</button><button onClick={() => onOverlay("recycle-bin")}>♻ Recycle bin</button></div>
    <h2>{project?.title ?? "No project"}{project && <><button className="inline-edit" title="Rename project" onClick={() => { const title = prompt("Project title", project.title); if (title) onPatchProject(project, { title }); }}>✎</button><button className="inline-delete" title="Move project to Recycle Bin" aria-label="Delete project" onClick={() => onDeleteProject(project)}>×</button></>}</h2>
    <div className="note-list">
      {notes.map((note) => <div className={`note-row ${note.id === activeNoteId ? "active" : ""}`} key={note.id}>
        <button className="note-open" onClick={() => onOpen(note.id)}><span>{note.pinned ? "◆ " : ""}{note.title}</span><CautionBadges note={note} /></button>
        <button className="row-action" title="Edit title and tags" onClick={() => { const title = prompt("Note title", note.title); if (!title) return; const tags = prompt("Comma-separated tags", note.tags.join(", ")); if (tags !== null) onPatchNote(note, { title, tags: tags.split(",").map((tag) => tag.trim()).filter(Boolean) }); }}>✎</button>
        <button className="row-action" title={note.pinned ? "Unpin" : "Pin"} onClick={() => onPatchNote(note, { pinned: !note.pinned })}>{note.pinned ? "◇" : "◆"}</button>
        <button className="row-action" title={note.archived ? "Restore" : "Archive"} onClick={() => onPatchNote(note, { archived: !note.archived })}>{note.archived ? "↥" : "⌑"}</button>
        <button className="row-action delete-action" title="Move note to Recycle Bin" aria-label={`Delete note ${note.title}`} onClick={() => onDeleteNote(note)}>×</button>
      </div>)}
      {!notes.length && <p className="muted">No notes yet.</p>}
    </div>
    <label className="archive-toggle"><input type="checkbox" checked={includeArchived} onChange={(event) => onToggleArchived(event.target.checked)} /> Show archived</label>
    <p className="saved-scope">Lists and search reflect saved source.</p>
  </>;
}

function OverlayView({ kind, api, workspace, session, project, note, buildLog, onClose, onOpen, onSelectProject, onWorkspace, onMessage, onSourceToPdf, onCreatedNote, terminalBackground, onTerminalBackground }: {
  kind: Exclude<Overlay, undefined>; api: ApiClient; workspace: WorkspaceSnapshot; session: SessionState; project: ProjectSummary | undefined; note: NoteSummary | undefined; buildLog: string | undefined; onClose(): void;
  onOpen(id: string, anchor?: string): Promise<void>; onSelectProject(id: string): void; onWorkspace(value: WorkspaceSnapshot): void; onMessage(value: string): void; onSourceToPdf(): Promise<void>; onCreatedNote(note: NoteSummary, snapshot: WorkspaceSnapshot): Promise<void>; terminalBackground: string; onTerminalBackground(value: string): void;
}) {
  if (kind === "projects") return <Picker title="Switch project" items={workspace.projects.map((item) => ({ id: item.id, title: item.title, detail: `${item.notes.length} notes` }))} onPick={(id) => { const first = workspace.projects.find((item) => item.id === id)?.notes.find((item) => !item.archived); if (first) void onOpen(first.id); else onSelectProject(id); }} onClose={onClose} />;
  if (kind === "notes") return <Picker title="Switch note" items={(project?.notes ?? []).filter((item) => !item.archived).map((item) => ({ id: item.id, title: item.title, detail: item.tags.join(", ") }))} onPick={(id) => void onOpen(id)} onClose={onClose} />;
  if (kind === "recent") { const all = workspace.projects.flatMap((item) => item.notes); return <Picker title="Recent notes" items={session.recentNoteIds.map((id) => all.find((item) => item.id === id)).filter((item): item is NoteSummary => Boolean(item)).map((item) => ({ id: item.id, title: item.title, detail: item.tags.join(", ") }))} onPick={(id) => void onOpen(id)} onClose={onClose} />; }
  if (kind === "search") return <SearchOverlay api={api} project={project} onOpen={onOpen} onClose={onClose} />;
  if (kind === "issues") return <IssueList api={api} onOpen={onOpen} onClose={onClose} />;
  if (kind === "links") return <BacklinkList api={api} note={note} onOpen={onOpen} onClose={onClose} />;
  if (kind === "add-issue") return <AddIssue api={api} note={note} onClose={onClose} onMessage={onMessage} />;
  if (kind === "insert-link") return <InsertLink api={api} workspace={workspace} note={note} onClose={onClose} onMessage={onMessage} />;
  if (kind === "settings") return <Settings api={api} terminalBackground={terminalBackground} onTerminalBackground={onTerminalBackground} onClose={onClose} onMessage={onMessage} />;
  if (kind === "recycle-bin") return <RecycleBin api={api} onClose={onClose} onWorkspace={onWorkspace} onMessage={onMessage} />;
  if (kind === "create-project") return <CreateProject api={api} onClose={onClose} onWorkspace={onWorkspace} onSelectProject={onSelectProject} onMessage={onMessage} />;
  if (kind === "create-note") return <CreateNote api={api} project={project} onClose={onClose} onCreated={onCreatedNote} onMessage={onMessage} />;
  if (kind === "shortcuts") return <Keybindings onClose={onClose} />;
  if (kind === "build-log") return <BuildLog log={buildLog} onClose={onClose} />;
  void onWorkspace; void onSourceToPdf;
  return null;
}

function Picker({ title, items, onPick, onClose }: { title: string; items: Array<{ id: string; title: string; detail?: string }>; onPick(id: string): void; onClose(): void }) {
  const [query, setQuery] = useState("");
  const filtered = items.filter((item) => `${item.title} ${item.detail ?? ""}`.toLowerCase().includes(query.toLowerCase()));
  return <Modal title={title} onClose={onClose}><input autoFocus value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Type to filter" />
    <div className="picker-list">{filtered.map((item) => <button key={item.id} onClick={() => onPick(item.id)}><strong>{item.title}</strong><span>{item.detail}</span></button>)}</div></Modal>;
}

function CreateProject({ api, onClose, onWorkspace, onSelectProject, onMessage }: { api: ApiClient; onClose(): void; onWorkspace(value: WorkspaceSnapshot): void; onSelectProject(id: string): void; onMessage(value: string): void }) {
  const [title, setTitle] = useState("");
  const [saving, setSaving] = useState(false);
  const submit = async () => {
    const cleanTitle = title.trim();
    if (!cleanTitle || saving) return;
    setSaving(true);
    try {
      const project = await api.post<ProjectSummary>("/api/projects", { title: cleanTitle });
      onWorkspace(await api.workspace());
      onSelectProject(project.id);
      onClose();
      onMessage("Project created. Add a note to get started.");
    } catch (error) {
      onMessage(errorMessage(error));
    } finally {
      setSaving(false);
    }
  };
  return <Modal title="New project" onClose={onClose}>
    <label>Project title<input autoFocus value={title} onChange={(event) => setTitle(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter") void submit(); }} /></label>
    <div className="dialog-actions"><button onClick={onClose}>Cancel</button><button className="primary" disabled={!title.trim() || saving} onClick={() => void submit()}>{saving ? "Creating…" : "Create project"}</button></div>
  </Modal>;
}

function CreateNote({ api, project, onClose, onCreated, onMessage }: { api: ApiClient; project: ProjectSummary | undefined; onClose(): void; onCreated(note: NoteSummary, snapshot: WorkspaceSnapshot): Promise<void>; onMessage(value: string): void }) {
  const [title, setTitle] = useState("");
  const [overview, setOverview] = useState(false);
  const [saving, setSaving] = useState(false);
  const submit = async () => {
    const cleanTitle = title.trim();
    if (!project || !cleanTitle || saving) return;
    setSaving(true);
    try {
      const note = await api.post<NoteSummary>("/api/notes", { projectId: project.id, title: cleanTitle, overview });
      const snapshot = await api.workspace();
      await onCreated(note, snapshot);
    } catch (error) {
      onMessage(errorMessage(error));
    } finally {
      setSaving(false);
    }
  };
  return <Modal title="New note" onClose={onClose}>
    <label>Note title<input autoFocus value={title} onChange={(event) => setTitle(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter") void submit(); }} /></label>
    <label><input type="checkbox" checked={overview} onChange={(event) => setOverview(event.target.checked)} /> Use the project-overview template</label>
    <div className="dialog-actions"><button onClick={onClose}>Cancel</button><button className="primary" disabled={!project || !title.trim() || saving} onClick={() => void submit()}>{saving ? "Creating…" : "Create note"}</button></div>
  </Modal>;
}

function Keybindings({ onClose }: { onClose(): void }) {
  return <Modal title="Keyboard shortcuts" onClose={onClose} wide>
    <h3>Panels and modes</h3>
    <table className="shortcut-table"><tbody>
      <tr><th>App / sidebar mode</th><td><kbd>Ctrl+1</kbd></td></tr>
      <tr><th>Editor / Vim mode</th><td><kbd>Ctrl+2</kbd></td></tr>
      <tr><th>PDF mode</th><td><kbd>Ctrl+3</kbd></td></tr>
      <tr><th>Show this list</th><td><kbd>Ctrl+4</kbd> or <kbd>?</kbd> button</td></tr>
      <tr><th>Cycle panels</th><td><kbd>F6</kbd></td></tr>
      <tr><th>Zoom PDF in / out</th><td><kbd>Ctrl++</kbd> / <kbd>Ctrl+-</kbd> in PDF mode</td></tr>
      <tr><th>Quit with unsaved-buffer check</th><td><kbd>Alt+F4</kbd></td></tr>
    </tbody></table>
    <h3>App actions</h3>
    <table className="shortcut-table"><tbody>
      <tr><th>Switch project / note</th><td><kbd>Ctrl+Shift+P</kbd> / <kbd>Ctrl+Shift+N</kbd></td></tr>
      <tr><th>Saved-file search</th><td><kbd>Ctrl+Shift+F</kbd></td></tr>
      <tr><th>Add issue / insert note link</th><td><kbd>Ctrl+Shift+I</kbd> / <kbd>Ctrl+Shift+L</kbd></td></tr>
      <tr><th>Save and build</th><td><kbd>Ctrl+Shift+B</kbd></td></tr>
    </tbody></table>
    <h3>Neovim (LazyVim mappings)</h3>
    <table className="shortcut-table"><tbody>
      <tr><th>Mark selected lines incorrect</th><td><kbd>&lt;leader&gt;ii</kbd></td></tr>
      <tr><th>Insert figure (your LazyVim mapping)</th><td><kbd>&lt;leader&gt;if</kbd></td></tr>
    </tbody></table>
    <p className="muted">App action shortcuts pass through to Vim while the editor has focus. Panel switching and Alt+F4 work in every mode. Configure <kbd>&lt;leader&gt;ii</kbd> in LazyVim; <kbd>&lt;leader&gt;if</kbd> remains your insert-figure mapping.</p>
  </Modal>;
}

function BuildLog({ log, onClose }: { log: string | undefined; onClose(): void }) {
  return <Modal title="Build log" onClose={onClose} wide>
    <p className="muted">This output explains why the current note did not produce a preview.</p>
    <pre className="build-log">{log || "No build output is available yet."}</pre>
  </Modal>;
}

function SearchOverlay({ api, project, onOpen, onClose }: { api: ApiClient; project: ProjectSummary | undefined; onOpen(id: string): Promise<void>; onClose(): void }) {
  const [query, setQuery] = useState(""); const [hits, setHits] = useState<SearchHit[]>([]); const [all, setAll] = useState(false); const [issues, setIssues] = useState(""); const [archived, setArchived] = useState(false);
  useEffect(() => { const timer = setTimeout(() => void api.get<SearchHit[]>(`/api/search?q=${encodeURIComponent(query)}${!all && project ? `&projectId=${project.id}` : ""}&archived=${archived}${issues ? `&issues=${issues}` : ""}`).then(setHits), 120); return () => clearTimeout(timer); }, [query, all, project, issues, archived]);
  return <Modal title="Saved-file search" onClose={onClose} wide><input autoFocus value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search saved LaTeX, titles, tags, and issue explanations" />
    <div className="filter-row"><label><input type="checkbox" checked={all} onChange={(event) => setAll(event.target.checked)} /> All projects</label><label><input type="checkbox" checked={archived} onChange={(event) => setArchived(event.target.checked)} /> Archived</label><select value={issues} onChange={(event) => setIssues(event.target.value)}><option value="">Any caution state</option><option value="open">Open issues</option><option value="retained">Retained cautions</option></select></div>
    <div className="picker-list search-results">{hits.map((hit, index) => <button key={`${hit.file}:${hit.line}:${index}`} onClick={() => void onOpen(hit.noteId).then(() => api.post("/api/editor/open", { noteId: hit.noteId, line: hit.line }))}><strong>{hit.title} · {hit.matchKind}</strong><span>{hit.text}</span></button>)}</div></Modal>;
}

function IssueList({ api, onOpen, onClose }: { api: ApiClient; onOpen(id: string, anchor?: string): Promise<void>; onClose(): void }) {
  const [items, setItems] = useState<Array<{ id: string; target: string; kind: string; found: string; state: string; explanation: string; noteId: string; noteTitle: string; stale: boolean }>>([]);
  useEffect(() => { void api.get<typeof items>("/api/issues").then(setItems); }, []);
  return <Modal title="Issues" onClose={onClose} wide><div className="picker-list">{items.map((item) => <button key={`${item.noteId}:${item.id}`} onClick={() => void onOpen(item.noteId, item.target)}><strong>{item.noteTitle} · {item.kind} · {item.state}{item.stale ? " · stale scan" : ""}</strong><span>{item.found}: {item.explanation}</span></button>)}</div></Modal>;
}

function BacklinkList({ api, note, onOpen, onClose }: { api: ApiClient; note: NoteSummary | undefined; onOpen(id: string): Promise<void>; onClose(): void }) {
  const [items, setItems] = useState<Array<{ sourceNoteId: string; sourceTitle: string; label: string; location: { line: number } }>>([]);
  useEffect(() => { if (note) void api.get<typeof items>(`/api/backlinks?noteId=${encodeURIComponent(note.id)}`).then(setItems); }, [note]);
  return <Modal title={`Backlinks${note ? ` to ${note.title}` : ""}`} onClose={onClose}><div className="picker-list">{items.map((item, index) => <button key={`${item.sourceNoteId}:${index}`} onClick={() => void onOpen(item.sourceNoteId)}><strong>{item.sourceTitle}</strong><span>line {item.location.line}: {item.label}</span></button>)}{!items.length && <p className="muted">No saved backlinks.</p>}</div></Modal>;
}

function AddIssue({ api, note, onClose, onMessage }: { api: ApiClient; note: NoteSummary | undefined; onClose(): void; onMessage(value: string): void }) {
  const [kind, setKind] = useState<IssueKind>("needs-checking"); const [explanation, setExplanation] = useState("");
  const submit = async () => { if (!note || !explanation.trim()) return; try { const context = await api.get<{ buffer: number; changedtick: number }>("/api/editor/context"); await api.post("/api/editor/insert-issue", { noteId: note.id, kind, explanation, ...context }); onClose(); } catch (error) { onMessage(errorMessage(error)); } };
  return <Modal title="Add issue at cursor" onClose={onClose}><label>Kind<select value={kind} onChange={(event) => setKind(event.target.value as IssueKind)}><option value="needs-checking">Needs checking</option><option value="gap">Gap</option><option value="false-statement">False statement</option></select></label><label>Explanation<textarea autoFocus rows={5} value={explanation} onChange={(event) => setExplanation(event.target.value)} /></label><div className="dialog-actions"><button onClick={onClose}>Cancel</button><button className="primary" onClick={() => void submit()}>Insert</button></div></Modal>;
}

function InsertLink({ api, workspace, note, onClose, onMessage }: { api: ApiClient; workspace: WorkspaceSnapshot; note: NoteSummary | undefined; onClose(): void; onMessage(value: string): void }) {
  const notes = workspace.projects.flatMap((project) => project.notes.filter((item) => !item.archived)); const [target, setTarget] = useState(notes[0]?.id ?? ""); const targetNote = notes.find((item) => item.id === target); const [anchor, setAnchor] = useState("note-root"); const [label, setLabel] = useState("");
  useEffect(() => setAnchor("note-root"), [target]);
  const submit = async () => { if (!note || !target || !label.trim()) return; try { const context = await api.get<{ buffer: number; changedtick: number }>("/api/editor/context"); await api.post("/api/editor/insert-link", { noteId: note.id, targetNoteId: target, anchor, label, ...context }); onClose(); } catch (error) { onMessage(errorMessage(error)); } };
  return <Modal title="Insert note link" onClose={onClose}><label>Destination<select value={target} onChange={(event) => setTarget(event.target.value)}>{notes.map((item) => <option key={item.id} value={item.id}>{item.title}</option>)}</select></label><label>Anchor<select value={anchor} onChange={(event) => setAnchor(event.target.value)}><option value="note-root">Beginning of note</option>{targetNote?.scan.anchors.map((item) => <option key={item.id} value={item.id}>{item.id}</option>)}</select></label><label>Link text<input autoFocus value={label} onChange={(event) => setLabel(event.target.value)} /></label><div className="dialog-actions"><button onClick={onClose}>Cancel</button><button className="primary" onClick={() => void submit()}>Insert</button></div></Modal>;
}

function RecycleBin({ api, onClose, onWorkspace, onMessage }: { api: ApiClient; onClose(): void; onWorkspace(value: WorkspaceSnapshot): void; onMessage(value: string): void }) {
  const [items, setItems] = useState<RecycleItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string>();
  const refresh = useCallback(async () => {
    setLoading(true);
    try { setItems(await api.get<RecycleItem[]>("/api/recycle-bin")); setError(undefined); }
    catch (reason) { setError(errorMessage(reason)); }
    finally { setLoading(false); }
  }, [api]);
  useEffect(() => { void refresh(); }, [refresh]);
  const restore = async (item: RecycleItem) => {
    try {
      const snapshot = await api.post<WorkspaceSnapshot>("/api/recycle-bin/restore", { id: item.id });
      onWorkspace(snapshot);
      onMessage(`Restored ${item.kind} “${item.title}”.`);
      await refresh();
    } catch (reason) { setError(errorMessage(reason)); }
  };
  return <Modal title="Recycle bin" onClose={onClose} wide><p className="muted">Deleted notes and projects stay in the workspace’s .recycle-bin folder until restored or removed manually.</p>{loading && <p>Loading…</p>}{error && <p className="panel-error inline-error">{error}</p>}<div className="picker-list">{items.map((item) => <div className="recycle-row" key={item.id}><div><strong>{item.title}</strong><span>{item.kind === "note" ? `Note in ${item.projectTitle ?? "project"}` : "Project"} · deleted ${new Date(item.deletedAt).toLocaleString()}</span></div><button onClick={() => void restore(item)}>Restore</button></div>)}{!loading && !error && !items.length && <p className="muted">The Recycle Bin is empty.</p>}</div></Modal>;
}

function Settings({ api, terminalBackground, onTerminalBackground, onClose, onMessage }: { api: ApiClient; terminalBackground: string; onTerminalBackground(value: string): void; onClose(): void; onMessage(value: string): void }) {
  const [distribution, setDistribution] = useState(""); const [workspaceRoot, setWorkspaceRoot] = useState(""); const [background, setBackground] = useState(terminalBackground);
  useEffect(() => { void window.researchNotes.getSettings().then((value) => { setDistribution(value.distribution); setWorkspaceRoot(value.workspaceRoot); setBackground(value.terminalBackground); }); }, []);
  const validBackground = /^#[0-9a-fA-F]{6}$/.test(background);
  const save = async () => { if (!validBackground) return; await window.researchNotes.setSettings({ distribution, workspaceRoot, terminalBackground: background }); onTerminalBackground(background); onMessage("Settings saved. Terminal background applies immediately; WSL settings take effect after restart."); onClose(); };
  return <Modal title="Settings" onClose={onClose}><label>Distribution (blank = default)<input value={distribution} onChange={(event) => setDistribution(event.target.value)} /></label><label>Linux workspace root<input value={workspaceRoot} onChange={(event) => setWorkspaceRoot(event.target.value)} placeholder="$HOME/research when blank" /></label><label>Neovim background (hex)<input value={background} onChange={(event) => setBackground(event.target.value)} placeholder="#222436" spellCheck={false} /></label>{!validBackground && <p className="muted">Enter a six-digit hex color such as #222436.</p>}<button onClick={() => void api.post("/api/build/clear", {}).then(() => onMessage("Generated PDFs, SyncTeX, and build logs were cleared. Source files and figures were untouched."))}>Clear generated files</button><div className="dialog-actions"><button onClick={onClose}>Cancel</button><button className="primary" disabled={!validBackground} onClick={() => void save()}>Save</button></div></Modal>;
}
function Modal({ title, children, onClose, wide = false }: { title: string; children: React.ReactNode; onClose(): void; wide?: boolean }) {
  const sectionRef = useRef<HTMLElement>(null);
  const previousFocusRef = useRef<HTMLElement | null>(document.activeElement instanceof HTMLElement ? document.activeElement : null);
  useEffect(() => {
    const section = sectionRef.current;
    if (section && !section.contains(document.activeElement)) section.focus();
    return () => { if (previousFocusRef.current?.isConnected) previousFocusRef.current.focus(); };
  }, []);
  return <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}><section ref={sectionRef} tabIndex={-1} className={`modal ${wide ? "wide" : ""}`} role="dialog" aria-modal="true"><header><h2>{title}</h2><button onClick={onClose}>×</button></header>{children}</section></div>;
}

function Splitter({ direction, onDelta }: { direction: "vertical"; onDelta(delta: number): void }) {
  const start = (event: React.PointerEvent) => { const origin = event.clientX; const move = (next: PointerEvent) => onDelta(next.clientX - origin); const end = () => { window.removeEventListener("pointermove", move); window.removeEventListener("pointerup", end); }; window.addEventListener("pointermove", move); window.addEventListener("pointerup", end); };
  return <div className={`splitter ${direction}`} onPointerDown={start} />;
}

function PanelTitle({ label, stale }: { label: string; stale?: boolean }) { return <div className="panel-title">{label}{stale && <span>showing older preview</span>}</div>; }
function BuildBadge({ status }: { status: BuildStatus | undefined }) { return <div className={`build-badge ${status?.phase ?? "idle"}`} title={status?.message}>{status?.message ?? "Not built"}</div>; }
function CautionBadges({ note }: { note: NoteSummary }) { const entries = [["false-statement", "False", note.cautionCounts["false-statement"]], ["gap", "Gap", note.cautionCounts.gap], ["needs-checking", "Check", note.cautionCounts["needs-checking"]], ["resolved", "Retained", note.cautionCounts.resolved]] as const; return <span className="badges">{entries.filter(([, , count]) => count).map(([kind, label, count]) => <span className={kind} key={kind}>{label} {count}</span>)}{!note.scan.complete && <span className="stale">Scan stale</span>}</span>; }

async function patchProject(api: ApiClient, project: ProjectSummary, patch: Partial<ProjectSummary>, setWorkspace: (value: WorkspaceSnapshot) => void, setMessage: (value: string) => void) { try { await api.patch("/api/project", { id: project.id, revision: project.revision, ...patch }); setWorkspace(await api.workspace()); } catch (error) { setMessage(errorMessage(error)); } }
async function patchNote(api: ApiClient, note: NoteSummary, patch: Partial<NoteSummary>, setWorkspace: (value: WorkspaceSnapshot) => void, setMessage: (value: string) => void) { try { await api.patch("/api/note", { id: note.id, revision: note.revision, ...patch }); setWorkspace(await api.workspace()); } catch (error) { setMessage(errorMessage(error)); } }
function errorMessage(error: unknown): string { return error instanceof Error ? error.message : String(error); }
function clamp(value: number, min: number, max: number): number { return Math.max(min, Math.min(max, value)); }
