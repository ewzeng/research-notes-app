import type { SessionState } from "@research-notes/shared";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { atomicWrite, exists } from "./util.js";

export const DEFAULT_SESSION: SessionState = {
  recentNoteIds: [],
  historyBack: [],
  historyForward: [],
  sidebarWidth: 280,
  sourceRatio: 0.5,
  sidebarCollapsed: false,
  pdfByNote: {}
};

export class SessionStore {
  private value: SessionState = structuredClone(DEFAULT_SESSION);
  private timer: NodeJS.Timeout | undefined;
  private readonly file: string;

  constructor(stateRoot: string, workspaceId: string) {
    this.file = path.join(stateRoot, `${workspaceId}.json`);
  }

  async load(): Promise<SessionState> {
    if (await exists(this.file)) {
      try {
        this.value = { ...structuredClone(DEFAULT_SESSION), ...JSON.parse(await readFile(this.file, "utf8")) as SessionState };
      } catch {
        // A corrupt view-state file is disposable; sources and metadata are untouched.
      }
    }
    return this.value;
  }

  get(): SessionState { return this.value; }

  update(patch: Partial<SessionState>): SessionState {
    this.value = { ...this.value, ...patch };
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.flush(), 250);
    return this.value;
  }

  async flush(): Promise<void> {
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    await atomicWrite(this.file, `${JSON.stringify(this.value, null, 2)}\n`);
  }
}
