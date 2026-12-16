import type { IssueKind, NoteSummary } from "@research-notes/shared";
import path from "node:path";
import { exists, HttpError, uniqueId } from "./util.js";

export type NvimClient = {
  request(method: string, args: unknown[]): Promise<unknown>;
  command(command: string): Promise<void>;
  call(name: string, args: unknown[]): Promise<unknown>;
  quit(): void;
};

export interface EditorContext {
  buffer: number;
  file: string;
  row: number;
  column: number;
  changedtick: number;
  modified: boolean;
}

export class EditorBridge {
  private client: NvimClient | undefined;

  constructor(private readonly socket: string, private readonly attachClient?: () => Promise<NvimClient>) {}

  async connect(): Promise<void> {
    if (this.client) return;
    if (this.attachClient) {
      this.client = await this.attachClient();
      return;
    }
    for (let attempt = 0; attempt < 50 && !(await exists(this.socket)); attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    if (!(await exists(this.socket))) throw new HttpError(503, "Neovim is not running yet.");
    const { attach } = await import("neovim");
    this.client = attach({ socket: this.socket }) as unknown as NvimClient;
    await this.client.request("nvim_get_mode", []);
  }

  disconnect(): void {
    this.client?.quit();
    this.client = undefined;
  }

  async context(): Promise<EditorContext> {
    const nvim = await this.nvim();
    const buffer = Number(await nvim.request("nvim_get_current_buf", []));
    const cursor = await nvim.request("nvim_win_get_cursor", [0]) as [number, number];
    return {
      buffer,
      file: String(await nvim.request("nvim_buf_get_name", [buffer])),
      row: cursor[0],
      column: cursor[1],
      changedtick: Number(await nvim.request("nvim_buf_get_changedtick", [buffer])),
      modified: Boolean(await nvim.request("nvim_get_option_value", ["modified", { buf: buffer }]))
    };
  }

  async open(note: NoteSummary, options: { anchor?: string; line?: number; column?: number } = {}): Promise<void> {
    const nvim = await this.nvim();
    const file = path.join(note.directory, "main.tex");
    await nvim.command(`edit ${await fnameescape(nvim, file)}`);
    let line = options.line ?? 1;
    if (options.anchor && options.anchor !== "note-root") {
      line = note.scan.anchors.find((anchor) => anchor.id === options.anchor)?.location.line ?? line;
    }
    await nvim.request("nvim_win_set_cursor", [0, [line, Math.max(0, (options.column ?? 1) - 1)]]);
    await nvim.command("normal! zz");
  }

  async save(): Promise<void> {
    const nvim = await this.nvim();
    await nvim.command("write");
  }

  async saveAll(): Promise<void> {
    const nvim = await this.nvim();
    await nvim.command("wall");
  }

  async closeBuffersUnder(directory: string): Promise<void> {
    if (!this.attachClient && !(await exists(this.socket))) {
      this.client = undefined;
      return;
    }
    const nvim = await this.nvim();
    const root = path.resolve(directory);
    const buffers = await nvim.request("nvim_list_bufs", []) as number[];
    const matches: number[] = [];
    const dirty: string[] = [];
    for (const buffer of buffers) {
      const file = String(await nvim.request("nvim_buf_get_name", [buffer]));
      if (!file) continue;
      const resolved = path.resolve(file);
      const relative = path.relative(root, resolved);
      if (relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) continue;
      matches.push(buffer);
      const loaded = Boolean(await nvim.request("nvim_buf_is_loaded", [buffer]));
      const modified = loaded && Boolean(await nvim.request("nvim_get_option_value", ["modified", { buf: buffer }]));
      if (modified) dirty.push(file);
    }
    if (dirty.length) throw new HttpError(409, `Cannot move this item to the Recycle Bin while Neovim has unsaved changes:
${dirty.join("\n")}`);
    for (const buffer of matches) await nvim.request("nvim_buf_delete", [buffer, { force: false }]);
  }

  async insertIssue(note: NoteSummary, kind: IssueKind, explanation: string, expected?: Pick<EditorContext, "buffer" | "changedtick">): Promise<{ issueId: string; anchorId: string }> {
    const context = await this.assertActiveNote(note, expected);
    const nvim = await this.nvim();
    const anchorId = uniqueId("arg");
    const issueId = uniqueId("issue");
    const date = new Date().toISOString().slice(0, 10);
    const lines = [
      `\\researchanchor{${anchorId}}`,
      "",
      "\\researchissue[",
      `  id=${issueId},`,
      `  target=${anchorId},`,
      `  kind=${kind},`,
      `  found=${date},`,
      "  state=open",
      `]{${escapeTexArgument(explanation)}}`,
      ""
    ];
    await nvim.request("nvim_buf_set_lines", [context.buffer, context.row - 1, context.row - 1, false, lines]);
    await nvim.request("nvim_win_set_cursor", [0, [context.row + lines.length - 1, 0]]);
    return { issueId, anchorId };
  }

  async insertLink(note: NoteSummary, targetNoteId: string, anchor: string, label: string, expected?: Pick<EditorContext, "buffer" | "changedtick">): Promise<void> {
    const context = await this.assertActiveNote(note, expected);
    const nvim = await this.nvim();
    const rows = await nvim.request("nvim_buf_get_lines", [context.buffer, context.row - 1, context.row, false]) as string[];
    const line = rows[0] ?? "";
    const insertion = `\\notelink{${targetNoteId}}{${anchor}}{${escapeTexArgument(label)}}`;
    const next = `${line.slice(0, context.column)}${insertion}${line.slice(context.column)}`;
    await nvim.request("nvim_buf_set_lines", [context.buffer, context.row - 1, context.row, false, [next]]);
    await nvim.request("nvim_win_set_cursor", [0, [context.row, context.column + insertion.length]]);
  }

  async dirtyFiles(): Promise<string[]> {
    const nvim = await this.nvim();
    const buffers = await nvim.request("nvim_list_bufs", []) as number[];
    const result: string[] = [];
    for (const buffer of buffers) {
      const loaded = Boolean(await nvim.request("nvim_buf_is_loaded", [buffer]));
      const modified = loaded && Boolean(await nvim.request("nvim_get_option_value", ["modified", { buf: buffer }]));
      if (modified) result.push(String(await nvim.request("nvim_buf_get_name", [buffer])));
    }
    return result;
  }

  async replaceMetadataBufferIfOpen(file: string, content: string): Promise<boolean> {
    if (!this.client && !(await exists(this.socket))) return false;
    const nvim = await this.nvim();
    const buffers = await nvim.request("nvim_list_bufs", []) as number[];
    for (const buffer of buffers) {
      const name = String(await nvim.request("nvim_buf_get_name", [buffer]));
      if (path.resolve(name) !== path.resolve(file)) continue;
      if (Boolean(await nvim.request("nvim_get_option_value", ["modified", { buf: buffer }]))) {
        throw new HttpError(409, "The metadata file has unsaved Neovim changes.");
      }
      const lines = content.replace(/\n$/, "").split("\n");
      await nvim.request("nvim_buf_set_lines", [buffer, 0, -1, false, lines]);
      await nvim.request("nvim_exec_lua", ["return vim.api.nvim_buf_call(..., function() vim.cmd('silent write') end)", [buffer]]);
      return true;
    }
    return false;
  }

  async showDiagnostics(lines: string[]): Promise<void> {
    const nvim = await this.nvim();
    const items = lines.flatMap((line) => {
      const match = /^(.*?):(\d+):(?:(\d+):)?\s*(.*)$/.exec(line);
      return match ? [{ filename: match[1], lnum: Number(match[2]), col: Number(match[3] ?? 1), text: match[4], type: "E" }] : [];
    });
    await nvim.call("setqflist", [items, "r"]);
    await nvim.command("copen");
  }

  private async assertActiveNote(note: NoteSummary, expected?: Pick<EditorContext, "buffer" | "changedtick">): Promise<EditorContext> {
    const context = await this.context();
    if (path.resolve(context.file) !== path.resolve(note.directory, "main.tex")) throw new HttpError(409, "The active buffer is no longer the original note.");
    if (expected && (context.buffer !== expected.buffer || context.changedtick !== expected.changedtick)) throw new HttpError(409, "The buffer changed before the insertion could be applied.");
    return context;
  }

  private async nvim(): Promise<NvimClient> {
    await this.connect();
    return this.client!;
  }
}

async function fnameescape(nvim: NvimClient, file: string): Promise<string> {
  return String(await nvim.call("fnameescape", [file]));
}

function escapeTexArgument(value: string): string {
  return value.replace(/([%#&_{}])/g, "\\$1");
}
