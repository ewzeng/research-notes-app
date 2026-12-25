export type IssueKind = "needs-checking" | "gap" | "false-statement";
export type IssueState = "open" | "resolved";

export interface WorkspaceConfig {
  schema_version: 1;
  id: string;
  title: string;
  projects: string[];
}

export interface ProjectMetadata {
  schema_version: 1;
  id: string;
  title: string;
  compiler?: { engine?: "pdflatex" | "xelatex" | "lualatex" };
}

export interface NoteMetadata {
  schema_version: 1;
  id: string;
  title: string;
  tags: string[];
  pinned: boolean;
  archived: boolean;
}

export interface Revisioned<T> {
  value: T;
  revision: string;
}

export interface SourceLocation {
  file: string;
  line: number;
  column: number;
}

export interface AnchorRecord {
  id: string;
  location: SourceLocation;
}

export interface IssueRecord {
  id: string;
  target: string;
  kind: IssueKind;
  found: string;
  state: IssueState;
  explanation: string;
  location: SourceLocation;
  resolution?: string;
}

export interface LinkRecord {
  noteId: string;
  anchor: string;
  label: string;
  location: SourceLocation;
}

export interface ScanResult {
  complete: boolean;
  diagnostics: string[];
  anchors: AnchorRecord[];
  issues: IssueRecord[];
  links: LinkRecord[];
}

export interface NoteSummary extends NoteMetadata {
  projectId: string;
  directory: string;
  revision: string;
  scan: ScanResult;
  cautionCounts: Record<IssueKind | "resolved", number>;
}

export interface ProjectSummary extends ProjectMetadata {
  directory: string;
  revision: string;
  notes: NoteSummary[];
}

export interface WorkspaceSnapshot {
  workspace: Revisioned<WorkspaceConfig>;
  projects: ProjectSummary[];
  diagnostics: string[];
  scannedAt: string;
}

export type BuildPhase = "idle" | "queued" | "building" | "success" | "failed" | "stale";

export interface BuildStatus {
  noteId: string;
  buildId?: string;
  phase: BuildPhase;
  message: string;
  startedAt?: string;
  finishedAt?: string;
  sourceHash?: string;
  logTail?: string;
  hasPreview: boolean;
  previewVersion: number;
}

export interface SearchHit {
  noteId: string;
  projectId: string;
  title: string;
  file: string;
  line: number;
  text: string;
  matchKind: "source" | "title" | "tag" | "issue";
}

export interface SessionState {
  activeProjectId?: string;
  activeNoteId?: string;
  recentNoteIds: string[];
  historyBack: Array<{ noteId: string; anchor?: string }>;
  historyForward: Array<{ noteId: string; anchor?: string }>;
  sidebarWidth: number;
  sourceRatio: number;
  sidebarCollapsed: boolean;
  pdfByNote: Record<string, { page: number; offset: number; left?: number; zoom: string }>;
}

export type UiCommand =
  | "switch-project"
  | "switch-note"
  | "search"
  | "insert-link"
  | "add-issue"
  | "source-to-pdf"
  | "focus-cycle";

export type ServiceEvent =
  | { type: "workspace"; snapshot: WorkspaceSnapshot }
  | { type: "build"; status: BuildStatus }
  | { type: "ui-command"; command: UiCommand }
  | { type: "editor"; event: "saved" | "entered" | "dirty"; noteId?: string }
  | { type: "diagnostic"; level: "info" | "error"; message: string };
