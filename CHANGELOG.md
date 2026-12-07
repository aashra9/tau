# Changelog

## 1.2.2

Security and reliability hardening:

- Sandboxed SVG output as an image and hid saved rich HTML output in untrusted notebooks.
- Restricted document reads/writes by extension and size, and limited PDF opening to Tau's own exports.
- Bounded persistent-session and LSP input so a runaway process cannot exhaust memory.
- Moved recovery drafts to IndexedDB with a localStorage fallback and a clear storage-full warning.
- Made document PDF compilation cancellable and gated it behind notebook trust.
- Bound notebook compilation to the run so stale results cannot overwrite newer output.
- Added a version-consistency check and a CI workflow covering type-checking, tests, formatting, and Rust tests.
- Improved Settings tab accessibility with keyboard navigation and ARIA relationships.
- Made large notebooks more responsive by deferring offscreen cell layout and paint.
- Corrected the Node.js requirement, runtime-session documentation, and example cell ids.

## 1.2.1

- Added Verilog cells (Icarus Verilog compile + `vvp` simulation) and Dafny cells.
- Added persistent sessions for Macaulay2, Polymake, Oscar, Z3, and Lean, plus per-runtime restarts.
- Added native interactive 3D output and rich Sage `show()` displays.
- Refreshed the interface with IBM Plex typography and a teal accent palette.
- Simplified cell creation: new cells start as Text, with the type dropdown in the header.
- Gave every runtime its own Runtime settings tab.
- Added free, GitHub Releases-based update checking.
