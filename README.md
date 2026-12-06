# Tau — local mathematical workspace (MVP)

Tau is a Tauri + React desktop prototype for `.tau` notebooks containing Markdown, LaTeX, SageMath, Python, Macaulay2, Polymake, Oscar, Z3, Dafny, Verilog, and Lean 4 cells. Cells are stacked and edited in one main pane. SageMath, Python, Macaulay2, Polymake, Oscar, Z3, Dafny, Verilog, and Lean execute as local subprocesses; no hosted service or API is used.

**New to Tau? Read the [User Guide](USER_GUIDE.md)** for a full walkthrough of the workspace, settings, shortcuts, runtimes, and troubleshooting.

## Requirements (macOS Apple Silicon)

- Node.js 20+ and npm
- Rust toolchain (`rustup`)
- Xcode Command Line Tools
- Tauri v2 macOS prerequisites: https://tauri.app/start/prerequisites/
- SageMath (`sage` on PATH, or configure its full path in Settings)
- Python 3 (`python3` on PATH, or configure its full path in Settings)
- Macaulay2 (`M2` on PATH, or configure its full path in Settings)
- Polymake (`polymake` on PATH, or configure its full path in Settings)
- Julia with Oscar (`julia` on PATH with the Oscar package installed)
- Z3 (`z3` on PATH, or configure its full path in Settings)
- Dafny (`dafny` on PATH, or configure its full path in Settings)
- Icarus Verilog (`iverilog` and `vvp` on PATH, or configure `iverilog`'s full path in Settings)
- Lean 4 (`lean` on PATH, or configure its full path in Settings)
- A LaTeX distribution providing `pdflatex` (optional)

## Quick start

```bash
cd tau
npm install
npm run tauri dev
```

Build a macOS app bundle:

```bash
TAURI_SIGNING_PRIVATE_KEY="$HOME/.tauri/tau-updater.key" npm run tauri build
```

The updater key is needed because release builds also produce signed updater artifacts; it lives outside the repository and must never be committed.

The `.app` / installer output is placed under `src-tauri/target/release/bundle/`. Launch the built app with:

```bash
open src-tauri/target/release/bundle/macos/Tau.app
```

For browser-only UI development, use `npm run dev` and visit <http://127.0.0.1:1420>. Native dialogs and local execution are unavailable in that mode.

Useful checks:

```bash
npm run typecheck   # TypeScript only
npm run check       # TypeScript + cargo check
npm run test:rust   # Rust unit tests (timeouts, command execution)
npm run test:lib    # Pure TypeScript helpers (needs Node 22.6+ for type stripping)
```

## Releases and updates

Tau is distributed for free through GitHub Releases. The macOS build is unsigned and not notarized (Apple notarization requires a paid Developer Program membership), so macOS may block the first launch. Approve it once with either:

- Right-click (Control-click) `Tau.app` → **Open** → **Open**, or
- **System Settings → Privacy & Security → Open Anyway**, or
- `xattr -dr com.apple.quarantine /Applications/Tau.app`

Updates are checked from the app (**⌘K → Check for updates**, or the left pane) against `https://github.com/aashra9/tau/releases/latest/download/latest.json`. Update bundles are verified with a Tauri updater key (free), not an Apple certificate.

To publish a release:

1. Bump the version in `package.json`, `src-tauri/Cargo.toml`, and `src-tauri/tauri.conf.json`.
2. Add the updater private key (`~/.tauri/tau-updater.key`) as the `TAURI_SIGNING_PRIVATE_KEY` GitHub secret. The generated key has no password; add `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` if you regenerate it with one.
3. Tag and push (`git tag v1.2.1 && git push origin v1.2.1`), or run the **Release** workflow manually.
4. Publish the draft release the workflow creates. `latest.json` must be attached to the latest published release for update checks to find it.

## Using Tau

- **Notebook layout**: a dockable left pane holds the **Add cell** button, runtime status, a filterable cell outline, and view/workspace actions. The pane can be collapsed to an icon rail or resized by dragging its edge; the notebook takes the remaining width. Cells are reordered by dragging the grip handle.
- **Starters and empty states**: an empty notebook offers starter templates (proof sketch, calculation, ideal, polytope, Oscar, SMT solver, verified method, hardware simulation, script, notes), plus quick actions to open a file, add a cell, or open the command palette. On the desktop app, recently opened notebooks are listed underneath for one-click reopening. A dismissible first-run hint points at the essential gestures.
- **Add cell**: the left-pane button (or the **+ Add cell** button below the last cell) appends a new Text cell; hover between cells to insert at that exact position. Change a cell's type from its header dropdown (Text, Markdown, LaTeX, SageMath, Python, Macaulay2, Polymake, Oscar, Z3, Dafny, Verilog, or Lean 4).
- **Compact cells**: source and output controls live in the cell header. The cell type is a dropdown in the header, so a cell can be switched between Text, Markdown, LaTeX, SageMath, Python, Macaulay2, Polymake, Oscar, Z3, Dafny, Verilog, and Lean 4 in place. Hiding the source merges the cell directly into its preview, and hiding output leaves a small `OUTPUT` chip in the header. Click a cell header to collapse it, and the collapsed state is remembered. Markdown and LaTeX cells can switch between side-by-side and stacked editor/preview panes.
- **Cell options**: the `…` menu can run from here or above, duplicate a cell, copy its source, output, or the cell as Markdown, clear output, or delete it.
- **Command palette and search**: `⌘K` opens a searchable command list with recent commands, grouped sections, icons, and match highlighting; `⌘F` finds text across sources and outputs, with a contextual result list and next/previous navigation (`↵` / `⇧↵` or `⌘G` / `⇧⌘G`). The palette also exports the notebook as Markdown or opens the print dialog.
- **Shortcut sheet**: press `?` (or `⌘/`) for the full keyboard reference.
- **Button hierarchy**: primary actions (Run, Run all, Done) are filled; secondary and icon actions stay quiet until hovered; toggles (reading mode, output, wrapping) show a pressed state.
- **Light/dark mode**: switch from the left pane; the choice is remembered on this device.
- **Open / Save** use native macOS file dialogs. Documents are written as UTF-8 JSON with the `.tau` extension. Recently opened or saved notebooks are remembered for quick reopening from the starter panel.
- **Undo / redo**: structural edits (add, delete, duplicate, reorder, clear output) can be undone with the toolbar buttons or `⌘Z` / `⇧⌘Z`. Text editing keeps the editor's native undo.
- **Draft recovery**: unsaved edits are autosaved locally and offered back after a crash or restart.
- **Run controls**: each executable cell can be run or cancelled, and **Run all** executes every SageMath, Python, Macaulay2, Polymake, Oscar, Z3, Dafny, Verilog, and Lean cell in order with a **Stop all** action. The `…` menu can also **Run from here** or **Run above**. A status chip shows Running, OK, or Error with the last execution time, and an errored cell offers a **Settings** shortcut. A **Changed** chip marks a cell whose source was edited since its last run; the status bar and command palette then offer **Run changed cells**. The running count in the status bar jumps to a running cell.
- **Runtime settings** (executable paths, Lean project directory, timeout, value display) are remembered on this device via local storage.
- **Keyboard shortcuts**: `⌘S` save, `⌘O` open, `⌘P` print, `⌘K` commands, `⌘F` find, `⌘G`/`⇧⌘G` next/previous match, `?` shortcut sheet, `⇧↵` (or `⌘↵`) run or compile the focused cell, `Tab`/`⇧Tab` indent, `⌘B`/`⌘I` bold/italic in Markdown, `⌥⌘↑/↓` move the focused cell, `⌥⌘J/K` focus the next/previous cell, `⇧⌘D` duplicate.
- **Timeouts**: every SageMath, Python, Macaulay2, Polymake, Oscar, Z3, Dafny, Verilog, Lean, and LaTeX subprocess is stopped after the configured timeout (120 seconds by default) so a runaway cell cannot hang the app.
- **LaTeX**: the live preview renders basic inline and display math. Each LaTeX cell can be compiled individually, or use `Compile PDF` in the notebook header to compile all LaTeX cells into one PDF with an **Open PDF** action.
- **Markdown**: the preview renders headings, paragraphs, lists, blockquotes, fenced code, emphasis, inline code, and inline math. Raw HTML is never injected. Lists and blockquotes continue on `Enter`, and brackets and quotes pair while typing.
- **Outputs**: each executable cell has its own output panel with copy, wrap, and expand controls. Long output collapses to a preview with a **Show all** action; the wrap choice is remembered. Lean diagnostics can be jumped to or copied individually.
- **Printing**: `⌘P` (or the palette's **Print / Save as PDF**) lays the notebook out as a document, hiding the app chrome; use the print dialog to save a PDF. The palette can also export the notebook as a Markdown file.

## Lean + Mathlib

For proofs importing Mathlib, create or use a Lake project with Mathlib already installed, then open Tau Settings and set **Lean project directory** to that project (the folder button opens a native picker). Tau starts a Lean language server (`lake env lean --server`) from that directory and keeps it running, so Mathlib stays loaded between cells. For a standalone Lean installation, leave the project directory blank.

Lean errors are parsed into clickable diagnostics with line/column locations; selecting one jumps to that position in the cell source.

Tau checks for Mathlib at `<project>/.lake/packages/mathlib` in **Settings**. It is intentionally not shown in the main runtime list for now. The built-in Lean cell uses core Lean so it runs without Mathlib; core Lean uses `Nat`, while `ℕ` is Mathlib notation. Add `import Mathlib` only after configuring a Mathlib project. If Mathlib is missing:

```bash
lake new my-mathlib-project math
cd my-mathlib-project
lake update
lake exe cache get
lake build
```

Then set the project directory in Settings and wait for the runtime check to refresh. Without a project directory, `import Mathlib` fails because Mathlib is not available globally.

## SageMath

The default executable is `sage`. If installed with MacPorts or Homebrew and not on the app's PATH, set the full executable path in Settings (for example `/opt/local/bin/sage` or `/opt/homebrew/bin/sage`). `show()` renders plots in the cell output: 2D plots as images, 3D plots as interactive in-app scenes you can rotate and zoom (rendered by Tau itself, with no network access), and mathematical objects as typeset LaTeX.

## Python

Python cells use the default executable `python3`. If your Python installation is not on the app's PATH, set the full executable path in Settings (for example `/opt/homebrew/bin/python3`). Python and SageMath cells share one session per notebook, so functions and variables defined in an earlier cell stay available in later cells. Restart the session from the command palette if you want a clean namespace.

## Macaulay2

Macaulay2 cells use the default executable `M2`. If it is not on the app's PATH, set the full executable path in Settings (for example `/opt/homebrew/bin/M2`). Tau keeps a persistent Macaulay2 session, so rings, ideals, and variables carry over between cells and runs. Cells use script semantics: use `print` or `<< value << endl` to show values. Use **Restart code session** to clear the session.

## Polymake

Polymake cells use the default executable `polymake`. If it is not on the app's PATH, set the full executable path in Settings (for example `/opt/homebrew/bin/polymake`). Tau keeps a persistent Polymake session (started with the polytope application), so variables and loaded applications carry over between cells and runs. Use global variables (`$c`, not `my $c`) when a value should persist across lines; `my` is scoped to one line or block. For example `$c = cube(3); print $c->FACETS;`. Use **Restart code session** to clear the session.

## Oscar

Oscar cells run through Julia. The default executable is `julia` (install Oscar into that Julia with `using Pkg; Pkg.add("Oscar")`). The setting is labeled **Julia (Oscar) executable**; if Julia is not on the app's PATH, set the full path in Settings (for example `/opt/homebrew/bin/julia` or `~/.juliaup/bin/julia`). Tau keeps a persistent Julia session, so start cells with `using Oscar`; the package stays loaded and definitions persist between cells and runs in the same notebook. Loading Oscar takes several seconds the first time, but later cells reuse the session. Use **Restart code session** to clear it.

## Z3

Z3 cells use the default executable `z3`. If it is not on the app's PATH, set the full executable path in Settings (for example `/opt/homebrew/bin/z3`). Z3 runs in a persistent solver session: declarations and assertions from earlier cells carry over, and each run appends to the same solver. Write SMT-LIB2, for example:

```smt2
(declare-const x Int)
(assert (> x 3))
(check-sat)
(get-model)
```

Use **Restart code session** to start from a fresh solver. Because the solver persists, re-running a cell that declares the same constant reports an “already declared” error; put `(reset)` in a cell to clear the solver yourself.

## Dafny

Dafny cells use the default executable `dafny`. If it is not on the app's PATH, set the full executable path in Settings (for example `/opt/homebrew/bin/dafny`). Each run writes the cell to a temporary `.dfy` file and runs `dafny verify <file>`. Earlier successful, unchanged Dafny cells are prepended as context, so declarations and lemmas carry forward. Dafny has no persistent session; each run is a fresh verification.

## Verilog

Verilog cells use the default executable `iverilog` (Icarus Verilog). If it is not on the app's PATH, set the full executable path in Settings (for example `/opt/homebrew/bin/iverilog`). Each run writes the cell to a temporary `.v` file, compiles it with `iverilog -g2012`, and then simulates the result with `vvp` (resolved next to `iverilog` when possible). `$display` output and `$finish` messages appear in the cell output; compile errors are reported without running the simulation. Earlier successful, unchanged Verilog cells are prepended as context, so helper modules carry forward. Verilog has no persistent session; each run is a fresh compile and simulation.

## `.tau` document format

A `.tau` file is UTF-8 JSON:

```json
{
  "format": "tau",
  "version": 1,
  "title": "My research notes",
  "cells": [
    {"id": "c1", "kind": "markdown", "source": "# Notes"},
    {"id": "c2", "kind": "latex", "source": "\\[x^2+y^2=z^2\\]"},
    {"id": "c3", "kind": "sage", "source": "print(2+2)"},
    {"id": "c4", "kind": "python", "source": "print(sum(range(10)))"},
    {"id": "c5", "kind": "macaulay2", "source": "R = QQ[x,y]\nI = ideal(x^2 - y, y^3)"},
    {"id": "c6", "kind": "polymake", "source": "$c = cube(3);\nprint $c->F_VECTOR;"},
    {"id": "c7", "kind": "oscar", "source": "using Oscar\nR, (x, y) = polynomial_ring(QQ, [\"x\", \"y\"])"},
    {"id": "c8", "kind": "z3", "source": "(declare-const x Int)\n(assert (> x 3))\n(check-sat)"},
    {"id": "c9", "kind": "dafny", "source": "method M(x: int) returns (y: int)\n  ensures y == x\n{\n  y := x;\n}"},
    {"id": "c10", "kind": "verilog", "source": "module main;\n  initial begin\n    $display(\"hello\");\n    $finish;\n  end\nendmodule"},
    {"id": "c9", "kind": "lean", "source": "example : 2 + 2 = 4 := by norm_num"}
  ]
}
```

When opening a file, Tau repairs recoverable issues (missing titles/ids, unknown cell kinds) and rejects files that are not Tau documents. Transient run status is not written back on save.

## Current MVP limitations

- This is an initial prototype, not a production-safe code sandbox. SageMath, Python, Macaulay2, Polymake, Oscar, Z3, Dafny, Verilog, and Lean cells execute with the current user's OS permissions. Only run code you trust.
- LaTeX export compiles only LaTeX cells; Markdown and code cells are not yet incorporated into the PDF.
- The live preview supports a deliberately small LaTeX/Markdown subset. It is not a full renderer.
- Every executable runtime except Dafny and Verilog keeps a persistent session per notebook: SageMath, Python, Macaulay2, Polymake, Oscar, and Z3 through their own interpreters, and Lean 4 through its language server (which keeps imports loaded). Dafny and Verilog reuse earlier successful cells as context. Sessions are cleared when you open or create a notebook, after a timeout or cancel, and via **Restart code session** in the palette.

## Runtime strategy

Tau deliberately does not bundle SageMath, Python, Macaulay2, Polymake, Icarus Verilog, Lean, or LaTeX. They are large,
platform-specific toolchains with their own licenses and update cycles. Tau instead:

1. Resolves each runtime from your configured path or common install locations
   (`/opt/homebrew/bin`, `/usr/local/bin`, `/Library/TeX/texbin`, `~/.elan/bin`, …).
2. Shows detection status, version, and the resolved path in Settings → Runtimes.
3. Fails with an actionable message that points back to Settings.

If you want a zero-setup download later, add an optional "managed Python" helper
(uv or python-build-standalone) as a separate signed component; keep SageMath,
Macaulay2, Polymake, Lean, and TeX external. Never silently download or execute runtimes.

## Security note

This app is intentionally local-first, but local execution is not the same as sandboxing. Opened notebooks start untrusted and must be trusted before code runs. Treat executable cells like terminal commands. Do not open and run untrusted `.tau` documents. On macOS, Settings → Advanced offers an opt-in **Restricted mode** that denies network access to code cells (file access is unchanged).
