# Math Research Notes

A Windows desktop notebook for mathematical research, with a real Neovim session in
WSL, ordinary LaTeX source, continuous PDF.js preview, stable note links, backlinks,
saved-file search, and dated correctness warnings.

The application does not replace your editor or mutate its general configuration. It
adds a small companion module to Neovim's runtime path only for the application-owned
session. Your existing snippets, mappings, and `latex-fig-import` command therefore
remain available. In particular, the supplied `<leader>if` figure binding is unchanged.

## What is implemented

- Projects and notes with stable IDs; title changes do not rename paths or rewrite links.
- Pin, archive/restore, tags, overview-note template, recent notes, and session state.
- A persistent real Neovim terminal using xterm.js and a Windows PTY into WSL.
- One WSL service for metadata, search, Neovim RPC, `latexmk`, and SyncTeX.
- App-owned, coalescing single-worker builds. A failed build retains the prior PDF.
- Matching PDF/SyncTeX publication, continuous multipage PDF.js rendering, PDF search,
  fit/zoom controls, explicit forward/inverse SyncTeX, and app note-link interception.
- Literal `researchnotes.sty` helpers for anchors, note links, and visible warnings.
- Bounded scans that ignore comments and common verbatim contexts. Malformed saved
  source is marked incomplete and retains the last good result as visibly stale.
- Backlinks, issue list, and `rg`-based saved-file search over source/title/tag/issues.
- Revision-checked, atomic closed-file metadata writes. Open metadata is changed through
  Neovim; dirty buffers produce a conflict instead of being overwritten.
- A bounded build cache, clear-generated-files action, Save PDF As, and dirty-buffer
  confirmation on exit.

## Requirements

On Windows:

- Windows 11 with WSL2.
- Node.js 22.x (newer versions currently break Electron binary extraction).
- No Python or Visual Studio Build Tools are needed for the supported Windows x64 setup;
  the pinned `node-pty` package supplies its Node-API binary.

Inside the selected WSL distribution:

- Node.js 22 or newer.
- Neovim 0.10 or newer.
- `latexmk`, `synctex`, `rg`, and `curl`.
- Your TeX packages, including `newpxtext` and `newpxmath`.

Check the WSL side with:

```bash
node --version
nvim --version
latexmk -v
synctex help
rg --version
curl --version
kpsewhich newpxtext.sty
kpsewhich newpxmath.sty
```

## Build and run on Windows

Extract the source in an ordinary Windows directory, then use PowerShell:

```powershell
npm install
npm run build
npm run electron -w @research-notes/desktop
```

The first run uses the default WSL distribution and creates/opens `$HOME/research`.
The gear menu stores a distribution and an absolute Linux workspace path for later
runs. If the default WSL distribution does not contain your tools, set these before the
first start:

```powershell
$env:RESEARCH_NOTES_WSL_DISTRO = "Ubuntu-24.04"
$env:RESEARCH_NOTES_WORKSPACE = "/home/your-user/research"
npm run electron -w @research-notes/desktop
```

Build an installer with:

```powershell
npm run package:win
```

The NSIS output is written under `apps/desktop/release/`.

## Keyboard choices

The app intentionally claims no `Alt+number` or `Alt+H/J/K/L` combinations, and it
does not globally capture `Ctrl+H/J/K/L`, `Ctrl+W`, Escape, or Tab.

Keyboard mode follows focus: controls and sidebar use App mode, Neovim uses Vim mode,
and the PDF pane uses PDF mode. In Vim mode, application shortcuts are passed through
to Neovim. `F6` and the panel-switch shortcuts work in every mode; `Alt+F4` always
starts the app's normal quit flow, including the unsaved-buffer check.

| Action | App shortcut | Neovim mapping |
|---|---:|---:|
| Cycle sidebar/source/PDF focus | `F6` | — |
| Focus App/sidebar | `Ctrl+1` | — |
| Focus Editor/Vim | `Ctrl+2` | — |
| Focus PDF | `Ctrl+3` | — |
| Show keyboard reference | `Ctrl+4` or `?` button | — |
| Quit app (with unsaved-buffer check) | `Alt+F4` | — |
| Switch project | `Ctrl+Shift+P` | `<leader>np` |
| Switch note | `Ctrl+Shift+N` | `<leader>nn` |
| Saved-file search | `Ctrl+Shift+F` | `<leader>ns` |
| Add issue at cursor | `Ctrl+Shift+I` | `<leader>ni` |
| Insert note link | `Ctrl+Shift+L` | `<leader>nl` |
| Save and build | `Ctrl+Shift+B` | `<leader>nb` |
| Source to PDF | toolbar | `<leader>nv` |
| Existing iPad figure import | unchanged | `<leader>if` |

These mappings exist only in the app-owned Neovim session. VimTeX's editor features
remain loaded, while its compiler is disabled in that session so `latexmk` has one owner.

## Source layout

The service creates the documented layout:

```text
research/
  workspace.yaml
  projects/<stable-folder>/
    project.yaml
    preamble.tex
    researchnotes.sty
    README.md
    notes/<stable-folder>/
      note.yaml
      main.tex
      figures/
```

A complete project directory remains compilable without the app. From a note directory:

```bash
latexmk -pdf -synctex=1 -interaction=nonstopmode main.tex
```

The generated cache is under `~/.cache/research-notes`; small view state is under
`~/.local/state/research-notes`. Neither is authoritative. Source, issue records, and
figures remain in the project.

## Test and development commands

```powershell
npm test
npm run typecheck
npm run build
```

The tests cover helper scanning, malformed/stale scans, ID/path stability, external
metadata conflicts, Neovim-targeted undoable insertion, concurrent build exclusion,
coalescing, matching PDF/SyncTeX publication, and retaining the previous preview on
failure.

## Neovim configuration impact

No files from `nvim.zip` need to be replaced or edited. The app launches Neovim with an
extra session-local `runtimepath` entry and calls `require("researchnotes").setup()`.
This was chosen specifically to keep the change surface small and to preserve your
current LazyVim, VimTeX, tmux-navigation, writing, snippet, and figure-import setup.

To mark selected lines as incorrect in the PDF, start a linewise selection with `Shift+V`
in Neovim and add this mapping to your LazyVim config (for example `lua/config/keymaps.lua`):

```lua
vim.keymap.set("x", "<leader>ii", function()
  require("researchnotes").mark_incorrect()
end, { desc = "Mark selected lines incorrect" })
```

The mapping wraps the selection in the red PDF frame and prompts for an optional comment.
The shortcut list also shows `<leader>if` as your existing insert-figure binding; this app
neither defines nor changes that mapping.

## Current implementation boundary

This is the single-user, single-WSL deployment from the specification. Existing notes
are brought into the documented layout manually. Git/backups remain external. Search is
explicitly over saved files; Neovim handles the live buffer. PDF exports preserve every
typeset warning.
