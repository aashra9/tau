# Tau — local mathematical workspace (MVP)

Tau is a Tauri + React desktop prototype for `.tau` notebooks containing Markdown, LaTeX, SageMath, Python, and Lean 4 cells. Cells are stacked and edited in one main pane. SageMath, Python, and Lean execute as local subprocesses; no hosted service or API is used.

**New to Tau? Read the [User Guide](USER_GUIDE.md)** for a full walkthrough of the workspace, settings, shortcuts, runtimes, and troubleshooting.

## Requirements (macOS Apple Silicon)

- Node.js 20+ and npm
- Rust toolchain (`rustup`)
- Xcode Command Line Tools
- Tauri v2 macOS prerequisites: https://tauri.app/start/prerequisites/
- SageMath (`sage` on PATH, or configure its full path in Settings)
- Python 3 (`python3` on PATH, or configure its full path in Settings)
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
npm run tauri build
```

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

## Using Tau

- **Notebook layout**: a dockable left pane holds the **Add cell** button, runtime status, a filterable cell outline, and view/workspace actions. The pane can be collapsed to an icon rail or resized by dragging its edge; the notebook takes the remaining width. Cells are reordered by dragging the grip handle.
- **Starters and empty states**: an empty notebook offers starter templates (proof sketch, calculation, script, notes), plus quick actions to open a file, add a cell, or open the command palette. A dismissible first-run hint points at the essential gestures.
- **Add cell picker**: one button opens a searchable chooser for Text, Markdown, LaTeX, SageMath, Python, or Lean 4. Hover between cells to insert at that exact position.
- **Compact cells**: source and output controls live in the cell header. Hiding the source merges the cell directly into its preview, and hiding output leaves a small `OUTPUT` chip in the header. Click a cell header to collapse it, and the collapsed state is remembered. Markdown and LaTeX cells can switch between side-by-side and stacked editor/preview panes.
- **Cell options**: the `…` menu can run from here or above, duplicate a cell, convert its type, copy its source, output, or the cell as Markdown, clear output, or delete it.
- **Command palette and search**: `⌘K` opens a searchable command list with recent commands, grouped sections, icons, and match highlighting; `⌘F` finds text across sources and outputs, with a contextual result list and next/previous navigation (`↵` / `⇧↵` or `⌘G` / `⇧⌘G`).
- **Shortcut sheet**: press `?` (or `⌘/`) for the full keyboard reference.
- **Button hierarchy**: primary actions (Run, Run all, Done) are filled; secondary and icon actions stay quiet until hovered; toggles (reading mode, output, wrapping) show a pressed state.
- **Light/dark mode**: switch from the left pane; the choice is remembered on this device.
- **Open / Save** use native macOS file dialogs. Documents are written as UTF-8 JSON with the `.tau` extension.
- **Undo / redo**: structural edits (add, delete, duplicate, reorder, clear output) can be undone with the toolbar buttons or `⌘Z` / `⇧⌘Z`. Text editing keeps the editor's native undo.
- **Draft recovery**: unsaved edits are autosaved locally and offered back after a crash or restart.
- **Run controls**: each executable cell can be run or cancelled, and **Run all** executes every SageMath, Python, and Lean cell in order with a **Stop all** action. The `…` menu can also **Run from here** or **Run above**. A status chip shows Running, OK, or Error with the last execution time, and an errored cell offers a **Settings** shortcut. The running count in the status bar jumps to a running cell.
- **Runtime settings** (executable paths, Lean project directory, timeout) are remembered on this device via local storage.
- **Keyboard shortcuts**: `⌘S` save, `⌘O` open, `⌘K` commands, `⌘F` find, `⌘G`/`⇧⌘G` next/previous match, `?` shortcut sheet, `⌘↵` or `⇧↵` run or compile the focused cell, `Tab`/`⇧Tab` indent, `⌘B`/`⌘I` bold/italic in Markdown, `⌥⌘↑/↓` move the focused cell, `⌥⌘J/K` focus the next/previous cell, `⇧⌘D` duplicate.
- **Timeouts**: every SageMath, Python, Lean, and LaTeX subprocess is stopped after the configured timeout (120 seconds by default) so a runaway cell cannot hang the app.
- **LaTeX**: the live preview renders basic inline and display math. Each LaTeX cell can be compiled individually, or use `Compile PDF` in the notebook header to compile all LaTeX cells into one PDF with an **Open PDF** action.
- **Markdown**: the preview renders headings, paragraphs, lists, blockquotes, fenced code, emphasis, inline code, and inline math. Raw HTML is never injected. Lists and blockquotes continue on `Enter`, and brackets and quotes pair while typing.
- **Outputs**: each executable cell has its own output panel with copy, wrap, and expand controls. Long output collapses to a preview with a **Show all** action; the wrap choice is remembered. Lean diagnostics can be jumped to or copied individually.
- **Printing**: printing (or saving as PDF from the print dialog) lays the notebook out as a document, hiding the app chrome.

## Lean + Mathlib

For proofs importing Mathlib, create or use a Lake project with Mathlib already installed, then open Tau Settings and set **Lean project directory** to that project (the folder button opens a native picker). Tau executes `lake env lean <temporary-file>` from that directory. For a standalone Lean installation, leave the project directory blank.

Lean errors are parsed into clickable diagnostics with line/column locations; selecting one jumps to that position in the cell source.

Tau checks for Mathlib at `<project>/.lake/packages/mathlib` in **Settings**. It is intentionally not shown in the main runtime list for now. The built-in Lean cell uses core Lean so it runs without Mathlib; add `import Mathlib` only after configuring a Mathlib project. If Mathlib is missing:

```bash
lake new my-mathlib-project math
cd my-mathlib-project
lake update
lake exe cache get
lake build
```

Then set the project directory in Settings and wait for the runtime check to refresh. Without a project directory, `import Mathlib` fails because Mathlib is not available globally.

## SageMath

The default executable is `sage`. If installed with MacPorts or Homebrew and not on the app's PATH, set the full executable path in Settings (for example `/opt/local/bin/sage` or `/opt/homebrew/bin/sage`).

## Python

Python cells use the default executable `python3`. If your Python installation is not on the app's PATH, set the full executable path in Settings (for example `/opt/homebrew/bin/python3`). Each run is a fresh process, so variables are not shared between cells.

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
    {"id": "c5", "kind": "lean", "source": "example : 2 + 2 = 4 := by norm_num"}
  ]
}
```

When opening a file, Tau repairs recoverable issues (missing titles/ids, unknown cell kinds) and rejects files that are not Tau documents. Transient run status is not written back on save.

## Current MVP limitations

- This is an initial prototype, not a production-safe code sandbox. SageMath, Python, and Lean cells execute with the current user's OS permissions. Only run code you trust.
- Execution has a timeout and manual cancellation, but output is not streamed while a cell runs.
- LaTeX export compiles only LaTeX cells; Markdown and code cells are not yet incorporated into the PDF.
- The live preview supports a deliberately small LaTeX/Markdown subset. It is not a full renderer.
- SageMath, Python, and Lean cells run independently; there is no shared kernel or variable persistence between cells.

## Security note

This app is intentionally local-first, but local execution is not the same as sandboxing. Treat executable cells like terminal commands. Do not open and run untrusted `.tau` documents.
