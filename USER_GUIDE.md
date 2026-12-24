# Tau User Guide

Tau is a local-first mathematical workspace. A `.tau` document is a notebook of stacked cells — Markdown, LaTeX, SageMath, Python, Macaulay2, Polymake, Oscar, Z3, Dafny, Verilog, and Lean 4 — and executable cells run as local processes on your machine.

This guide covers installation, running the app, using the workspace, configuring runtimes, and troubleshooting.

---

## 1. Requirements

Tau is currently developed and tested on macOS (Apple Silicon).

Install these first:

- **Node.js 22.18+** (or a later LTS) and npm
- **Rust** via `rustup`
- **Xcode Command Line Tools**
- **Tauri v2 prerequisites**: <https://tauri.app/start/prerequisites/>

Optional runtimes, depending on which cell types you use:

- **SageMath** — provides the `sage` command
- **Python 3** — provides the `python3` command
- **Macaulay2** — provides the `M2` command
- **Polymake** — provides the `polymake` command
- **Julia + Oscar** — provides the `julia` command with the Oscar package
- **Z3** — provides the `z3` command
- **Dafny** — provides the `dafny` command
- **Icarus Verilog** — provides the `iverilog` and `vvp` commands
- **Lean 4** — provides the `lean` command; use a Lake project for Mathlib
- **LaTeX** — provides `pdflatex` (MacTeX installs it at `/Library/TeX/texbin/pdflatex`)

Check your tools:

```bash
node --version
npm --version
cargo --version
which sage
which python3
which julia
which z3
which dafny
which iverilog
which vvp
which lean
which pdflatex
```

Missing optional runtimes are fine. Tau still works for Text, Markdown, and LaTeX preview; the footer shows how many runtimes are ready, and **Settings → Runtimes** shows which ones are detected.

---

## 2. Run the app

### Install the downloaded app

The macOS build is distributed for free through GitHub Releases. It is unsigned and not notarized (Apple notarization requires a paid Developer Program membership), so macOS may block the first launch. Approve it once with either:

- Right-click (Control-click) `Tau.app` → **Open** → **Open**, or
- **System Settings → Privacy & Security → Open Anyway**, or
- `xattr -dr com.apple.quarantine /Applications/Tau.app`

Use **⌘K → Check for updates** (or **Check for updates** in the left pane) to install newer versions. Updates are signed with a free Tauri updater key, so no Apple enrollment is needed.

### Development mode

From the repository root:

```bash
npm install
npm run tauri dev
```

This starts Vite, compiles the Rust backend, and opens the Tau desktop window.

The first Rust build can take several minutes. Later launches are much faster.

### Production build

```bash
TAURI_SIGNING_PRIVATE_KEY="$HOME/.tauri/tau-updater.key" npm run tauri build
```

The updater key is required because release builds also produce signed updater artifacts. The key lives outside the repository at `~/.tauri/tau-updater.key`; never commit it.

The macOS app and installer are written under:

```text
src-tauri/target/release/bundle/
```

A typical macOS output looks like:

```text
src-tauri/target/release/bundle/macos/Tau.app
src-tauri/target/release/bundle/dmg/Tau_1.2.2_aarch64.dmg
```

Open the built app with:

```bash
open src-tauri/target/release/bundle/macos/Tau.app
```

### Browser-only frontend development

For UI work that does not need native dialogs or local execution:

```bash
npm run dev
```

Open <http://127.0.0.1:1420>. Native Open/Save falls back to a file picker/download in this mode, and Sage/Python/Macaulay2/Polymake/Lean/LaTeX commands are unavailable.

### Checks and tests

```bash
npm run typecheck   # TypeScript
npm run check       # TypeScript + cargo check
npm run test:rust   # Rust unit tests
npm run test:lib    # Pure TypeScript helpers (Node 22.18+)
npm run test:ui     # React component smoke tests (Vitest + jsdom)
npm run build       # frontend production build
```

---

## 3. First launch

