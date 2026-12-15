# Contributing to Tau

Thanks for helping. Tau is a local-first Tauri + React notebook, so changes
usually touch both `src/` (TypeScript UI) and `src-tauri/` (Rust backend).

## Setup

```bash
npm install
npm run tauri dev
```

Node 22.18+ (see `.nvmrc` for the version CI uses) and a Rust toolchain are
required; see the README for the runtime prerequisites (SageMath, Lean, and
friends are optional and only needed to exercise their cells).

## Before opening a pull request

Run the same checks CI runs:

```bash
npm run version:check
npm run typecheck
npm run lint
npm run build
npm run test:lib
npm run test:ui
cargo fmt --manifest-path src-tauri/Cargo.toml
cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings
cargo test --manifest-path src-tauri/Cargo.toml
```

Bump the version in `package.json`, `src-tauri/tauri.conf.json`, and
`src-tauri/Cargo.toml` together (`npm run version:check` enforces this) and add
a CHANGELOG entry for user-visible changes.

## Style

- TypeScript: strict mode; keep new helpers pure and unit-testable.
- Rust: `cargo fmt`; prefer returning `Result` over panicking.
- Keep behavior local-first: never add a network dependency for core editing.

## Commit messages

Short imperative summaries ("fix: ...", "add: ...") are appreciated but not
enforced.
