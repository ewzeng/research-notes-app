import { readFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";

describe("application keybindings", () => {
  it("leaves GlazeWM Alt bindings and Neovim navigation keys unclaimed", async () => {
    const app = await readFile(path.resolve(import.meta.dirname, "../src/App.tsx"), "utf8");
    const plugin = await readFile(path.resolve(import.meta.dirname, "../../service/nvim-plugin/lua/researchnotes/init.lua"), "utf8");
    expect(app).toContain("event.altKey) return");
    expect(app).not.toMatch(/event\.altKey\s*&&/);
    expect(plugin).not.toMatch(/<A-(?:[0-9]|[hjkl])>/i);
    expect(plugin).not.toMatch(/<C-(?:[hjklw])>/i);
    expect(plugin).toContain("<leader>n");
  });

  it("lists the incorrect and figure bindings in the Ctrl+4 shortcut help", async () => {
    const app = await readFile(path.resolve(import.meta.dirname, "../src/App.tsx"), "utf8");
    expect(app).toContain("&lt;leader&gt;ii");
    expect(app).toContain("&lt;leader&gt;if");
    expect(app).toContain("Insert figure (your LazyVim mapping)");
  });

  it("keeps the Windows/Electron build reproducible without native compilation", async () => {
    const manifest = JSON.parse(await readFile(path.resolve(import.meta.dirname, "../package.json"), "utf8")) as {
      scripts: { build: string };
      dependencies: Record<string, string>;
      devDependencies: Record<string, string>;
      build: { npmRebuild?: boolean };
    };
    expect(manifest.devDependencies.electron).toBe("37.10.3");
    expect(manifest.dependencies["node-pty"]).toBe("1.1.0");
    expect(manifest.build.npmRebuild).toBe(false);
    expect(manifest.scripts.build).toContain("vite build --base=./");
  });
});