1. Start Tau with `npm run tauri dev`.
2. Open **Settings** from the left pane.
3. Set the executable paths for the runtimes you use. For Mathlib, also set the **Lean project directory** with the folder button or by typing the path. The line below the field shows whether Tau is in **Core Lean mode** or using a **Lake project**, and whether Mathlib was detected.
4. Close Settings. The footer and **Settings → Runtimes** update automatically.
5. Start from the **Start with** panel (proof sketch, calculation, ideal, polytope, Oscar, SMT solver, verified method, hardware simulation, script, notes), load the **Example notebook**, or type in the first cell. Then use **Run** for SageMath/Python/Macaulay2/Polymake/Oscar/Z3/Dafny/Verilog/Lean or **Compile** for LaTeX.
6. Save with **Save** or `⌘S`.

Runtime settings are remembered on this device.

---

## 4. Workspace overview

Tau uses a docked left pane and one broad notebook column:

- **Left pane** — the Tau brand, **Add cell**, a filterable cell outline, view toggles (reading mode, cell spacing), recent notebooks, and workspace actions (new notebook, theme, Settings, updates). It stays fixed to the left edge while the notebook scrolls, and can be collapsed to an icon rail or resized by dragging its right edge.
- **Top bar** — editable document title, cell count, save state, and document actions (command palette, find, shortcut sheet, Save, Open, Undo/Redo, Run all/Stop all, Export `.tex`, Compile PDF, Open PDF). On narrow windows the action labels collapse to icons.
- **Cells** — every cell is stacked vertically and uses the full notebook width. Each cell has a compact header, editor, preview, and output.

When the notebook is empty, a **Start with** panel offers starter templates (proof sketch, calculation, ideal, polytope, Oscar, SMT solver, verified method, hardware simulation, script, notes) alongside quick actions for opening a file, adding a cell, or opening the command palette. In the desktop app it also lists your recently opened notebooks. A small first-run hint above the notebook summarizes the core gestures and can be dismissed.

The cells in this build are **Text**, **Markdown**, **LaTeX**, **SageMath**, **Python**, **Macaulay2**, **Polymake**, **Oscar**, **Z3**, **Dafny**, **Verilog**, and **Lean 4**.

### Notebook cells

Every cell is always visible and editable in the single main pane. Cells are shown in document order with a number (`#1`, `#2`, …); the cell you last interacted with is highlighted, and the left-pane outline marks it too.

- **Run** appears on SageMath, Python, Macaulay2, Polymake, Oscar, Z3, Dafny, Verilog, and Lean 4 cells. While a cell is running, the same button becomes **Cancel**, which stops that subprocess immediately. A status chip shows Running, OK, or Error, plus the last run time. If you edit a cell after running it, a **Changed** chip appears instead.
- **Run all** in the top bar executes every executable cell in document order; **Stop all** cancels the current cell and stops the queue. The `…` menu also offers Run from here and Run above. When any cell has changed since its last run, the status bar shows a **Run changed** action and the palette gains **Run changed cells**.
- If a cell fails, a **Settings** button appears next to its status and opens the matching settings tab (Lean, LaTeX, or runtimes).
- **Compile** appears on LaTeX cells and compiles just that cell.
- Use the **eye** button in a cell header to hide or show its source. When the source is hidden, the header and the preview are merged so the preview uses the freed space.
- Click the **OUTPUT** chip in the header to collapse or expand that cell's output. When collapsed, only the chip remains instead of a full output header.
- Use the chevron at the left of a cell header to collapse the entire cell to one line; the collapsed state is remembered.
- Drag the **grip handle** at the left of a cell header to move the cell above or below another cell, or press and hold anywhere on the header and drag. The `…` menu also has **Move up** / **Move down**, and the focused grip handle responds to `↑` / `↓`.
- Click anywhere on a cell header (away from its buttons) to collapse or expand the cell.
- For Markdown and LaTeX cells, the header layout button switches the editor and preview between **side by side** and **stacked** (editor above preview). The default for new cells is set in Settings → Advanced.
- Open the **…** menu for Run from here, Run above, Duplicate, Copy source, Copy as Markdown, Copy output, Clear output, and Delete. Deleting or clearing output shows an Undo toast. To change a cell's type, use the type dropdown in its header.
- Use the **Undo** and **Redo** buttons (or `⌘Z` / `⇧⌘Z` outside a text editor) for structural changes.
- `⇧↵` (or `⌘↵`) runs or compiles the focused cell.
- The editor indents with `Tab` and outdents with `⇧Tab`; brackets and quotes pair automatically; `Enter` keeps indentation and continues Markdown lists and blockquotes. In Markdown cells, `⌘B` and `⌘I` wrap the selection in bold or italic markers.
- Lean errors are shown as clickable diagnostics; select one to jump to its line in the source, or use the copy button beside it. The header's issue badge jumps straight to the first diagnostic. Raw compiler output stays available under **Raw output**.
- Output supports ANSI colors, line-wrap toggling (remembered), resizing, and copying. Long output is shortened to a preview with a **Show all** action, and the expand control reveals the full text.

