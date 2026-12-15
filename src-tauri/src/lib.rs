use std::time::Duration;

use serde::{Deserialize, Serialize};

mod commands;
mod documents;
mod drivers;
mod kernels;
mod process;
mod tools;

#[cfg(test)]
mod tests;

use documents::{clear_pdf_exports, sweep_stale_pdf_exports};
use kernels::reset_kernels;

const DEFAULT_TIMEOUT_SECS: u64 = 120;
const MAX_TIMEOUT_SECS: u64 = 3_600;
/// Cap on captured/streamed output so a runaway print loop cannot exhaust memory.
const MAX_OUTPUT_BYTES: usize = 2_000_000;
/// Appended to a stream that exceeded the capture cap, so truncation is visible.
const OUTPUT_TRUNCATED_MARKER: &[u8] = b"\n[output truncated at 2 MB]\n";
/// Cap on one line from a persistent session. A child that prints a huge line
/// without a newline must not be able to grow the reader without bound.
const MAX_SESSION_LINE_BYTES: usize = 4 * 1024 * 1024;
/// Cap on a single LSP frame. Language servers never send legitimate frames
/// this large, and an untrusted `Content-Length` must not request an arbitrary
/// allocation.
const MAX_LSP_FRAME_BYTES: usize = 16 * 1024 * 1024;
/// Cap on LSP header lines, so a server cannot keep sending non-terminating
/// headers.
const MAX_LSP_HEADER_BYTES: usize = 8 * 1024;
/// Refuse to read notebooks larger than this before allocating the whole file.
const MAX_DOCUMENT_BYTES: u64 = 64 * 1024 * 1024;
/// Notebook files Tau is willing to read.
const READ_DOCUMENT_EXTENSIONS: &[&str] = &["tau", "json"];
/// Files Tau is willing to write (notebooks and Markdown/LaTeX exports).
const WRITE_DOCUMENT_EXTENSIONS: &[&str] = &["tau", "json", "tex", "md"];
/// How long a runtime's `--version` probe may run before it is killed.
const TOOL_PROBE_TIMEOUT: Duration = Duration::from_secs(10);

#[derive(Serialize, Deserialize, Clone)]
struct Display {
    mime: String,
    data: String,
}

#[derive(Serialize)]
struct RunResult {
    stdout: String,
    stderr: String,
    success: bool,
    timed_out: bool,
    cancelled: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pdf_path: Option<String>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    displays: Vec<Display>,
}

impl RunResult {
    fn new(stdout: String, stderr: String, success: bool, timed_out: bool) -> Self {
        Self {
            stdout,
            stderr,
            success,
            timed_out,
            cancelled: false,
            pdf_path: None,
            displays: Vec::new(),
        }
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // Clean up PDFs stranded in the temp directory by an earlier crash before
    // this process starts tracking its own exports.
    sweep_stale_pdf_exports();

    let app = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .invoke_handler(tauri::generate_handler![
            commands::run_sage,
            commands::run_python,
            commands::run_macaulay2,
            commands::run_polymake,
            commands::run_oscar,
            commands::run_z3,
            commands::run_lean,
            commands::run_dafny,
            commands::run_verilog,
            documents::compile_latex,
            kernels::cancel_run,
            kernels::reset_kernels,
            kernels::reset_runtime,
            tools::check_tools,
            documents::read_document,
            documents::write_document,
            documents::clear_pdf_exports,
            documents::open_path
        ])
        .build(tauri::generate_context!())
        .expect("error while building Tau");

    app.run(|_, event| {
        if let tauri::RunEvent::Exit = event {
            reset_kernels();
            clear_pdf_exports();
        }
    });
}
