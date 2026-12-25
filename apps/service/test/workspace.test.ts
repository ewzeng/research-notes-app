import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { WorkspaceStore } from "../src/workspace.js";

const roots: string[] = [];
async function root() { const value = await mkdtemp(path.join(os.tmpdir(), "research-notes-test-")); roots.push(value); return value; }
afterEach(async () => { const { rm } = await import("node:fs/promises"); await Promise.all(roots.splice(0).map((item) => rm(item, { recursive: true, force: true }))); });

describe("WorkspaceStore", () => {
  it("creates portable projects and keeps paths and IDs stable across title changes", async () => {
    const store = new WorkspaceStore(await root());
    await store.initialize();
    const project = await store.createProject("O(3) model");
    const note = await store.createNote(project.id, "Cutoff limit");
    const originalDirectory = note.directory;
    const updated = await store.updateNote(note.id, { title: "Uniform cutoff limit" }, note.revision);
    expect(updated.id).toBe(note.id);
    expect(updated.directory).toBe(originalDirectory);
    expect(await readFile(path.join(originalDirectory, "main.tex"), "utf8")).not.toContain("newpxtext");
    expect(await readFile(path.join(project.directory, "preamble.tex"), "utf8")).toContain("newpxtext");
    expect(await readFile(path.join(project.directory, "researchnotes.sty"), "utf8")).toContain("researchnote://");
  });

  it("simplifies the existing generated incorrect frame without changing the project preamble", async () => {
    const workspaceRoot = await root();
    const store = new WorkspaceStore(workspaceRoot);
    await store.initialize();
    const project = await store.createProject("Project");
    const styleFile = path.join(project.directory, "researchnotes.sty");
    const preambleFile = path.join(project.directory, "preamble.tex");
    const originalPreamble = await readFile(preambleFile, "utf8");
    const oldStyle = (await readFile(styleFile, "utf8"))
      .replace("markup v4", "markup v1")
      .replace("  colback=red!1,\n", "  title=Incorrect,\n  fonttitle=\\bfseries,\n  coltitle=red!68!black,\n  colback=red!1,\n")
      .replace("  after skip=2pt,\n", "  after skip=2pt,\n  borderline west={1.4pt}{0pt}{red!70!black}\n");
    await writeFile(styleFile, oldStyle);
    await new WorkspaceStore(workspaceRoot).initialize();
    const updatedStyle = await readFile(styleFile, "utf8");
    expect(updatedStyle).toContain("markup v4");
    expect(updatedStyle).toContain("oversize");
    expect(updatedStyle).toContain("parbox=false");
    expect(updatedStyle).not.toContain("title=Incorrect");
    expect(updatedStyle).not.toContain("borderline west");
    expect(await readFile(preambleFile, "utf8")).toBe(originalPreamble);
  });

  it("rejects stale metadata writes instead of overwriting external edits", async () => {
    const store = new WorkspaceStore(await root());
    await store.initialize();
    const project = await store.createProject("Project");
    const note = await store.createNote(project.id, "Note");
    await writeFile(path.join(note.directory, "note.yaml"), `${await readFile(path.join(note.directory, "note.yaml"), "utf8")}\n# external edit\n`);
    await expect(store.updateNote(note.id, { pinned: true }, note.revision)).rejects.toMatchObject({ status: 409 });
  });

  it("retains the previous scan as visibly stale after malformed source is saved", async () => {
    const store = new WorkspaceStore(await root());
    await store.initialize();
    const project = await store.createProject("Project");
    const note = await store.createNote(project.id, "Note");
    const main = path.join(note.directory, "main.tex");
    await writeFile(main, String.raw`\researchanchor{a}
\researchissue[id=i,target=a,kind=gap,found=2026-12-16,state=open]{Known gap}
`);
    await store.refresh();
    expect(store.findNote(note.id).scan.issues).toHaveLength(1);
    await writeFile(main, String.raw`\researchissue[id=broken`);
    await store.refresh();
    const stale = store.findNote(note.id).scan;
    expect(stale.complete).toBe(false);
    expect(stale.issues[0]?.id).toBe("i");
    expect(stale.diagnostics.join(" ")).toContain("stale");
  });
});
