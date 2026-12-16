import path from "node:path";
import { describe, expect, it } from "vitest";
import { EditorBridge, type NvimClient } from "../src/editor.js";
import type { NoteSummary } from "@research-notes/shared";

class FakeNvim implements NvimClient {
  lines = ["before", "after"];
  cursor: [number, number] = [2, 0];
  tick = 7;
  commands: string[] = [];
  constructor(readonly file: string) {}
  async request(method: string, args: unknown[]): Promise<unknown> {
    if (method === "nvim_get_current_buf") return 3;
    if (method === "nvim_win_get_cursor") return this.cursor;
    if (method === "nvim_buf_get_name") return this.file;
    if (method === "nvim_buf_get_changedtick") return this.tick;
    if (method === "nvim_get_option_value") return true;
    if (method === "nvim_buf_get_lines") return [this.lines[(args[1] as number)] ?? ""];
    if (method === "nvim_buf_set_lines") { this.lines.splice(args[1] as number, (args[2] as number) - (args[1] as number), ...(args[4] as string[])); this.tick += 1; return null; }
    if (method === "nvim_win_set_cursor") { this.cursor = args[1] as [number, number]; return null; }
    return null;
  }
  async command(command: string) { this.commands.push(command); }
  async call(_name: string, args: unknown[]) { return args[0]; }
  quit() {}
}

function note(directory: string): NoteSummary {
  return { schema_version: 1, id: "n-one", title: "One", tags: [], pinned: false, archived: false, projectId: "p-one", directory, revision: "1", scan: { complete: true, diagnostics: [], anchors: [], issues: [], links: [] }, cautionCounts: { "needs-checking": 0, gap: 0, "false-statement": 0, resolved: 0 } };
}

describe("EditorBridge", () => {
  it("applies issue insertion in one undoable buffer edit at the original cursor", async () => {
    const directory = "/workspace/project/notes/one";
    const fake = new FakeNvim(path.join(directory, "main.tex"));
    const bridge = new EditorBridge("unused", async () => fake);
    await bridge.insertIssue(note(directory), "gap", "No uniform bound.", { buffer: 3, changedtick: 7 });
    expect(fake.lines.join("\n")).toContain("kind=gap");
    expect(fake.lines.join("\n")).toContain("No uniform bound.");
    expect(fake.lines[0]).toBe("before");
    expect(fake.tick).toBe(8);
  });

  it("refuses insertion after the buffer revision changed", async () => {
    const directory = "/workspace/project/notes/one";
    const fake = new FakeNvim(path.join(directory, "main.tex"));
    const bridge = new EditorBridge("unused", async () => fake);
    await expect(bridge.insertLink(note(directory), "n-two", "note-root", "other", { buffer: 3, changedtick: 6 })).rejects.toMatchObject({ status: 409 });
    expect(fake.lines).toEqual(["before", "after"]);
  });

  it("refuses to target a different active note", async () => {
    const bridge = new EditorBridge("unused", async () => new FakeNvim("/elsewhere/main.tex"));
    await expect(bridge.insertIssue(note("/workspace/project/notes/one"), "gap", "x")).rejects.toMatchObject({ status: 409 });
  });
});
