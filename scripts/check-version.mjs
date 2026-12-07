#!/usr/bin/env node
// Keep the app version identical everywhere it is declared. A mismatch between
// package.json (shown in the UI and used by the updater) and the Tauri/Cargo
// metadata (used for the bundle and release) produces confusing builds.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (path) => readFileSync(join(root, path), 'utf8');

const packageJson = JSON.parse(read('package.json'));
const tauriConfig = JSON.parse(read('src-tauri/tauri.conf.json'));
const cargoVersion = read('src-tauri/Cargo.toml').match(
  /^version\s*=\s*"([^"]+)"/m,
)?.[1];

const sources = [
  ['package.json', packageJson.version],
  ['src-tauri/tauri.conf.json', tauriConfig.version],
  ['src-tauri/Cargo.toml', cargoVersion],
];

const missing = sources.filter(([, version]) => !version);
if (missing.length > 0) {
  console.error(`Could not read a version from: ${missing.map(([file]) => file).join(', ')}`);
  process.exit(1);
}

const [referenceFile, referenceVersion] = sources[0];
const mismatched = sources.filter(([, version]) => version !== referenceVersion);
if (mismatched.length > 0) {
  console.error(`Version mismatch (expected ${referenceVersion} from ${referenceFile}):`);
  for (const [file, version] of sources) {
    console.error(`  ${file}: ${version}`);
  }
  process.exit(1);
}

console.log(`Versions agree: ${referenceVersion}`);
