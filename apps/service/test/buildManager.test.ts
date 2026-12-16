import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { BuildManager, type CompileRunner } from "../src/buildManager.js";
import { WorkspaceStore } from "../src/workspace.js";

const roots: string[] = [];
async function root() { const value = await mkdtemp(path.join(os.tmpdir(), "research-build-test-")); roots.push(value); return value; }
afterEach(async () => { await Promise.all(roots.splice(0).map((item) => rm(item, { recursive: true, force: true }))); });

async function fixture(runner: CompileRunner) {
  const base = await root();
  const store = new WorkspaceStore(path.join(base, "workspace"));
  await store.initialize();
  const project = await store.createProject("Project");
  const note = await store.createNote(project.id, "Note");
  const events: string[] = [];
  const manager = new BuildManager(store, path.join(base, "cache"), (status) => events.push(status.phase), runner);
  manager.select(note.id);
  return { store, project, note, manager, events };
}

describe("BuildManager", () => {
  it("publishes a completed PDF and matching SyncTeX pair", async () => {
    const { note, manager } = await fixture(async ({ workDir }) => {
      await mkdir(workDir, { recursive: true });
      await writeFile(path.join(workDir, "main.pdf"), "pdf-one");
      await writeFile(path.join(workDir, "main.synctex.gz"), "sync-one");
      return { code: 0, output: "ok" };
    });
    manager.request(note.id);
    await waitFor(() => manager.status(note.id).phase === "success");
    expect(await readFile(manager.previewPath(note.id, "main.pdf"), "utf8")).toBe("pdf-one");
    expect(await readFile(manager.previewPath(note.id, "main.synctex.gz"), "utf8")).toBe("sync-one");
  });

  it("keeps the prior preview on compilation failure", async () => {
    let succeed = true;
    const { note, manager } = await fixture(async ({ workDir }) => {
      if (succeed) {
        await writeFile(path.join(workDir, "main.pdf"), "good-pdf");
        await writeFile(path.join(workDir, "main.synctex.gz"), "good-sync");
        return { code: 0, output: "ok" };
      }
      return { code: 1, output: "main.tex:4: Undefined control sequence" };
    });
    manager.request(note.id); await waitFor(() => manager.status(note.id).phase === "success");
    succeed = false;
    manager.request(note.id); await waitFor(() => manager.status(note.id).phase === "failed");
    expect(manager.status(note.id).hasPreview).toBe(true);
    expect(manager.status(note.id).message).toContain("older");
    expect(await readFile(manager.previewPath(note.id, "main.pdf"), "utf8")).toBe("good-pdf");
  });

  it("never runs two compiler workers concurrently and coalesces repeated requests", async () => {
    let active = 0; let maxActive = 0; let calls = 0;
    const { note, manager } = await fixture(async ({ workDir }) => {
      active += 1; maxActive = Math.max(maxActive, active); calls += 1;
      await new Promise((resolve) => setTimeout(resolve, 40));
      await writeFile(path.join(workDir, "main.pdf"), `pdf-${calls}`);
      await writeFile(path.join(workDir, "main.synctex.gz"), `sync-${calls}`);
      active -= 1;
      return { code: 0, output: "ok" };
    });
    manager.request(note.id); manager.request(note.id); manager.request(note.id);
    await waitFor(() => manager.status(note.id).phase === "success" && calls >= 2);
    expect(maxActive).toBe(1);
    expect(calls).toBe(2);
  });
});

async function waitFor(predicate: () => boolean, timeout = 2500): Promise<void> {
  const start = Date.now();
  while (!predicate()) { if (Date.now() - start > timeout) throw new Error("Timed out"); await new Promise((resolve) => setTimeout(resolve, 10)); }
}