The **light/dark** toggle is in the left pane. Your choice is remembered on this device.

### Inserting cells

Click **Add cell** in the left pane (or **+ Add cell** below the last cell) to append a new **Text** cell. To insert at a specific position, hover between two cells (or above the first) and click the **+** divider.

A new cell starts as Text. To change its type, use the kind dropdown in the cell header (it shows the current type with a chevron) and choose Markdown, LaTeX, SageMath, Python, Macaulay2, Polymake, Oscar, Z3, Dafny, Verilog, or Lean 4. The source is kept when you switch types.

### Saving and opening

- **Open** (`⌘O`) uses a native file picker for `.tau` and `.json` files.
- **Save** (`⌘S`) opens a native save dialog. The title becomes the suggested filename.
- **New notebook** creates a blank notebook with a single empty cell; the starter panel appears there, with recently opened notebooks listed in the desktop app.
- **Export** commands in the palette write the notebook as Markdown (source and outputs), export a run log with status and elapsed time, export LaTeX source, or compile a PDF.
- **Autosave** (palette → *Enable autosave*) writes changes to the current `.tau` file after a short pause. Saves are atomic. Draft recovery still protects unsaved new notebooks.
- **Print / Save as PDF** (`⌘P`) prints the notebook as a document; choose “Save as PDF” in the print dialog to export a PDF.
- The notebook header shows **Local notebook**, **Unsaved changes**, or the saved filename, with a brief **Saved** confirmation after writing.
- Opening a notebook with executable cells starts **untrusted**: a banner asks you to trust it before code can run.
- Closing the window with unsaved changes asks for confirmation (Tauri); in a browser tab the standard unload warning applies.

---

## 5. Working with cells

### Markdown cells

The preview supports a deliberately small, safe subset:

- Headings (`#`, `##`, …)
- Paragraphs
- Bullet and numbered lists
- Blockquotes
- Fenced code blocks
- `**bold**`, `*italic*`, `__bold__`, `_italic_`
- Inline code with backticks
- Inline math with `$...$` or `\(...\)`
- Display math with `$$...$$` or `\[...\]`

Raw HTML is escaped, never executed. Links are not rendered as clickable links in the MVP.

### LaTeX cells

LaTeX cells are for mathematical text and display math:

```latex
Let $M$ be a matroid on ground set $E$. Its rank function satisfies

\[ r(A) \leq |A|, \qquad A \subseteq E. \]
```

The live preview renders inline and display math with KaTeX. It is not a full LaTeX compiler; ordinary text is shown as text.

Available actions:

- **Compile** (on a LaTeX cell) — compiles that cell into a PDF in the system temporary directory.
- **Export .tex** (notebook header) — saves all LaTeX cells as one `.tex` file.
- **Compile PDF** (notebook header) — compiles all LaTeX cells into one PDF.
- **Open PDF** — appears after a successful compile and opens the generated PDF.

Markdown and code cells are not included in the PDF yet.

### SageMath cells

Write normal Sage/Python source:

```python
M = matroids.Uniform(2, 4)
print("Matroid:", M)
print("Bases:", M.bases())
print("Rank:", M.rank())
```

Click **Run** or press `⇧↵` (or `⌘↵`). Tau runs Sage in a persistent session (with the Sage preparser) and shows stdout/stderr in the cell's output panel. Variables and functions persist between cells and between runs in the same notebook. Use **Restart code session** in the palette to clear them.

`show()` is rendered: 2D plots appear as images, 3D plots appear as interactive in-app scenes (drag to rotate, scroll to zoom), and mathematical objects appear as typeset LaTeX. 3D scenes are drawn by Tau's own viewer, so they stay interactive offline and never run HTML or scripts from the runtime.

### Python cells

Python cells run with the configured `python3` executable:

```python
from fractions import Fraction

values = [Fraction(1, k) for k in range(1, 5)]
print("Sum:", sum(values))
```

Click **Run** or press `⇧↵` (or `⌘↵`). Tau runs Python in a persistent session and shows stdout/stderr in the cell's output panel. Variables and functions persist between cells and between runs in the same notebook. Use **Restart code session** in the palette to clear them.

### Macaulay2 cells

Macaulay2 cells run with the configured `M2` executable:

```m2
R = QQ[x,y]
I = ideal(x^2 - y, y^3)
<< "Ideal: " << I << endl
```

Click **Run** or press `⇧↵` (or `⌘↵`). Tau keeps a persistent Macaulay2 session, so rings, ideals, and variables carry over between cells and runs. Cells use script semantics: use `print` or `<< value << endl` to show values. Use **Restart code session** to clear the session.

### Polymake cells

Polymake cells run with the configured `polymake` executable:

```perl
$c = cube(3);
print $c->FACETS;
```

Click **Run** or press `⇧↵` (or `⌘↵`). Tau keeps a persistent Polymake session started with the polytope application, so variables and loaded applications carry over between cells and runs. Use global variables (`$c`, not `my $c`) when a value should persist across lines; `my` is scoped to one line or block. Use **Restart code session** to clear the session.

### Oscar cells

Oscar cells run through Julia with the configured `julia` executable:

```julia
using Oscar
R, (x, y) = polynomial_ring(QQ, ["x", "y"])
f = x^2 - y
g = x * y
println("gcd = ", gcd(f, g))
```

Click **Run** or press `⇧↵` (or `⌘↵`). Tau keeps a persistent Julia session and runs `julia --startup-file=no` with Tau's cell driver. Install Oscar into that Julia with `using Pkg; Pkg.add("Oscar")`. Start cells with `using Oscar`; the package stays loaded and definitions persist between cells and runs. Loading Oscar takes several seconds the first time, but later cells reuse the session. Use **Restart code session** to clear it.

### Z3 cells

Z3 cells run with the configured `z3` executable and contain SMT-LIB2:

```smt2
(declare-const x Int)
(declare-const y Int)
(assert (= (+ x y) 10))
(assert (> x y))
(check-sat)
(get-model)
```

Click **Run** or press `⇧↵` (or `⌘↵`). Z3 runs in a persistent solver session: declarations and assertions from earlier cells carry over, and each run appends to the same solver. Use **Restart code session** to start from a fresh solver. Re-running a cell that declares the same constant reports an “already declared” error; put `(reset)` in a cell to clear the solver yourself.

### Dafny cells

Dafny cells run with the configured `dafny` executable:

```dafny
method Inc(x: int) returns (y: int)
  ensures y == x + 1
{
  y := x + 1;
}
```

Click **Run** or press `⇧↵` (or `⌘↵`). Tau writes the source to a temporary `.dfy` file and runs `dafny verify <file>`. Earlier successful, unchanged Dafny cells are prepended as context, so declarations and lemmas carry forward. Each run is a fresh verification (Dafny has no persistent session).

### Verilog cells

Verilog cells run with the configured `iverilog` executable:

```verilog
module main;
  initial begin
    $display("hello %0d", 2 + 2);
    $finish;
  end
endmodule
```

Click **Run** or press `⇧↵` (or `⌘↵`). Tau writes the source to a temporary `.v` file, compiles it with `iverilog -g2012`, and then simulates it with `vvp` (resolved next to `iverilog` when possible). `$display` output and the `$finish` message appear in the cell output; compile errors are reported without running the simulation. Earlier successful, unchanged Verilog cells are prepended as context, so helper modules carry forward. Each run is a fresh compile and simulation (Verilog has no persistent session).

### Lean 4 cells

Write a Lean file body. The built-in cell uses core Lean so it runs without Mathlib:

```lean
example (n : ℕ) : n + 0 = n := by
  simp
```

Click **Run** or press `⇧↵` (or `⌘↵`). Tau starts a Lean language server and keeps it running for the notebook, so imports stay loaded between cells.

- With **Lean project directory** set to a Lake project, Tau starts `lake env lean --server` from that directory.
- Without a project directory, Tau starts `lean --server` directly.
- Mathlib imports require a project where Mathlib is already installed.
- Earlier Lean cells that ran successfully and are unchanged are prepended as context (with imports hoisted), so definitions and theorems carry forward. The server reuses the unchanged prefix, so Mathlib does not reload for every cell. Diagnostics are mapped back to the current cell's line numbers.
- Use **Restart code session** to stop the server and start fresh.

### Setting up Mathlib

If `import Mathlib` fails or Mathlib is not detected in **Settings**:

```bash
# Create a new Lake project with the Mathlib template
lake new my-mathlib-project math
cd my-mathlib-project

# Download dependencies, then fetch prebuilt Mathlib oleans
lake update
lake exe cache get
```

Then in Tau **Settings**, set **Lean project directory** to the full path of `my-mathlib-project`. The **Mathlib project** status should become detected after the automatic runtime check.

If you already have a Lake project, run `lake update` and `lake exe cache get` inside it and confirm it builds:

```bash
cd /path/to/your/project
lake build
```

### Input, output, and the document flow

Cells read as one continuous math notebook: prose and LaTeX render in place, and code cells show their source or their result. Use the **Input / Output** toggle (or `⌥↵`) on a code, Markdown, or LaTeX cell to swap between source and result. Running or compiling a cell shows its result in place; you can toggle back to the source at any time (double-clicking a rendered result also opens the editor).

### Output panel

Each executable cell shows stdout and stderr, rich displays (plots, LaTeX, 3D scenes), the run state, and a copy button. Output is streamed while the cell runs, and the elapsed timer updates live. Outputs are stored with the document when you save; restored outputs are marked **previous session** until the cell runs again. If a run times out, the output explains that the process was stopped.

Output tools: copy, toggle line wrapping, expand/collapse long output, and clear. In the header, **Changed** means the cell was edited since its last run, and **Stale** means an earlier cell in the same session changed after this one ran. **Restart session** in the status bar clears Python, SageMath, Macaulay2, Polymake, Oscar, Z3, and Lean memory. The command palette also offers **Restart <runtime> session** to reset just one runtime.

---

## 6. Settings

Open Settings from **Runtime settings** in the left pane. Each runtime has its own tab (SageMath, Python, Macaulay2, Polymake, Oscar, Z3, Lean, Dafny, Verilog), followed by LaTeX and Advanced.

| Setting | Meaning | Examples |
| --- | --- | --- |
| **SageMath executable** | `sage` command or full path | `sage`, `/opt/homebrew/bin/sage`, `/opt/local/bin/sage` |
| **Python executable** | `python3` command or full path | `python3`, `/opt/homebrew/bin/python3` |
| **Macaulay2 executable** | `M2` command or full path | `M2`, `/opt/homebrew/bin/M2` |
| **Polymake executable** | `polymake` command or full path | `polymake`, `/opt/homebrew/bin/polymake` |
| **Julia (Oscar) executable** | `julia` command or full path | `julia`, `/opt/homebrew/bin/julia`, `~/.juliaup/bin/julia` |
| **Z3 executable** | `z3` command or full path | `z3`, `/opt/homebrew/bin/z3` |
| **Lean executable** | `lean` command or full path | `lean`, `/Users/you/.elan/bin/lean` |
| **Dafny executable** | `dafny` command or full path | `dafny`, `/opt/homebrew/bin/dafny` |
| **Icarus Verilog executable** | `iverilog` command or full path | `iverilog`, `/opt/homebrew/bin/iverilog` |
| **Lean project directory** | Optional Lake project directory | `/Users/you/mathlib-project` |
| **LaTeX engine** | `pdflatex` command or full path | `pdflatex`, `/Library/TeX/texbin/pdflatex` |
| **Execution timeout** | Seconds before a subprocess is stopped | `120` default, `3600` maximum |
| **Show expression values** | Display the last value in Macaulay2 and Oscar cells | Off by default |
| **Restricted mode** | macOS: deny network access to code cells | Off by default |

Tau probes each executable for its version and shows **Detected** or **Not detected**, plus the version and resolved path. It also checks the configured Lean project for Mathlib at `<project>/.lake/packages/mathlib` and shows a **Mathlib project** status. **Recheck runtimes** probes again, and **Copy diagnostics** in the palette copies a support report.

**Reset defaults** restores the built-in paths and timeout.

Because Tau is launched as a desktop app, it may not inherit your shell's `PATH`. If a runtime works in Terminal but not in Tau, paste its full path into Settings.

---

## 7. Keyboard shortcuts

| Shortcut | Action |
| --- | --- |
| `⌘K` | Open the command palette |
| `⌘F` | Find in sources and outputs |
| `⌘G` / `⇧⌘G` | Next or previous search match |
| `?` or `⌘/` | Show the shortcut sheet |
| `⌘S` | Save notebook |
| `⌘O` | Open notebook |
| `⌘P` | Print / Save as PDF |
| `⇧↵` / `⌘↵` | Run the focused SageMath/Python/Macaulay2/Polymake/Oscar/Z3/Dafny/Verilog/Lean cell, or compile the focused LaTeX cell |
| `Tab` / `⇧Tab` | Indent or outdent in the editor |
| `⌘B` / `⌘I` | Bold or italic in a Markdown cell |
| `⌘Z` | Undo the last structural change (outside a text editor) |
| `⇧⌘Z` | Redo |
| `⌥⌘↑` / `⌥⌘↓` | Move the focused cell up or down |
| `⌥⌘K` / `⌥⌘J` | Focus the previous or next cell |
| `⇧⌘D` | Duplicate the focused cell |
| `Esc` | Close a dialog, search, or Settings |

On non-macOS platforms, use `Ctrl` instead of `⌘` and `Alt` instead of `⌥`.

---

## 8. The `.tau` file format

A `.tau` file is UTF-8 JSON:

```json
{
  "format": "tau",
  "version": 1,
  "title": "My research notes",
  "cells": [
    {
      "id": "c1",
      "kind": "markdown",
      "source": "# Notes\n\nSome exposition."
    },
    {
      "id": "c2",
      "kind": "latex",
      "source": "\\[x^2+y^2=z^2\\]"
    },
    {
      "id": "c3",
      "kind": "sage",
      "source": "print(2+2)"
    },
    {
      "id": "c4",
      "kind": "python",
      "source": "print(sum(range(10)))"
    },
    {
      "id": "c5",
      "kind": "lean",
      "source": "example : 2 + 2 = 4 := by norm_num"
    }
  ]
}
```

Cell kinds are `text`, `markdown`, `latex`, `sage`, `python`, `macaulay2`, `polymake`, `oscar`, `z3`, `lean`, `dafny`, and `verilog`.

When opening a file, Tau:

- rejects non-JSON files and files whose `format` is not `"tau"`;
- rejects unsupported versions;
- repairs missing titles and missing/duplicate cell IDs;
- treats unknown cell kinds as Markdown;
- ensures the document has at least one cell.

Transient run status is not saved. Last outputs are retained in the saved document.

You can hand-edit `.tau` files with any text editor as long as the JSON remains valid.

---

## 9. Suggested workflow

1. Start with a Markdown cell for the problem statement.
2. Add a LaTeX cell for definitions and display math.
3. Add a SageMath cell to experiment and compute examples.
4. Add a Python cell for general-purpose computation.
5. Add a Macaulay2 cell for commutative algebra, or a Polymake cell for polytopes.
6. Add a Lean cell for the formal statement or proof.
7. Drag the grip handle to reorder cells as the argument develops.
8. Save the document as `.tau`.
9. Compile individual LaTeX cells or the whole LaTeX document to PDF.

---

## 10. Troubleshooting

### A runtime says “Not detected”

1. Confirm it works in Terminal:
   ```bash
   sage --version
   python3 --version
   lean --version
   pdflatex --version
   ```
2. Find the full path:
   ```bash
   which sage
   which python3
   which lean
   which pdflatex
   ```
3. Paste that path into Settings.
4. Close and reopen Settings, or wait for the automatic re-check.

Common macOS paths:

- Homebrew SageMath: `/opt/homebrew/bin/sage`
- MacPorts SageMath: `/opt/local/bin/sage`
- Homebrew Python: `/opt/homebrew/bin/python3`
- elan Lean: `/Users/<you>/.elan/bin/lean`
- MacTeX: `/Library/TeX/texbin/pdflatex`

### Lean cannot find Mathlib / Mathlib is not detected

Tau does not install Mathlib for you. It uses the Lake project configured in **Settings → Lean project directory**.

1. Create or enter a Lake project that depends on Mathlib:
   ```bash
   lake new my-mathlib-project math
   cd my-mathlib-project
   lake update
   lake exe cache get
   ```
2. Confirm Mathlib is present:
   ```bash
   ls .lake/packages/mathlib/Mathlib.lean
   ```
3. Confirm the project works outside Tau:
   ```bash
   cd /path/to/project
   printf 'import Mathlib\n#check Nat.add_comm\n' > Test.lean
   lake env lean Test.lean
   ```
4. Set **Lean project directory** in Tau Settings to the project root, for example `/Users/you/my-mathlib-project`.
5. Wait for the runtime re-check. The **Mathlib project** status in Settings should become detected.

Other things to check:

- The directory must contain `lakefile.lean` or `lakefile.toml`.
- Run `lake update` after changing dependencies; `.lake/packages/mathlib` should exist.
- If `lake` itself is not on Tau's PATH, launch Tau from a terminal or make sure your Lean/elan installation is available to the app.
- Mathlib-heavy files can take longer than the default timeout. Increase **Execution timeout** in Settings.

### A cell was stopped after the timeout

The process exceeded the configured timeout and was terminated. Increase **Execution timeout** for slow computations or proofs, or optimize the cell.

### PDF compilation fails

- Confirm `pdflatex --version` works.
- Set the full path to the engine in Settings if needed.
- Fix LaTeX errors shown in the output panel.
- Only LaTeX cells are included in the PDF.

### The app builds but the window is blank

- Run `npm run build` and check for TypeScript errors.
- Run `npm run tauri dev` from a terminal so you can see Vite/Rust output.
- Ensure `npm install` completed successfully.

### “File is not a Tau document”

The file's JSON must contain `"format": "tau"`. A plain `.json` file is not automatically a Tau document.

---

## 11. Security

Tau executes SageMath, Python, Macaulay2, Polymake, Oscar, Z3, Dafny, Verilog, and Lean with your current OS user permissions. It is **not** a sandbox.

- Opened notebooks start untrusted; only run code after you choose **Trust notebook**.
- Treat executable cells like terminal commands.
- Only open and run `.tau` documents you trust.
- Do not run untrusted Sage, Python, Macaulay2, Polymake, Oscar, Z3, Dafny, Verilog, or Lean source.
- Review a document before pressing **Run**.
- Be especially careful with Lean project directories, since `lake env` runs commands from that project.
- **Restricted mode** (Settings → Advanced, macOS) blocks network access for code cells, but does not restrict file access. It is a best-effort guard, not a sandbox.

---

## 12. Current limitations

- LaTeX export only includes LaTeX cells.
- The Markdown/LaTeX preview is a small subset, not a full renderer.
- Every executable runtime except Dafny and Verilog keeps a persistent session per notebook: SageMath, Python, Macaulay2, Polymake, Oscar, and Z3 through their own interpreters, and Lean 4 through its language server. Dafny and Verilog reuse earlier successful cells as context. Sessions reset on new/open, timeout, cancel, or **Restart code session**.
- Restricted mode limits network access only; it is not a filesystem sandbox.
- Settings are per-device, not stored in the document.
