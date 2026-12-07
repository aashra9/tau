use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    io::{BufRead, BufReader, Read, Write},
    path::PathBuf,
    process::{Child, ChildStdin, Command, ExitStatus, Stdio},
    sync::{
        atomic::{AtomicBool, AtomicU64, Ordering},
        mpsc::{self, RecvTimeoutError},
        Arc, LazyLock, Mutex,
    },
    thread,
    time::{Duration, Instant},
};
use tauri::Emitter;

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

/// A lightweight fingerprint of a file on disk, used to detect external edits
/// before an autosave or plain Save overwrites them.
#[derive(Serialize, Deserialize, Clone, PartialEq, Eq, Debug)]
struct FileStamp {
    /// Modification time in nanoseconds since the Unix epoch, kept as a string
    /// so it survives JSON without losing precision in JavaScript.
    modified: String,
    size: u64,
}

/// A subprocess that can be stopped from another Tauri command.
struct RunningProcess {
    child: Arc<Mutex<Child>>,
    cancelled: Arc<AtomicBool>,
    /// Persistent code sessions are interrupted with SIGINT so they can reply
    /// with a traceback before being restarted.
    interruptible: bool,
}

/// Processes started from the UI, keyed by the run id supplied by the frontend.
static RUNNING: LazyLock<Mutex<HashMap<String, Arc<RunningProcess>>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

/// Return the configured executable when it is a non-empty string, otherwise the fallback.
fn resolve_executable(executable: Option<String>, fallback: &str) -> String {
    executable
        .and_then(|value| {
            let trimmed = value.trim();
            (!trimmed.is_empty()).then(|| trimmed.to_string())
        })
        .unwrap_or_else(|| fallback.to_string())
}

/// GUI apps on macOS inherit a minimal PATH from launchd, not the PATH from the
/// user's shell. Merge in the usual tool locations so bare names like `sage`,
/// `lean`, or `pdflatex` resolve for people who installed them with Homebrew,
/// MacPorts, Elan, or a vendor installer.
fn search_path() -> std::ffi::OsString {
    static PATH: LazyLock<std::ffi::OsString> = LazyLock::new(|| {
        let mut dirs: Vec<PathBuf> = std::env::var_os("PATH")
            .map(|value| std::env::split_paths(&value).collect())
            .unwrap_or_default();
        for dir in [
            "/opt/homebrew/bin",
            "/opt/homebrew/sbin",
            "/usr/local/bin",
            "/usr/local/sbin",
            "/opt/local/bin",
            "/opt/local/sbin",
            "/Library/TeX/texbin",
            "/usr/texbin",
        ] {
            dirs.push(PathBuf::from(dir));
        }
        if let Some(home) = std::env::var_os("HOME") {
            let home = PathBuf::from(home);
            dirs.push(home.join(".local/bin"));
            dirs.push(home.join(".cargo/bin"));
            dirs.push(home.join(".elan/bin"));
            // Juliaup installs Julia here; Oscar runs through Julia.
            dirs.push(home.join(".juliaup/bin"));
        }
        // Pip console scripts (such as `z3` from z3-solver) live next to the
        // interpreter that installed them, which is usually not on a GUI app's
        // PATH. Add every installed Python's bin directory.
        for root in [
            PathBuf::from("/Library/Frameworks/Python.framework/Versions"),
            std::env::var_os("HOME")
                .map(|home| PathBuf::from(home).join("Library/Python"))
                .unwrap_or_default(),
        ] {
            let Ok(entries) = std::fs::read_dir(root) else {
                continue;
            };
            let mut bins: Vec<PathBuf> = entries
                .flatten()
                .map(|entry| entry.path().join("bin"))
                .filter(|bin| bin.is_dir())
                .collect();
            bins.sort();
            dirs.extend(bins);
        }
        let mut seen = std::collections::HashSet::new();
        dirs.retain(|dir| seen.insert(dir.clone()));
        std::env::join_paths(dirs).unwrap_or_default()
    });
    PATH.clone()
}

/// A command that can find tools installed outside the GUI's minimal PATH.
fn command(program: &str) -> Command {
    let mut command = Command::new(program);
    command.env("PATH", search_path());
    command
}

/// Catch the common configuration mistakes before spawning. Bare command names
/// are resolved through PATH, so only explicit paths can be inspected here.
fn check_executable(program: &str) -> Result<(), String> {
    if !program.contains('/') {
        return Ok(());
    }
    let path = PathBuf::from(program);
    if path.is_dir() {
        return Err(format!(
            "`{program}` is a directory, not an executable. Point Settings at the executable file."
        ));
    }
    if !path.exists() {
        return Err(format!(
            "`{program}` does not exist. Check the path in Settings."
        ));
    }
    Ok(())
}

fn execution_timeout(seconds: Option<u64>) -> Duration {
    Duration::from_secs(
        seconds
            .unwrap_or(DEFAULT_TIMEOUT_SECS)
            .clamp(1, MAX_TIMEOUT_SECS),
    )
}

/// macOS: wrap a command in `sandbox-exec` with network access denied.
/// This is a best-effort guard, not a full sandbox: file access stays as-is.
fn apply_sandbox(command: &mut Command, restricted: Option<bool>) {
    if restricted != Some(true) {
        return;
    }
    #[cfg(target_os = "macos")]
    {
        let program = command.get_program().to_owned();
        let args: Vec<std::ffi::OsString> = command.get_args().map(|arg| arg.to_owned()).collect();
        let envs: Vec<(std::ffi::OsString, Option<std::ffi::OsString>)> = command
            .get_envs()
            .map(|(key, value)| (key.to_owned(), value.map(|value| value.to_owned())))
            .collect();
        let current_dir = command.get_current_dir().map(|dir| dir.to_owned());

        let mut sandboxed = Command::new("/usr/bin/sandbox-exec");
        sandboxed
            .arg("-p")
            .arg("(version 1)(allow default)(deny network*)")
            .arg(&program)
            .args(&args);
        for (key, value) in envs {
            match value {
                Some(value) => {
                    sandboxed.env(key, value);
                }
                None => {
                    sandboxed.env_remove(key);
                }
            }
        }
        if let Some(dir) = current_dir {
            sandboxed.current_dir(dir);
        }
        *command = sandboxed;
    }
    #[cfg(not(target_os = "macos"))]
    let _ = command;
}

/// Stream a chunk of a running cell to the frontend. Best-effort: a closed
/// window must never break execution.
fn emit_run_output(app: &tauri::AppHandle, run_id: Option<&str>, stream: &str, text: &str) {
    if text.is_empty() {
        return;
    }
    let payload = serde_json::json!({
        "runId": run_id.unwrap_or_default(),
        "stream": stream,
        "text": text,
    });
    let _ = app.emit("tau-run-output", payload);
}

/// Read a pipe in fixed-size chunks, streaming complete lines and returning at
/// most `MAX_OUTPUT_BYTES` once the pipe closes.
///
/// The read loop is deliberately chunked rather than line-based: `read_until`
/// will grow without bound when a child writes a very long line with no
/// newline. Past the cap we keep draining (so the child never blocks on a full
/// pipe) but stop capturing and streaming, then append a truncation marker.
fn drain_pipe<R: Read>(
    pipe: R,
    app: Option<tauri::AppHandle>,
    run_id: Option<String>,
    stream: &'static str,
    tx: mpsc::Sender<Vec<u8>>,
) {
    let mut reader = BufReader::new(pipe);
    let capture_limit = MAX_OUTPUT_BYTES.saturating_sub(OUTPUT_TRUNCATED_MARKER.len());
    let mut all = Vec::with_capacity(64 * 1024);
    let mut pending = Vec::new();
    let mut chunk = [0u8; 8192];
    let mut truncated = false;

    loop {
        match reader.read(&mut chunk) {
            Ok(0) => break,
            Ok(read) => {
                let data = &chunk[..read];
                if !truncated {
                    let room = capture_limit.saturating_sub(all.len());
                    let take = room.min(data.len());
                    all.extend_from_slice(&data[..take]);
                    if take < data.len() {
                        truncated = true;
                        pending.clear();
                        continue;
                    }

                    // Emit complete lines as they arrive so the UI stays live.
                    pending.extend_from_slice(data);
                    while let Some(position) = pending.iter().position(|byte| *byte == b'\n') {
                        if let Some(app) = &app {
                            emit_run_output(
                                app,
                                run_id.as_deref(),
                                stream,
                                &String::from_utf8_lossy(&pending[..=position]),
                            );
                        }
                        pending.drain(..=position);
                    }
                }
            }
            Err(_) => break,
        }
    }

    // Flush a trailing line that did not end in a newline.
    if !truncated && !pending.is_empty() {
        if let Some(app) = &app {
            emit_run_output(
                app,
                run_id.as_deref(),
                stream,
                &String::from_utf8_lossy(&pending),
            );
        }
    }
    if truncated {
        all.extend_from_slice(OUTPUT_TRUNCATED_MARKER);
    }
    let _ = tx.send(all);
}

/// Convert one buffered line to text, truncating at [`MAX_SESSION_LINE_BYTES`].
/// The slice may land inside a multi-byte character; lossy decoding replaces
/// the partial character rather than failing.
fn session_line_text(line: &[u8]) -> String {
    if line.len() <= MAX_SESSION_LINE_BYTES {
        return String::from_utf8_lossy(line).into_owned();
    }
    let mut text = String::from_utf8_lossy(&line[..MAX_SESSION_LINE_BYTES]).into_owned();
    text.push_str("\n[tau: line truncated at 4 MB]");
    text
}

/// Read a long-lived pipe line by line with a hard cap on any single line.
///
/// Persistent sessions cannot use `BufReader::lines()`: that grows without
/// bound when a child writes a very long line with no newline. Once a line
/// exceeds [`MAX_SESSION_LINE_BYTES`] the buffered prefix is delivered with a
/// truncation note and the reader keeps draining so the child never blocks on
/// a full pipe. `on_line` returns false to stop reading (for example when the
/// receiver has gone away).
fn for_each_session_line<R: Read>(pipe: R, mut on_line: impl FnMut(&str) -> bool) {
    let mut reader = BufReader::new(pipe);
    let mut buffer: Vec<u8> = Vec::new();
    let mut chunk = [0u8; 8192];

    loop {
        match reader.read(&mut chunk) {
            Ok(0) => break,
            Ok(read) => {
                buffer.extend_from_slice(&chunk[..read]);
                while let Some(position) = buffer.iter().position(|byte| *byte == b'\n') {
                    let mut line: Vec<u8> = buffer.drain(..=position).collect();
                    if line.last() == Some(&b'\n') {
                        line.pop();
                    }
                    if !on_line(&session_line_text(&line)) {
                        return;
                    }
                }
                // No newline yet: flush an overlong partial line and keep
                // draining so the child never blocks on a full pipe.
                if buffer.len() > MAX_SESSION_LINE_BYTES {
                    let text = session_line_text(&buffer);
                    buffer.clear();
                    if !on_line(&text) {
                        return;
                    }
                }
            }
            Err(_) => break,
        }
    }

    if !buffer.is_empty() {
        let _ = on_line(&session_line_text(&buffer));
    }
}

/// Run a command while draining stdout/stderr and enforcing a wall-clock timeout.
///
/// `Command::output()` cannot be cancelled, so we spawn the child manually and
/// collect both pipes on dedicated threads. This keeps a runaway Sage or Lean
/// process from hanging the whole app.
fn run_command(
    mut command: Command,
    limit: Duration,
    run_id: Option<&str>,
    app: Option<&tauri::AppHandle>,
) -> Result<RunResult, String> {
    command
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    let child = command.spawn().map_err(|error| error.to_string())?;
    let child = Arc::new(Mutex::new(child));
    let cancelled = Arc::new(AtomicBool::new(false));
    let process = Arc::new(RunningProcess {
        child: child.clone(),
        cancelled: cancelled.clone(),
        interruptible: false,
    });
    if let Some(id) = run_id {
        if let Ok(mut running) = RUNNING.lock() {
            running.insert(id.to_string(), process.clone());
        }
    }

    let mut child = child
        .lock()
        .map_err(|_| "Could not monitor the process".to_string())?;
    let stdout_pipe = child
        .stdout
        .take()
        .ok_or_else(|| "Could not capture command output".to_string())?;
    let stderr_pipe = child
        .stderr
        .take()
        .ok_or_else(|| "Could not capture command errors".to_string())?;

    drop(child);

    let (stdout_tx, stdout_rx) = mpsc::channel();
    let (stderr_tx, stderr_rx) = mpsc::channel();

    let stdout_app = app.cloned();
    let stderr_app = app.cloned();
    let stdout_id = run_id.map(str::to_string);
    let stderr_id = run_id.map(str::to_string);
    thread::spawn(move || {
        drain_pipe(stdout_pipe, stdout_app, stdout_id, "stdout", stdout_tx);
    });
    thread::spawn(move || {
        drain_pipe(stderr_pipe, stderr_app, stderr_id, "stderr", stderr_tx);
    });

    let started = Instant::now();
    let mut timed_out = false;
    let status: Option<ExitStatus> = loop {
        let mut child = process
            .child
            .lock()
            .map_err(|_| "Could not monitor the process".to_string())?;
        match child.try_wait() {
            Ok(Some(status)) => break Some(status),
            Ok(None) if started.elapsed() >= limit => {
                timed_out = true;
                let _ = child.kill();
                break child.wait().ok();
            }
            Ok(None) if process.cancelled.load(Ordering::SeqCst) => {
                let _ = child.kill();
                break child.wait().ok();
            }
            Ok(None) => {}
            Err(error) => {
                let _ = child.kill();
                drop(child);
                if let Some(id) = run_id {
                    if let Ok(mut running) = RUNNING.lock() {
                        running.remove(id);
                    }
                }
                return Err(format!("Could not monitor the process: {error}"));
            }
        }
        drop(child);
        thread::sleep(Duration::from_millis(20));
    };
    let cancelled = process.cancelled.load(Ordering::SeqCst);
    if let Some(id) = run_id {
        if let Ok(mut running) = RUNNING.lock() {
            running.remove(id);
        }
    }

    // A killed process can leave a grandchild holding the pipe open. Bound the
    // drain wait so the UI still receives a result instead of hanging forever.
    let drain_timeout = Duration::from_secs(5);
    let stdout = stdout_rx.recv_timeout(drain_timeout).unwrap_or_default();
    let stderr = stderr_rx.recv_timeout(drain_timeout).unwrap_or_default();
    let success =
        !timed_out && !cancelled && status.map(|status| status.success()).unwrap_or(false);

    let mut stderr = String::from_utf8_lossy(&stderr).into_owned();
    if timed_out {
        if !stderr.is_empty() && !stderr.ends_with('\n') {
            stderr.push('\n');
        }
        stderr.push_str(&format!(
            "Execution timed out after {} second(s) and was stopped.",
            limit.as_secs()
        ));
    } else if cancelled {
        if !stderr.is_empty() && !stderr.ends_with('\n') {
            stderr.push('\n');
        }
        stderr.push_str("Execution cancelled.");
    }

    let mut result = RunResult::new(
        String::from_utf8_lossy(&stdout).into_owned(),
        stderr,
        success,
        timed_out,
    );
    result.cancelled = cancelled;
    Ok(result)
}

/// Per-session bookkeeping for the Lean language server.
struct LeanState {
    uri: String,
    path: String,
    version: i64,
    opened: bool,
}

/// A long-lived code session (an interpreter or language server) so
/// definitions survive from cell to cell.
struct Kernel {
    child: Arc<Mutex<Child>>,
    stdin: ChildStdin,
    lines: mpsc::Receiver<String>,
    stderr_log: Arc<Mutex<String>>,
    /// Language-server bookkeeping for Lean sessions.
    lean: Option<LeanState>,
}

type KernelHandle = Arc<Mutex<Kernel>>;
/// The handle, its child process, and the reset epoch it was spawned under.
type KernelEntry = (KernelHandle, Arc<Mutex<Child>>, u64);

static KERNELS: LazyLock<Mutex<HashMap<String, KernelEntry>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));
static KERNEL_REQUESTS: AtomicU64 = AtomicU64::new(0);
/// Incremented by `reset_kernels`. Kernels spawned at or before the epoch are
/// stopped; kernels spawned after it survive, which prevents a slow reset from
/// killing the next document's session.
static KERNEL_EPOCH: AtomicU64 = AtomicU64::new(0);
/// PDFs copied out of the LaTeX build directory, so they can be removed when a
/// newer export replaces them and when the app exits.
static PDF_EXPORTS: LazyLock<Mutex<Vec<PathBuf>>> = LazyLock::new(|| Mutex::new(Vec::new()));

mod drivers;

use drivers::{JULIA_DRIVER, KERNEL_DRIVER, SAGE_PREAMBLE};

#[derive(Deserialize)]
struct KernelResponse {
    #[serde(default)]
    id: String,
    #[serde(default)]
    ok: bool,
    #[serde(default)]
    stdout: String,
    #[serde(default)]
    stderr: String,
    #[serde(default)]
    partial: bool,
    #[serde(default)]
    stream: String,
    #[serde(default)]
    text: String,
    #[serde(default)]
    displays: Vec<Display>,
}

/// How a session's stdout is turned into messages.
#[derive(Clone, Copy)]
enum SessionReader {
    /// One message per line (JSON drivers and raw runtimes).
    Lines,
    /// LSP frames: `Content-Length` headers followed by a JSON body.
    LspFrames,
}

/// Wire up stdio, reader threads, and the kernel state for an already-built
/// command. Shared by the line-protocol sessions, the raw runtimes, and Lean's
/// language-server session.
fn start_session(
    mut command: Command,
    label: &str,
    reader: SessionReader,
) -> Result<Kernel, String> {
    command
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    let mut child = command
        .spawn()
        .map_err(|error| format!("Could not start the {label}: {error}"))?;
    let stdin = child
        .stdin
        .take()
        .ok_or_else(|| "Could not open the session input".to_string())?;
    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| "Could not read the session output".to_string())?;
    let stderr = child
        .stderr
        .take()
        .ok_or_else(|| "Could not read the session errors".to_string())?;

    let (tx, lines) = mpsc::channel();
    thread::spawn(move || match reader {
        SessionReader::Lines => {
            for_each_session_line(stdout, |line| tx.send(line.to_string()).is_ok());
        }
        SessionReader::LspFrames => {
            let mut reader = BufReader::new(stdout);
            loop {
                let mut length: Option<usize> = None;
                loop {
                    let mut header = String::new();
                    match reader.read_line(&mut header) {
                        Ok(0) | Err(_) => return,
                        Ok(_) => {}
                    }
                    if header.len() > MAX_LSP_HEADER_BYTES {
                        return;
                    }
                    let header = header.trim_end();
                    if header.is_empty() {
                        break;
                    }
                    if let Some((name, value)) = header.split_once(':') {
                        if name.eq_ignore_ascii_case("content-length") {
                            length = value.trim().parse().ok();
                        }
                    }
                }
                let Some(length) = length else { continue };
                if length > MAX_LSP_FRAME_BYTES {
                    return;
                }
                let mut body = vec![0u8; length];
                if reader.read_exact(&mut body).is_err() {
                    return;
                }
                let Ok(text) = String::from_utf8(body) else {
                    continue;
                };
                if tx.send(text).is_err() {
                    return;
                }
            }
        }
    });

    let stderr_log = Arc::new(Mutex::new(String::new()));
    let log = stderr_log.clone();
    thread::spawn(move || {
        for_each_session_line(stderr, |line| {
            if let Ok(mut log) = log.lock() {
                if log.len() < 4_000 {
                    log.push_str(line);
                    log.push('\n');
                }
            }
            true
        });
    });

    Ok(Kernel {
        child: Arc::new(Mutex::new(child)),
        stdin,
        lines,
        stderr_log,
        lean: None,
    })
}

/// Send one cell to a session. Python and Sage use JSON lines; Julia uses a
/// length-prefixed frame so its driver needs no JSON parser.
fn write_kernel_request(
    kernel: &mut Kernel,
    language: &str,
    id: &str,
    code: &str,
    label: &str,
) -> std::io::Result<()> {
    if language == "julia" {
        write!(kernel.stdin, "TAU {id} {}\n{code}", code.len())?;
    } else {
        let request = serde_json::json!({"id": id, "code": code, "label": label});
        writeln!(kernel.stdin, "{request}")?;
    }
    kernel.stdin.flush()
}

fn spawn_kernel(
    language: &str,
    executable: &str,
    restricted: Option<bool>,
    show_values: bool,
) -> Result<Kernel, String> {
    let mut command = command(executable);
    match language {
        "sage" => {
            let driver = KERNEL_DRIVER.replace("__TAU_PREAMBLE__", SAGE_PREAMBLE);
            command.args(["-python", "-u", "-c", &driver]);
        }
        "julia" => {
            command.env("TAU_SHOW_VALUES", if show_values { "1" } else { "0" });
            command.args(["--startup-file=no", "--history-file=no", "-e", JULIA_DRIVER]);
        }
        _ => {
            let driver = KERNEL_DRIVER.replace("__TAU_PREAMBLE__", "");
            command.args(["-u", "-c", &driver]);
        }
    }
    apply_sandbox(&mut command, restricted);
    let mut kernel = start_session(
        command,
        &format!("{language} session (`{executable}`)"),
        SessionReader::Lines,
    )?;

    // Health check: make sure the interpreter actually started before the UI
    // waits on the first cell. Sage imports sage.all first, which can be slow.
    let ping_code = if language == "julia" {
        "nothing"
    } else {
        "pass"
    };
    if write_kernel_request(&mut kernel, language, "__ping__", ping_code, "<ping>").is_err() {
        kill_kernel(&kernel);
        return Err(format!("The {language} session exited while starting"));
    }
    let deadline = Duration::from_secs(if language == "sage" { 60 } else { 15 });
    let started = Instant::now();
    loop {
        let remaining = deadline.saturating_sub(started.elapsed());
        if remaining.is_zero() {
            kill_kernel(&kernel);
            return Err(format!(
                "The {language} session did not respond within {} seconds",
                deadline.as_secs()
            ));
        }
        match kernel.lines.recv_timeout(remaining) {
            Ok(line) => {
                let Ok(response) = serde_json::from_str::<KernelResponse>(&line) else {
                    continue;
                };
                if response.id != "__ping__" || response.partial {
                    continue;
                }
                if !response.ok {
                    kill_kernel(&kernel);
                    return Err(format!("The {language} session did not start correctly"));
                }
                break;
            }
            Err(_) => {
                kill_kernel(&kernel);
                return Err(format!(
                    "The {language} session did not respond within {} seconds",
                    deadline.as_secs()
                ));
            }
        }
    }
    Ok(kernel)
}

/// Remove a kernel only when it is still the one the caller owns. A timeout or
/// cancel can race with a newer session under the same key, and removing
/// unconditionally would evict a healthy kernel.
fn drop_kernel(key: &str, kernel: &KernelHandle) {
    if let Ok(mut kernels) = KERNELS.lock() {
        let is_same = kernels
            .get(key)
            .map(|(existing, _, _)| Arc::ptr_eq(existing, kernel))
            .unwrap_or(false);
        if is_same {
            kernels.remove(key);
        }
    }
}

fn kill_kernel(kernel: &Kernel) {
    if let Ok(mut child) = kernel.child.lock() {
        let _ = child.kill();
        let _ = child.wait();
    }
}

/// Execution context shared by kernel runs.
struct RunContext<'a> {
    run_id: Option<&'a str>,
    app: Option<&'a tauri::AppHandle>,
    restricted: Option<bool>,
}

/// The `<notebook session>:<runtime>:` prefix shared by every kernel key for a
/// given runtime. The executable and sandbox mode are appended after it, so a
/// settings change produces a different key but the same prefix.
fn kernel_prefix(key: &str) -> Option<String> {
    let mut parts = key.splitn(3, ':');
    let session = parts.next()?;
    let runtime = parts.next()?;
    if session.is_empty() || runtime.is_empty() {
        return None;
    }
    Some(format!("{session}:{runtime}:"))
}

/// Stop older sessions for the same notebook + runtime when a settings change
/// (executable path or sandbox mode) produced a new kernel key.
fn evict_older_kernels(kernels: &mut HashMap<String, KernelEntry>, key: &str) {
    let Some(prefix) = kernel_prefix(key) else {
        return;
    };
    let stale: Vec<String> = kernels
        .keys()
        .filter(|existing| existing.starts_with(&prefix) && existing.as_str() != key)
        .cloned()
        .collect();
    for stale_key in stale {
        if let Some((_, child, _)) = kernels.remove(&stale_key) {
            if let Ok(mut child) = child.lock() {
                let _ = child.kill();
                let _ = child.wait();
            }
        }
    }
}

/// Run code inside the persistent session for `key`, starting one if needed.
fn run_in_kernel(
    key: &str,
    language: &str,
    executable: &str,
    code: &str,
    limit: Duration,
    context: RunContext<'_>,
    show_values: bool,
) -> Result<RunResult, String> {
    let RunContext {
        run_id,
        app,
        restricted,
    } = context;
    let kernel_handle = {
        let mut kernels = KERNELS
            .lock()
            .map_err(|_| "The code session is unavailable".to_string())?;
        match kernels.get(key) {
            Some((kernel, _, _)) => kernel.clone(),
            None => {
                let kernel = Arc::new(Mutex::new(spawn_kernel(
                    language,
                    executable,
                    restricted,
                    show_values,
                )?));
                let child = kernel
                    .lock()
                    .map_err(|_| "The code session is unavailable".to_string())?
                    .child
                    .clone();
                // Changing the executable or sandbox mode creates a new key.
                // Stop the old session for the same notebook + runtime instead
                // of leaving it running under the previous key.
                evict_older_kernels(&mut kernels, key);
                // Read the epoch while holding the map lock so a concurrent
                // reset either sees this entry or is ordered before it.
                let epoch = KERNEL_EPOCH.load(Ordering::SeqCst);
                kernels.insert(key.to_string(), (kernel.clone(), child, epoch));
                kernel
            }
        }
    };
    let mut kernel = kernel_handle
        .lock()
        .map_err(|_| "The code session is unavailable".to_string())?;

    let request_id = run_id
        .map(str::to_string)
        .unwrap_or_else(|| format!("k{}", KERNEL_REQUESTS.fetch_add(1, Ordering::Relaxed)));
    if let Err(error) = write_kernel_request(
        &mut kernel,
        language,
        &request_id,
        code,
        &format!("<{language} cell>"),
    ) {
        kill_kernel(&kernel);
        drop(kernel);
        drop_kernel(key, &kernel_handle);
        return Err(format!(
            "The {language} session ended before the cell could run: {error}"
        ));
    }

    let cancelled = Arc::new(AtomicBool::new(false));
    let process = Arc::new(RunningProcess {
        child: kernel.child.clone(),
        cancelled: cancelled.clone(),
        interruptible: true,
    });
    if let Some(id) = run_id {
        if let Ok(mut running) = RUNNING.lock() {
            running.insert(id.to_string(), process);
        }
    }

    let started = Instant::now();
    let mut response: Option<KernelResponse> = None;
    let mut timed_out = false;
    loop {
        let remaining = limit.saturating_sub(started.elapsed());
        if remaining.is_zero() {
            timed_out = true;
            break;
        }
        match kernel.lines.recv_timeout(remaining) {
            Ok(line) => {
                if let Ok(parsed) = serde_json::from_str::<KernelResponse>(&line) {
                    if parsed.id == request_id {
                        if parsed.partial {
                            if let Some(app) = app {
                                emit_run_output(app, run_id, &parsed.stream, &parsed.text);
                            }
                        } else {
                            response = Some(parsed);
                            break;
                        }
                    }
                }
            }
            Err(RecvTimeoutError::Timeout) => {
                timed_out = true;
                break;
            }
            Err(RecvTimeoutError::Disconnected) => break,
        }
    }

    if let Some(id) = run_id {
        if let Ok(mut running) = RUNNING.lock() {
            running.remove(id);
        }
    }

    if let Some(response) = response {
        let was_cancelled = cancelled.load(Ordering::SeqCst);
        if was_cancelled {
            // The SIGINT was handled by the driver; restart so the next cell
            // starts from a predictable state.
            kill_kernel(&kernel);
            drop(kernel);
            drop_kernel(key, &kernel_handle);
            let mut stderr = response.stderr;
            if !stderr.is_empty() && !stderr.ends_with('\n') {
                stderr.push('\n');
            }
            stderr.push_str("Execution cancelled; the code session was restarted.");
            let mut result = RunResult::new(response.stdout, stderr, false, false);
            result.cancelled = true;
            return Ok(result);
        }
        return Ok(RunResult {
            stdout: response.stdout,
            stderr: response.stderr,
            success: response.ok,
            timed_out: false,
            cancelled: false,
            pdf_path: None,
            displays: response.displays,
        });
    }

    let was_cancelled = cancelled.load(Ordering::SeqCst);
    kill_kernel(&kernel);
    let log = kernel
        .stderr_log
        .lock()
        .map(|log| log.clone())
        .unwrap_or_default();
    drop(kernel);
    drop_kernel(key, &kernel_handle);

    let mut stderr = String::new();
    if was_cancelled {
        stderr.push_str("Execution cancelled; the code session was restarted.");
    } else if timed_out {
        stderr.push_str(&format!(
            "Execution timed out after {} second(s); the code session was restarted.",
            limit.as_secs()
        ));
    } else {
        stderr.push_str("The code session ended unexpectedly.");
        if !log.trim().is_empty() {
            stderr.push_str("\n\n");
            stderr.push_str(log.trim());
        }
    }

    let mut result = RunResult::new(String::new(), stderr, false, timed_out);
    result.cancelled = was_cancelled;
    Ok(result)
}

/// Stop persistent code sessions that existed before this call.
///
/// The new epoch is claimed before the map is drained, so any session spawned
/// after the reset begins is recorded with a newer epoch and survives. This
/// closes the race where opening a notebook and immediately running a cell let
/// the previous reset kill the new kernel.
#[tauri::command]
fn reset_kernels() {
    let epoch = KERNEL_EPOCH.fetch_add(1, Ordering::SeqCst);
    let entries: Vec<KernelEntry> = KERNELS
        .lock()
        .map(|mut kernels| {
            let stale: Vec<String> = kernels
                .iter()
                .filter(|(_, (_, _, entry_epoch))| *entry_epoch <= epoch)
                .map(|(key, _)| key.clone())
                .collect();
            stale
                .into_iter()
                .filter_map(|key| kernels.remove(&key))
                .collect()
        })
        .unwrap_or_default();
    for (_, child, _) in entries {
        if let Ok(mut child) = child.lock() {
            let _ = child.kill();
            let _ = child.wait();
        }
    }
}

/// Stop the sessions for one runtime in one notebook session.
#[tauri::command]
fn reset_runtime(session: String, runtime: String) {
    let prefix = format!("{session}:{runtime}:");
    let entries: Vec<KernelEntry> = KERNELS
        .lock()
        .map(|mut kernels| {
            let stale: Vec<String> = kernels
                .keys()
                .filter(|key| key.starts_with(&prefix))
                .cloned()
                .collect();
            stale
                .into_iter()
                .filter_map(|key| kernels.remove(&key))
                .collect()
        })
        .unwrap_or_default();
    for (_, child, _) in entries {
        if let Ok(mut child) = child.lock() {
            let _ = child.kill();
            let _ = child.wait();
        }
    }
}

/// Stop a running cell by the run id the frontend passed to its run command.
#[tauri::command]
fn cancel_run(run_id: String) -> bool {
    let process = RUNNING
        .lock()
        .ok()
        .and_then(|running| running.get(&run_id).cloned());
    let Some(process) = process else {
        return false;
    };
    process.cancelled.store(true, Ordering::SeqCst);
    if process.interruptible {
        #[cfg(unix)]
        {
            if let Ok(child) = process.child.lock() {
                let sent = Command::new("kill")
                    .arg("-INT")
                    .arg(child.id().to_string())
                    .status()
                    .map(|status| status.success())
                    .unwrap_or(false);
                if sent {
                    return true;
                }
            }
        }
    }
    process
        .child
        .lock()
        .map(|mut child| child.kill().is_ok())
        .unwrap_or(false)
}

#[tauri::command]
fn run_sage(
    code: String,
    executable: Option<String>,
    timeout_secs: Option<u64>,
    run_id: Option<String>,
    session: Option<String>,
    app: tauri::AppHandle,
    restricted: Option<bool>,
) -> Result<RunResult, String> {
    let bin = resolve_executable(executable, "sage");
    check_executable(&bin)?;
    // Include the executable and sandbox mode so changing either starts a fresh
    // session instead of silently reusing one launched under the old settings.
    let key = format!(
        "{}:sage:{}:{}",
        session.as_deref().unwrap_or("default"),
        bin,
        restricted.unwrap_or(false)
    );
    run_in_kernel(
        &key,
        "sage",
        &bin,
        &code,
        execution_timeout(timeout_secs),
        RunContext {
            run_id: run_id.as_deref(),
            app: Some(&app),
            restricted,
        },
        false,
    )
    .map_err(|error| {
        format!(
            "Could not start SageMath (`{bin}`). Check the executable path in Settings. Details: {error}"
        )
    })
}

#[tauri::command]
fn run_python(
    code: String,
    executable: Option<String>,
    timeout_secs: Option<u64>,
    run_id: Option<String>,
    session: Option<String>,
    app: tauri::AppHandle,
    restricted: Option<bool>,
) -> Result<RunResult, String> {
    let bin = resolve_executable(executable, "python3");
    check_executable(&bin)?;
    let key = format!(
        "{}:python:{}:{}",
        session.as_deref().unwrap_or("default"),
        bin,
        restricted.unwrap_or(false)
    );
    run_in_kernel(
        &key,
        "python",
        &bin,
        &code,
        execution_timeout(timeout_secs),
        RunContext {
            run_id: run_id.as_deref(),
            app: Some(&app),
            restricted,
        },
        false,
    )
    .map_err(|error| {
        format!(
            "Could not start Python (`{bin}`). Check the executable path in Settings. Details: {error}"
        )
    })
}

/// Encode an absolute path as a `file://` URI for the Lean language server.
fn file_uri(path: &std::path::Path) -> String {
    let mut uri = String::from("file://");
    for byte in path.to_string_lossy().bytes() {
        match byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'.' | b'_' | b'~' | b'/' => {
                uri.push(byte as char)
            }
            _ => uri.push_str(&format!("%{byte:02X}")),
        }
    }
    uri
}

/// Write one LSP message with its `Content-Length` frame.
fn write_lsp(stdin: &mut ChildStdin, message: &serde_json::Value) -> Result<(), String> {
    let body = serde_json::to_vec(message).map_err(|error| error.to_string())?;
    write!(stdin, "Content-Length: {}\r\n\r\n", body.len())
        .and_then(|_| stdin.write_all(&body))
        .and_then(|_| stdin.flush())
        .map_err(|error| error.to_string())
}

/// Render LSP diagnostics as `<file>:<line>:<column>: <severity>: <message>`,
/// the shape Lean's command-line output uses, so the existing parser and
/// jump-to-error behavior keep working.
fn format_lean_diagnostics(diagnostics: &[serde_json::Value], path: &str) -> String {
    let mut output = String::new();
    for diagnostic in diagnostics {
        let severity = match diagnostic["severity"].as_i64().unwrap_or(3) {
            1 => "error",
            2 => "warning",
            _ => "information",
        };
        let start = &diagnostic["range"]["start"];
        let line = start["line"].as_i64().unwrap_or(0) + 1;
        let column = start["character"].as_i64().unwrap_or(0) + 1;
        let message = diagnostic["message"].as_str().unwrap_or_default();
        let mut lines = message.lines();
        output.push_str(&format!(
            "{path}:{line}:{column}: {severity}: {}\n",
            lines.next().unwrap_or_default()
        ));
        for continuation in lines {
            output.push_str("  ");
            output.push_str(continuation);
            output.push('\n');
        }
    }
    output
}

/// Run code in a persistent Lean language server. Lean has no REPL; the LSP
/// server keeps imports (including Mathlib) elaborated and reuses the
/// unchanged prefix of the file between cells.
fn run_in_lean_session(
    key: &str,
    executable: &str,
    project_dir: Option<&std::path::Path>,
    code: &str,
    limit: Duration,
    context: RunContext<'_>,
) -> Result<RunResult, String> {
    let RunContext {
        run_id,
        app: _,
        restricted,
    } = context;
    let kernel_handle = {
        let mut kernels = KERNELS
            .lock()
            .map_err(|_| "The Lean session is unavailable".to_string())?;
        match kernels.get(key) {
            Some((kernel, _, _)) => kernel.clone(),
            None => {
                let root = project_dir.map(|dir| dir.to_path_buf());
                let has_lake = root
                    .as_ref()
                    .map(|dir| {
                        dir.join("lakefile.lean").exists() || dir.join("lakefile.toml").exists()
                    })
                    .unwrap_or(false);
                let mut command = if has_lake {
                    let mut command = command("lake");
                    command.args(["env", executable, "--server"]);
                    command
                } else {
                    let mut command = command(executable);
                    command.arg("--server");
                    command
                };
                if let Some(root) = &root {
                    command.current_dir(root);
                }
                apply_sandbox(&mut command, restricted);
                let mut kernel = start_session(
                    command,
                    &format!("Lean session (`{executable}`)"),
                    SessionReader::LspFrames,
                )?;

                // The virtual file never needs to exist on disk: the server
                // receives its text through didOpen/didChange.
                let path = std::env::temp_dir().join(format!(
                    "tau-cell-{}-{}.lean",
                    std::process::id(),
                    KERNEL_REQUESTS.fetch_add(1, Ordering::Relaxed)
                ));
                let uri = file_uri(&path);
                let init_id = 1;
                let initialize = serde_json::json!({
                    "jsonrpc": "2.0",
                    "id": init_id,
                    "method": "initialize",
                    "params": {
                        "processId": serde_json::Value::Null,
                        "clientInfo": { "name": "Tau" },
                        "rootUri": root.as_ref().map(|dir| file_uri(dir)),
                        "capabilities": {
                            "textDocument": {
                                "publishDiagnostics": { "relatedInformation": true },
                                "synchronization": { "didSave": false, "willSave": false }
                            },
                            "workspace": { "workspaceFolders": false }
                        }
                    }
                });
                if let Err(error) = write_lsp(&mut kernel.stdin, &initialize) {
                    kill_kernel(&kernel);
                    return Err(format!("Could not start the Lean session: {error}"));
                }
                let deadline = Duration::from_secs(30);
                let started = Instant::now();
                loop {
                    let remaining = deadline.saturating_sub(started.elapsed());
                    if remaining.is_zero() {
                        kill_kernel(&kernel);
                        return Err("The Lean session did not start within 30 seconds".to_string());
                    }
                    match kernel.lines.recv_timeout(remaining) {
                        Ok(line) => {
                            let Ok(message) = serde_json::from_str::<serde_json::Value>(&line)
                            else {
                                continue;
                            };
                            if message["id"].as_i64() == Some(init_id)
                                && message.get("result").is_some()
                            {
                                break;
                            }
                        }
                        Err(_) => {
                            kill_kernel(&kernel);
                            return Err("The Lean session exited while starting".to_string());
                        }
                    }
                }
                let initialized = serde_json::json!({
                    "jsonrpc": "2.0",
                    "method": "initialized",
                    "params": {}
                });
                if let Err(error) = write_lsp(&mut kernel.stdin, &initialized) {
                    kill_kernel(&kernel);
                    return Err(format!("Could not start the Lean session: {error}"));
                }
                kernel.lean = Some(LeanState {
                    uri,
                    path: path.to_string_lossy().into_owned(),
                    version: 0,
                    opened: false,
                });
                let kernel = Arc::new(Mutex::new(kernel));
                let child = kernel
                    .lock()
                    .map_err(|_| "The Lean session is unavailable".to_string())?
                    .child
                    .clone();
                let epoch = KERNEL_EPOCH.load(Ordering::SeqCst);
                kernels.insert(key.to_string(), (kernel.clone(), child, epoch));
                kernel
            }
        }
    };
    let mut kernel = kernel_handle
        .lock()
        .map_err(|_| "The Lean session is unavailable".to_string())?;

    // Drop messages left over from the previous run so a stale progress
    // notification cannot mark this run as finished.
    while kernel.lines.try_recv().is_ok() {}

    let (uri, path, version, opened) = {
        let lean = kernel
            .lean
            .as_mut()
            .ok_or_else(|| "The Lean session is unavailable".to_string())?;
        lean.version += 1;
        (
            lean.uri.clone(),
            lean.path.clone(),
            lean.version,
            lean.opened,
        )
    };
    let message = if opened {
        serde_json::json!({
            "jsonrpc": "2.0",
            "method": "textDocument/didChange",
            "params": {
                "textDocument": { "uri": &uri, "version": version },
                "contentChanges": [{ "text": code }]
            }
        })
    } else {
        if let Some(lean) = kernel.lean.as_mut() {
            lean.opened = true;
        }
        serde_json::json!({
            "jsonrpc": "2.0",
            "method": "textDocument/didOpen",
            "params": {
                "textDocument": {
                    "uri": &uri,
                    "languageId": "lean",
                    "version": version,
                    "text": code
                }
            }
        })
    };
    if let Err(error) = write_lsp(&mut kernel.stdin, &message) {
        kill_kernel(&kernel);
        drop(kernel);
        drop_kernel(key, &kernel_handle);
        return Err(format!(
            "The Lean session ended before the cell could run: {error}"
        ));
    }

    let cancelled = Arc::new(AtomicBool::new(false));
    let process = Arc::new(RunningProcess {
        child: kernel.child.clone(),
        cancelled: cancelled.clone(),
        // The server has no request to acknowledge SIGINT for, so cancel kills
        // it and the next run starts a fresh session.
        interruptible: false,
    });
    if let Some(id) = run_id {
        if let Ok(mut running) = RUNNING.lock() {
            running.insert(id.to_string(), process);
        }
    }

    let started = Instant::now();
    let mut diagnostics: Option<Vec<serde_json::Value>> = None;
    let mut server_messages = String::new();
    let mut finished_at: Option<Instant> = None;
    let mut done = false;
    let mut timed_out = false;
    loop {
        let remaining = limit.saturating_sub(started.elapsed());
        if remaining.is_zero() {
            timed_out = true;
            break;
        }
        let wait = match finished_at {
            Some(at) => {
                // The final diagnostics are published just after processing
                // finishes; give the server a short grace period.
                let grace = Duration::from_secs(2).saturating_sub(at.elapsed());
                if grace.is_zero() {
                    done = true;
                    break;
                }
                remaining.min(grace)
            }
            None => remaining,
        };
        match kernel.lines.recv_timeout(wait) {
            Ok(line) => {
                let Ok(message) = serde_json::from_str::<serde_json::Value>(&line) else {
                    continue;
                };
                // The server asks the client to acknowledge requests such as
                // capability registration and refresh hints.
                if let Some(id) = message.get("id") {
                    if message.get("method").is_some() {
                        let reply = serde_json::json!({
                            "jsonrpc": "2.0",
                            "id": id,
                            "result": serde_json::Value::Null
                        });
                        let _ = write_lsp(&mut kernel.stdin, &reply);
                    }
                    continue;
                }
                let Some(method) = message["method"].as_str() else {
                    continue;
                };
                match method {
                    "textDocument/publishDiagnostics" => {
                        let params = &message["params"];
                        if params["uri"].as_str() != Some(uri.as_str()) {
                            continue;
                        }
                        if let Some(received) = params["version"].as_i64() {
                            if received != version {
                                continue;
                            }
                        }
                        diagnostics = params["diagnostics"]
                            .as_array()
                            .cloned()
                            .or(Some(Vec::new()));
                        if finished_at.is_some() {
                            done = true;
                            break;
                        }
                    }
                    "$/lean/fileProgress" => {
                        let params = &message["params"];
                        let document = &params["textDocument"];
                        if document["uri"].as_str() != Some(uri.as_str()) {
                            continue;
                        }
                        if let Some(received) = document["version"].as_i64() {
                            if received != version {
                                continue;
                            }
                        }
                        let finished = params["processing"]
                            .as_array()
                            .map(|processing| processing.is_empty())
                            .unwrap_or(false);
                        if finished && finished_at.is_none() {
                            finished_at = Some(Instant::now());
                        }
                    }
                    "window/showMessage" | "window/logMessage" => {
                        if let Some(text) = message["params"]["message"].as_str() {
                            if !text.is_empty() {
                                server_messages.push_str(text);
                                server_messages.push('\n');
                            }
                        }
                    }
                    _ => {}
                }
            }
            Err(RecvTimeoutError::Timeout) => {
                if finished_at.is_some() {
                    done = true;
                } else {
                    timed_out = true;
                }
                break;
            }
            Err(RecvTimeoutError::Disconnected) => break,
        }
    }

    if let Some(id) = run_id {
        if let Ok(mut running) = RUNNING.lock() {
            running.remove(id);
        }
    }

    let was_cancelled = cancelled.load(Ordering::SeqCst);
    if done && !was_cancelled {
        let goals = request_lean_goals(&mut kernel, &uri, code);
        let diagnostics = diagnostics.unwrap_or_default();
        let success = !diagnostics
            .iter()
            .any(|diagnostic| diagnostic["severity"].as_i64() == Some(1));
        let mut output = format_lean_diagnostics(&diagnostics, &path);
        if let Some(goals) = goals {
            if !goals.trim().is_empty() {
                output.push_str(&goals);
                if !output.ends_with('\n') {
                    output.push('\n');
                }
            }
        }
        return Ok(RunResult::new(output, server_messages, success, false));
    }

    kill_kernel(&kernel);
    let log = kernel
        .stderr_log
        .lock()
        .map(|log| log.clone())
        .unwrap_or_default();
    drop(kernel);
    drop_kernel(key, &kernel_handle);

    let mut stderr = String::new();
    if was_cancelled {
        stderr.push_str("Execution cancelled; the Lean session was restarted.");
    } else if timed_out {
        stderr.push_str(&format!(
            "Execution timed out after {} second(s); the Lean session was restarted.",
            limit.as_secs()
        ));
    } else {
        stderr.push_str("The Lean session ended unexpectedly.");
        if !log.trim().is_empty() {
            stderr.push_str("\n\n");
            stderr.push_str(log.trim());
        }
    }
    let mut result = RunResult::new(String::new(), stderr, false, timed_out);
    result.cancelled = was_cancelled;
    Ok(result)
}

/// Ask the server for the proof state at the end of the cell. Returns the
/// rendered goals when any remain.
fn request_lean_goals(kernel: &mut Kernel, uri: &str, code: &str) -> Option<String> {
    let line = code.lines().count().saturating_sub(1);
    let character = code.lines().last().unwrap_or("").chars().count();
    let id = KERNEL_REQUESTS.fetch_add(1, Ordering::Relaxed) as i64;
    let request = serde_json::json!({
        "jsonrpc": "2.0",
        "id": id,
        "method": "$/lean/plainGoal",
        "params": {
            "textDocument": { "uri": uri },
            "position": { "line": line, "character": character }
        }
    });
    write_lsp(&mut kernel.stdin, &request).ok()?;
    let deadline = Instant::now() + Duration::from_secs(1);
    loop {
        let remaining = deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            return None;
        }
        match kernel.lines.recv_timeout(remaining) {
            Ok(line) => {
                let Ok(message) = serde_json::from_str::<serde_json::Value>(&line) else {
                    continue;
                };
                if message["id"].as_i64() == Some(id) {
                    return message["result"]["rendered"].as_str().map(str::to_string);
                }
                if let Some(request_id) = message.get("id") {
                    if message.get("method").is_some() {
                        let reply = serde_json::json!({
                            "jsonrpc": "2.0",
                            "id": request_id,
                            "result": serde_json::Value::Null
                        });
                        let _ = write_lsp(&mut kernel.stdin, &reply);
                    }
                }
            }
            Err(_) => return None,
        }
    }
}

#[tauri::command]
fn run_lean(
    code: String,
    executable: Option<String>,
    project_dir: Option<String>,
    timeout_secs: Option<u64>,
    run_id: Option<String>,
    session: Option<String>,
    app: tauri::AppHandle,
    restricted: Option<bool>,
) -> Result<RunResult, String> {
    let bin = resolve_executable(executable, "lean");
    check_executable(&bin)?;
    let project_dir = project_dir
        .filter(|value| !value.trim().is_empty())
        .map(|value| PathBuf::from(value.trim()));
    if let Some(root) = &project_dir {
        if !root.is_dir() {
            return Err(format!(
                "Lean project directory does not exist: {}",
                root.display()
            ));
        }
    }
    let has_project = project_dir.is_some();
    let key = format!(
        "{}:lean:{}:{}:{}",
        session.as_deref().unwrap_or("default"),
        bin,
        project_dir
            .as_ref()
            .map(|dir| dir.display().to_string())
            .unwrap_or_default(),
        restricted.unwrap_or(false)
    );
    let mut result = run_in_lean_session(
        &key,
        &bin,
        project_dir.as_deref(),
        &code,
        execution_timeout(timeout_secs),
        RunContext {
            run_id: run_id.as_deref(),
            app: Some(&app),
            restricted,
        },
    )
    .map_err(|error| {
        format!(
            "Could not start Lean (`{bin}`). Check the Lean installation and project settings. Details: {error}"
        )
    })?;

    if !result.success && !result.cancelled && !has_project && code.contains("import Mathlib") {
        result.stderr.push_str(
            "\n\nHint: Mathlib is not available because no Lake project is configured. Remove \
             `import Mathlib` to use core Lean, or create a project with Mathlib (`lake update`, \
             `lake exe cache get`) and set its directory as the Lean project in Settings.",
        );
    }

    if !result.success && !result.cancelled && !has_project && code.contains('ℕ') {
        result.stderr.push_str(
            "\n\nHint: `ℕ` is Mathlib notation. Core Lean uses `Nat` (for example \
             `example (n : Nat) : n + 0 = n := rfl`), or configure a Mathlib project in Settings.",
        );
    }

    Ok(result)
}

/// Write `code` to a temporary script and run `bin` with `args` followed by the
/// script path. Used by one-shot runtimes such as Dafny that have no session.
#[allow(clippy::too_many_arguments)]
fn run_source_file(
    code: &str,
    suffix: &str,
    label: &str,
    bin: &str,
    args: &[&str],
    timeout_secs: Option<u64>,
    run_id: Option<&str>,
    app: Option<&tauri::AppHandle>,
    restricted: Option<bool>,
) -> Result<RunResult, String> {
    // Run inside a writable directory: a packaged app starts with `/` as its
    // working directory, and these runtimes write object and temporary files
    // relative to the current directory.
    let dir = tempfile::Builder::new()
        .prefix("tau-script-")
        .tempdir()
        .map_err(|error| format!("Could not create a temporary {label} directory: {error}"))?;
    let path = dir.path().join(format!("script{suffix}"));
    std::fs::write(&path, code)
        .map_err(|error| format!("Could not write the temporary {label} file: {error}"))?;

    // The temporary directory stays alive until the command has finished.
    let mut command = command(bin);
    command.current_dir(dir.path()).args(args).arg(&path);
    apply_sandbox(&mut command, restricted);
    run_command(command, execution_timeout(timeout_secs), run_id, app).map_err(|error| {
        format!(
            "Could not start {label} (`{bin}`). Check the executable path in Settings. Details: {error}"
        )
    })
}

#[tauri::command]
fn run_dafny(
    code: String,
    executable: Option<String>,
    timeout_secs: Option<u64>,
    run_id: Option<String>,
    app: tauri::AppHandle,
    restricted: Option<bool>,
) -> Result<RunResult, String> {
    let bin = resolve_executable(executable, "dafny");
    check_executable(&bin)?;
    run_source_file(
        &code,
        ".dfy",
        "Dafny",
        &bin,
        &["verify"],
        timeout_secs,
        run_id.as_deref(),
        Some(&app),
        restricted,
    )
}

/// Locate a companion executable next to a configured runtime, falling back
/// to the bare name so the app's merged PATH can resolve it.
fn sibling_executable(bin: &str, name: &str) -> String {
    std::path::Path::new(bin)
        .parent()
        .filter(|parent| !parent.as_os_str().is_empty())
        .map(|parent| parent.join(name))
        .filter(|candidate| candidate.is_file())
        .map(|candidate| candidate.to_string_lossy().into_owned())
        .unwrap_or_else(|| name.to_string())
}

/// Join the output of two sequential commands, skipping empty sections.
fn join_output(first: &str, second: &str) -> String {
    match (first.trim().is_empty(), second.trim().is_empty()) {
        (true, true) => String::new(),
        (true, false) => second.to_string(),
        (false, true) => first.to_string(),
        (false, false) => format!("{}\n{}", first.trim_end(), second),
    }
}

#[tauri::command]
fn run_verilog(
    code: String,
    executable: Option<String>,
    timeout_secs: Option<u64>,
    run_id: Option<String>,
    app: tauri::AppHandle,
    restricted: Option<bool>,
) -> Result<RunResult, String> {
    let bin = resolve_executable(executable, "iverilog");
    check_executable(&bin)?;
    run_verilog_source(
        &code,
        &bin,
        timeout_secs,
        run_id.as_deref(),
        Some(&app),
        restricted,
    )
}

/// Compile Verilog with `iverilog`, then simulate the result with `vvp`.
fn run_verilog_source(
    code: &str,
    bin: &str,
    timeout_secs: Option<u64>,
    run_id: Option<&str>,
    app: Option<&tauri::AppHandle>,
    restricted: Option<bool>,
) -> Result<RunResult, String> {
    // `vvp` ships next to `iverilog`; prefer that over whatever PATH finds.
    let vvp = sibling_executable(bin, "vvp");
    let dir = tempfile::Builder::new()
        .prefix("tau-verilog-")
        .tempdir()
        .map_err(|error| format!("Could not create a temporary Verilog directory: {error}"))?;
    let source = dir.path().join("design.v");
    std::fs::write(&source, code)
        .map_err(|error| format!("Could not write the temporary Verilog file: {error}"))?;
    let image = dir.path().join("sim.vvp");

    // Compile first: a compile error is the cell's error, and the simulation
    // must not run against a stale or missing image.
    let mut compile = command(bin);
    compile
        .current_dir(dir.path())
        .args(["-g2012", "-o"])
        .arg(&image)
        .arg(&source);
    apply_sandbox(&mut compile, restricted);
    let compiled = run_command(
        compile,
        execution_timeout(timeout_secs),
        run_id,
        app,
    )
    .map_err(|error| {
        format!(
            "Could not start Verilog (`{bin}`). Check the executable path in Settings. Details: {error}"
        )
    })?;
    if !compiled.success {
        return Ok(compiled);
    }

    let mut simulate = command(&vvp);
    simulate.current_dir(dir.path()).arg(&image);
    apply_sandbox(&mut simulate, restricted);
    let simulated = run_command(
        simulate,
        execution_timeout(timeout_secs),
        run_id,
        app,
    )
    .map_err(|error| {
        format!(
            "Could not start the Verilog simulator (`{vvp}`). Install Icarus Verilog or check the executable path in Settings. Details: {error}"
        )
    })?;

    let mut result = RunResult::new(
        join_output(&compiled.stdout, &simulated.stdout),
        join_output(&compiled.stderr, &simulated.stderr),
        simulated.success,
        simulated.timed_out,
    );
    result.cancelled = simulated.cancelled || compiled.cancelled;
    Ok(result)
}

#[tauri::command]
fn run_macaulay2(
    code: String,
    executable: Option<String>,
    timeout_secs: Option<u64>,
    run_id: Option<String>,
    session: Option<String>,
    app: tauri::AppHandle,
    restricted: Option<bool>,
    show_values: Option<bool>,
) -> Result<RunResult, String> {
    let bin = resolve_executable(executable, "M2");
    check_executable(&bin)?;
    let display = show_values.unwrap_or(false);
    // The display mode changes the session setup, so it is part of the key.
    let key = format!(
        "{}:macaulay2:{}:{}:{}",
        session.as_deref().unwrap_or("default"),
        bin,
        restricted.unwrap_or(false),
        display
    );
    run_in_raw_session(
        &key,
        &bin,
        &code,
        execution_timeout(timeout_secs),
        RunContext {
            run_id: run_id.as_deref(),
            app: Some(&app),
            restricted,
        },
        if display {
            &MACAULAY2_REPL_SESSION
        } else {
            &MACAULAY2_SESSION
        },
    )
    .map_err(|error| {
        format!(
            "Could not start Macaulay2 (`{bin}`). Check the executable path in Settings. Details: {error}"
        )
    })
}

#[tauri::command]
fn run_polymake(
    code: String,
    executable: Option<String>,
    timeout_secs: Option<u64>,
    run_id: Option<String>,
    session: Option<String>,
    app: tauri::AppHandle,
    restricted: Option<bool>,
) -> Result<RunResult, String> {
    let bin = resolve_executable(executable, "polymake");
    check_executable(&bin)?;
    let key = format!(
        "{}:polymake:{}:{}",
        session.as_deref().unwrap_or("default"),
        bin,
        restricted.unwrap_or(false)
    );
    run_in_raw_session(
        &key,
        &bin,
        &code,
        execution_timeout(timeout_secs),
        RunContext {
            run_id: run_id.as_deref(),
            app: Some(&app),
            restricted,
        },
        &POLYMAKE_SESSION,
    )
    .map_err(|error| {
        format!(
            "Could not start Polymake (`{bin}`). Check the executable path in Settings. Details: {error}"
        )
    })
}

#[tauri::command]
fn run_oscar(
    code: String,
    executable: Option<String>,
    timeout_secs: Option<u64>,
    run_id: Option<String>,
    session: Option<String>,
    app: tauri::AppHandle,
    restricted: Option<bool>,
    show_values: Option<bool>,
) -> Result<RunResult, String> {
    let bin = resolve_executable(executable, "julia");
    check_executable(&bin)?;
    let display = show_values.unwrap_or(false);
    // Oscar is Julia code. A persistent session keeps loaded packages and
    // definitions alive instead of paying Julia's startup cost on every run.
    // The display mode is part of the key because it is fixed at spawn time.
    let key = format!(
        "{}:julia:{}:{}:{}",
        session.as_deref().unwrap_or("default"),
        bin,
        restricted.unwrap_or(false),
        display
    );
    run_in_kernel(
        &key,
        "julia",
        &bin,
        &code,
        execution_timeout(timeout_secs),
        RunContext {
            run_id: run_id.as_deref(),
            app: Some(&app),
            restricted,
        },
        display,
    )
    .map_err(|error| {
        format!(
            "Could not start Oscar (`{bin}`). Check the executable path in Settings. Details: {error}"
        )
    })
}

/// A line-oriented session without a JSON driver (Z3 and Polymake).
struct RawSessionSpec {
    /// Arguments that start the runtime in interactive stdin mode.
    args: &'static [&'static str],
    /// Human-readable runtime name for messages.
    label: &'static str,
    /// Optional setup written before every request (idempotent).
    setup: Option<&'static str>,
    /// Text appended after a cell that marks the end of its output.
    sentinel: fn(&str) -> String,
    /// Whether some output reports an error.
    failed: fn(&str) -> bool,
    /// Remove interpreter noise (echoed input, output labels) from a cell.
    clean: fn(&str, &str) -> String,
}

fn identity_clean(output: &str, _request: &str) -> String {
    output.to_string()
}

fn z3_sentinel(token: &str) -> String {
    format!("(echo \"{token}\")")
}

fn z3_failed(output: &str) -> bool {
    output.contains("(error")
}

fn polymake_sentinel(token: &str) -> String {
    format!("print \"{token}\\n\";")
}

fn polymake_failed(output: &str) -> bool {
    output
        .lines()
        .any(|line| line.trim_start().starts_with("polymake:") && line.contains("ERROR"))
}

fn macaulay2_sentinel(token: &str) -> String {
    format!("<< \"{token}\" << endl")
}

fn macaulay2_failed(output: &str) -> bool {
    output.lines().any(|line| line.contains(": error:"))
}

/// Interactive Macaulay2 echoes input and prints `oN = value` / `oN : Type`
/// labels. Output display is disabled when the session starts, so what remains
/// is the echoed request (removed here) and type labels.
fn macaulay2_clean(output: &str, request: &str) -> String {
    let echoed: std::collections::HashSet<&str> = request.lines().map(str::trim_end).collect();
    let kept: Vec<&str> = output
        .lines()
        .filter(|line| {
            let line = line.trim_end();
            if echoed.contains(line) {
                return false;
            }
            let is_type_label = line
                .strip_prefix('o')
                .and_then(|rest| rest.split_once(" : "))
                .map(|(number, _)| number.chars().all(|c| c.is_ascii_digit()))
                .unwrap_or(false);
            !is_type_label
        })
        .collect();
    kept.join("\n").trim().to_string()
}

/// Z3 prints models as nested S-expressions; append a readable summary.
fn z3_clean(output: &str, _request: &str) -> String {
    let mut summary = String::new();
    let mut lines = output.lines();
    while let Some(line) = lines.next() {
        let trimmed = line.trim();
        let Some(rest) = trimmed.strip_prefix("(define-fun ") else {
            continue;
        };
        let mut parts = rest.split_whitespace();
        let name = parts.next().unwrap_or("");
        if parts.next() != Some("()") {
            continue;
        }
        let _sort = parts.next();
        let mut value: String = parts.collect::<Vec<_>>().join(" ");
        value = value.trim_end_matches(')').trim().to_string();
        let mut depth = trimmed.matches('(').count() as i32 - trimmed.matches(')').count() as i32;
        while depth > 0 {
            let Some(next) = lines.next() else { break };
            depth += next.matches('(').count() as i32 - next.matches(')').count() as i32;
            let piece = next.trim().trim_end_matches(')').trim();
            if !piece.is_empty() {
                if !value.is_empty() {
                    value.push(' ');
                }
                value.push_str(piece);
            }
        }
        if !name.is_empty() && !value.is_empty() {
            summary.push_str(&format!("{name} = {value}\n"));
        }
    }
    if summary.is_empty() {
        output.to_string()
    } else {
        format!("{output}\nModel:\n{summary}")
    }
}

const Z3_SESSION: RawSessionSpec = RawSessionSpec {
    args: &["-in", "-smt2"],
    label: "Z3",
    setup: None,
    sentinel: z3_sentinel,
    failed: z3_failed,
    clean: z3_clean,
};

const POLYMAKE_SESSION: RawSessionSpec = RawSessionSpec {
    // Start with the polytope application, which the starter cells use;
    // further applications can be loaded from a cell.
    args: &["-A", "polytope", "-"],
    label: "Polymake",
    setup: Some("$| = 1;\n"),
    sentinel: polymake_sentinel,
    failed: polymake_failed,
    clean: identity_clean,
};

const MACAULAY2_SESSION: RawSessionSpec = RawSessionSpec {
    args: &[
        "--silent",
        "--no-prompts",
        "-q",
        "--no-readline",
        "--no-debug",
    ],
    label: "Macaulay2",
    // Interactive M2 prints every result; notebook cells use script semantics
    // (explicit `print` / `<<`) like the previous one-shot mode.
    setup: Some("Thing#{Standard,Print} = x -> ();\n"),
    sentinel: macaulay2_sentinel,
    failed: macaulay2_failed,
    clean: macaulay2_clean,
};

/// Only drop echoed input: the user asked to see expression values.
fn macaulay2_echo_clean(output: &str, request: &str) -> String {
    let echoed: std::collections::HashSet<&str> = request.lines().map(str::trim_end).collect();
    output
        .lines()
        .filter(|line| !echoed.contains(line.trim_end()))
        .collect::<Vec<_>>()
        .join("\n")
        .trim()
        .to_string()
}

const MACAULAY2_REPL_SESSION: RawSessionSpec = RawSessionSpec {
    args: &[
        "--silent",
        "--no-prompts",
        "-q",
        "--no-readline",
        "--no-debug",
    ],
    label: "Macaulay2",
    setup: None,
    sentinel: macaulay2_sentinel,
    failed: macaulay2_failed,
    clean: macaulay2_echo_clean,
};

/// Run code in a persistent line-oriented process so state carries over
/// between cells. A unique sentinel printed after the cell marks the end of
/// its output.
fn run_in_raw_session(
    key: &str,
    executable: &str,
    code: &str,
    limit: Duration,
    context: RunContext<'_>,
    spec: &RawSessionSpec,
) -> Result<RunResult, String> {
    let label = spec.label;
    let RunContext {
        run_id,
        app,
        restricted,
    } = context;
    let kernel_handle = {
        let mut kernels = KERNELS
            .lock()
            .map_err(|_| format!("The {label} session is unavailable"))?;
        match kernels.get(key) {
            Some((kernel, _, _)) => kernel.clone(),
            None => {
                let mut command = command(executable);
                command.args(spec.args);
                apply_sandbox(&mut command, restricted);
                let kernel = Arc::new(Mutex::new(start_session(
                    command,
                    &format!("{label} session (`{executable}`)"),
                    SessionReader::Lines,
                )?));
                let child = kernel
                    .lock()
                    .map_err(|_| format!("The {label} session is unavailable"))?
                    .child
                    .clone();
                evict_older_kernels(&mut kernels, key);
                let epoch = KERNEL_EPOCH.load(Ordering::SeqCst);
                kernels.insert(key.to_string(), (kernel.clone(), child, epoch));
                kernel
            }
        }
    };
    let mut kernel = kernel_handle
        .lock()
        .map_err(|_| format!("The {label} session is unavailable"))?;

    // Drop messages left over from the previous run (for example the type
    // label printed after the sentinel) before starting a new one.
    while kernel.lines.try_recv().is_ok() {}

    let sentinel = format!(
        "TAU_DONE_{}_{}",
        KERNEL_REQUESTS.fetch_add(1, Ordering::Relaxed),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|duration| duration.as_nanos())
            .unwrap_or_default()
    );
    let setup = spec.setup.unwrap_or("");
    let sentinel_text = (spec.sentinel)(&sentinel);
    let request = format!("{setup}{}\n{sentinel_text}\n", code.trim_end());
    if let Err(error) = kernel
        .stdin
        .write_all(request.as_bytes())
        .and_then(|_| kernel.stdin.flush())
    {
        kill_kernel(&kernel);
        drop(kernel);
        drop_kernel(key, &kernel_handle);
        return Err(format!(
            "The {label} session ended before the cell could run: {error}"
        ));
    }

    let cancelled = Arc::new(AtomicBool::new(false));
    let process = Arc::new(RunningProcess {
        child: kernel.child.clone(),
        cancelled: cancelled.clone(),
        // These runtimes have no driver to acknowledge SIGINT, so cancel kills
        // the process and the next run starts a fresh session.
        interruptible: false,
    });
    if let Some(id) = run_id {
        if let Ok(mut running) = RUNNING.lock() {
            running.insert(id.to_string(), process);
        }
    }

    let started = Instant::now();
    let mut output = String::new();
    let mut truncated = false;
    let mut completed = false;
    let mut timed_out = false;
    loop {
        let remaining = limit.saturating_sub(started.elapsed());
        if remaining.is_zero() {
            timed_out = true;
            break;
        }
        match kernel.lines.recv_timeout(remaining) {
            Ok(line) => {
                if line.trim() == sentinel {
                    completed = true;
                    break;
                }
                if let Some(app) = app {
                    emit_run_output(app, run_id, "stdout", &format!("{line}\n"));
                }
                if !truncated {
                    if output.len() + line.len() + 1 > MAX_OUTPUT_BYTES {
                        truncated = true;
                        // Make room for the marker even when the buffer is
                        // already close to the limit.
                        let keep = MAX_OUTPUT_BYTES.saturating_sub(OUTPUT_TRUNCATED_MARKER.len());
                        if output.len() > keep {
                            let mut cut = keep;
                            while cut > 0 && !output.is_char_boundary(cut) {
                                cut -= 1;
                            }
                            output.truncate(cut);
                        }
                        let room = keep.saturating_sub(output.len());
                        let mut cut = room.min(line.len());
                        while cut > 0 && !line.is_char_boundary(cut) {
                            cut -= 1;
                        }
                        output.push_str(&line[..cut]);
                        output.push_str(&String::from_utf8_lossy(OUTPUT_TRUNCATED_MARKER));
                    } else {
                        output.push_str(&line);
                        output.push('\n');
                    }
                }
            }
            Err(RecvTimeoutError::Timeout) => {
                timed_out = true;
                break;
            }
            Err(RecvTimeoutError::Disconnected) => break,
        }
    }

    if let Some(id) = run_id {
        if let Ok(mut running) = RUNNING.lock() {
            running.remove(id);
        }
    }

    let was_cancelled = cancelled.load(Ordering::SeqCst);
    if completed && !was_cancelled {
        let errors = kernel
            .stderr_log
            .lock()
            .map(|mut log| std::mem::take(&mut *log))
            .unwrap_or_default();
        let output = (spec.clean)(&output, &request);
        let success = !(spec.failed)(&output) && !(spec.failed)(&errors);
        return Ok(RunResult::new(output, errors, success, false));
    }

    kill_kernel(&kernel);
    let log = kernel
        .stderr_log
        .lock()
        .map(|log| log.clone())
        .unwrap_or_default();
    drop(kernel);
    drop_kernel(key, &kernel_handle);

    let mut stderr = String::new();
    if was_cancelled {
        stderr.push_str(&format!(
            "Execution cancelled; the {label} session was restarted."
        ));
    } else if timed_out {
        stderr.push_str(&format!(
            "Execution timed out after {} second(s); the {label} session was restarted.",
            limit.as_secs()
        ));
    } else {
        stderr.push_str(&format!("The {label} session ended unexpectedly."));
        if !log.trim().is_empty() {
            stderr.push_str("\n\n");
            stderr.push_str(log.trim());
        }
    }
    let mut result = RunResult::new(output, stderr, false, timed_out);
    result.cancelled = was_cancelled;
    Ok(result)
}

#[tauri::command]
fn run_z3(
    code: String,
    executable: Option<String>,
    timeout_secs: Option<u64>,
    run_id: Option<String>,
    session: Option<String>,
    app: tauri::AppHandle,
    restricted: Option<bool>,
) -> Result<RunResult, String> {
    let bin = resolve_executable(executable, "z3");
    check_executable(&bin)?;
    let key = format!(
        "{}:z3:{}:{}",
        session.as_deref().unwrap_or("default"),
        bin,
        restricted.unwrap_or(false)
    );
    run_in_raw_session(
        &key,
        &bin,
        &code,
        execution_timeout(timeout_secs),
        RunContext {
            run_id: run_id.as_deref(),
            app: Some(&app),
            restricted,
        },
        &Z3_SESSION,
    )
    .map_err(|error| {
        format!(
            "Could not start Z3 (`{bin}`). Check the executable path in Settings. Details: {error}"
        )
    })
}

/// Remember a freshly exported PDF, removing any previous export first. Only
/// the newest PDF is referenced by the UI, so older copies are dead weight.
fn track_pdf_export(dest: PathBuf) {
    if let Ok(mut exports) = PDF_EXPORTS.lock() {
        for old in exports.drain(..) {
            let _ = std::fs::remove_file(&old);
        }
        exports.push(dest);
    }
}

/// Remove every PDF this process exported (used on exit).
#[tauri::command]
fn clear_pdf_exports() {
    if let Ok(mut exports) = PDF_EXPORTS.lock() {
        for path in exports.drain(..) {
            let _ = std::fs::remove_file(&path);
        }
    }
}

/// Parse the process id out of a `tau-export-<pid>-<stamp>.pdf` filename.
fn export_pid(name: &str) -> Option<u32> {
    name.strip_prefix("tau-export-")?
        .split('-')
        .next()?
        .parse()
        .ok()
}

/// Whether a process with this id currently exists.
#[cfg(unix)]
fn process_is_alive(pid: u32) -> bool {
    let Ok(pid) = libc::pid_t::try_from(pid) else {
        return false;
    };
    // Signal 0 performs existence and permission checks without sending a
    // signal. EPERM still means the process exists, just under another user.
    let result = unsafe { libc::kill(pid, 0) };
    result == 0 || std::io::Error::last_os_error().raw_os_error() == Some(libc::EPERM)
}

#[cfg(not(unix))]
fn process_is_alive(_pid: u32) -> bool {
    // There is no portable liveness check here, so leave other files alone.
    true
}

/// Remove PDFs left in `dir` by earlier runs that crashed before their exit
/// cleanup could run. Exports belonging to a live Tau process are kept so a
/// second window does not delete the first one's PDF.
fn sweep_stale_pdf_exports_in(dir: &std::path::Path) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let name = entry.file_name();
        let Some(name) = name.to_str() else {
            continue;
        };
        if !name.starts_with("tau-export-") || !name.ends_with(".pdf") {
            continue;
        }
        match export_pid(name) {
            Some(pid) if pid == std::process::id() => continue,
            Some(pid) if process_is_alive(pid) => continue,
            _ => {
                let _ = std::fs::remove_file(entry.path());
            }
        }
    }
}

fn sweep_stale_pdf_exports() {
    sweep_stale_pdf_exports_in(&std::env::temp_dir());
}

#[tauri::command]
fn compile_latex(
    source: String,
    engine: Option<String>,
    timeout_secs: Option<u64>,
    run_id: Option<String>,
    app: tauri::AppHandle,
    restricted: Option<bool>,
) -> Result<RunResult, String> {
    let dir = tempfile::tempdir()
        .map_err(|error| format!("Could not create a temp directory: {error}"))?;
    let tex_path = dir.path().join("tau-export.tex");
    std::fs::write(&tex_path, source)
        .map_err(|error| format!("Could not write the LaTeX source: {error}"))?;

    let bin = resolve_executable(engine, "pdflatex");
    check_executable(&bin)?;
    let mut command = command(&bin);
    command.current_dir(dir.path()).args([
        "-interaction=nonstopmode",
        "-halt-on-error",
        "tau-export.tex",
    ]);
    apply_sandbox(&mut command, restricted);

    let mut run = run_command(
        command,
        execution_timeout(timeout_secs),
        run_id.as_deref(),
        Some(&app),
    )
    .map_err(|error| {
        format!("Could not start LaTeX. Check the engine path in Settings. Details: {error}")
    })?;

    if run.success {
        let pdf = dir.path().join("tau-export.pdf");
        if pdf.exists() {
            let stamp = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_millis();
            let dest =
                std::env::temp_dir().join(format!("tau-export-{}-{stamp}.pdf", std::process::id()));
            std::fs::copy(&pdf, &dest)
                .map_err(|error| format!("Could not save the PDF: {error}"))?;
            // Drop the previous export so PDFs do not pile up in the temp dir.
            track_pdf_export(dest.clone());
            run.stdout
                .push_str(&format!("\nPDF created at: {}", dest.display()));
            run.pdf_path = Some(dest.to_string_lossy().into_owned());
        }
    }

    Ok(run)
}

fn mathlib_available(project: Option<&str>) -> bool {
    let Some(dir) = project.map(str::trim).filter(|value| !value.is_empty()) else {
        return false;
    };
    let root = PathBuf::from(dir);
    if !root.is_dir() {
        return false;
    }
    root.join(".lake/packages/mathlib/Mathlib.lean").is_file()
        || root.join(".lake/packages/mathlib/Mathlib").is_dir()
        || root.join("Mathlib.lean").is_file()
        || root.join("Mathlib").is_dir()
}

/// Probe a runtime's version with a hard deadline.
///
/// Returns whether it ran successfully and its first non-empty output line. A
/// hung process (slow interpreter startup, license prompt) is killed when the
/// timeout elapses instead of blocking the caller forever.
fn probe_version(bin: &str, timeout: Duration) -> (bool, String) {
    probe_version_args(bin, &["--version"], timeout)
}

/// `iverilog` prints its version with `-V` and rejects `--version`.
fn probe_iverilog(bin: &str, timeout: Duration) -> (bool, String) {
    probe_version_args(bin, &["-V"], timeout)
}

fn probe_version_args(bin: &str, args: &[&str], timeout: Duration) -> (bool, String) {
    if bin.trim().is_empty() {
        return (false, String::new());
    }
    let mut child = match Command::new(bin)
        .env("PATH", search_path())
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
    {
        Ok(child) => child,
        Err(_) => return (false, String::new()),
    };

    let deadline = Instant::now() + timeout;
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) => {
                if Instant::now() >= deadline {
                    let _ = child.kill();
                    let _ = child.wait();
                    return (false, format!("timed out after {}s", timeout.as_secs()));
                }
                thread::sleep(Duration::from_millis(50));
            }
            Err(_) => {
                let _ = child.kill();
                let _ = child.wait();
                return (false, String::new());
            }
        }
    };

    let mut text = String::new();
    if let Some(mut out) = child.stdout.take() {
        let _ = out.read_to_string(&mut text);
    }
    if text.trim().is_empty() {
        if let Some(mut err) = child.stderr.take() {
            text.clear();
            let _ = err.read_to_string(&mut text);
        }
    }
    let version = text
        .lines()
        .find(|line| !line.trim().is_empty())
        .unwrap_or_default()
        .trim()
        .to_string();
    (status.success(), version)
}

#[tauri::command]
fn check_tools(
    sage: Option<String>,
    python: Option<String>,
    macaulay2: Option<String>,
    polymake: Option<String>,
    julia: Option<String>,
    z3: Option<String>,
    lean: Option<String>,
    dafny: Option<String>,
    verilog: Option<String>,
    lean_project: Option<String>,
    pdflatex: Option<String>,
) -> serde_json::Value {
    let mathlib = mathlib_available(lean_project.as_deref());
    let sage_bin = resolve_executable(sage, "sage");
    let python_bin = resolve_executable(python, "python3");
    let macaulay2_bin = resolve_executable(macaulay2, "M2");
    let polymake_bin = resolve_executable(polymake, "polymake");
    let julia_bin = resolve_executable(julia, "julia");
    let z3_bin = resolve_executable(z3, "z3");
    let lean_bin = resolve_executable(lean, "lean");
    let dafny_bin = resolve_executable(dafny, "dafny");
    let verilog_bin = resolve_executable(verilog, "iverilog");
    let latex_bin = resolve_executable(pdflatex, "pdflatex");

    // Probe independently so a slow Sage startup does not delay the other checks.
    let sage_task = {
        let bin = sage_bin.clone();
        thread::spawn(move || probe_version(&bin, TOOL_PROBE_TIMEOUT))
    };
    let python_task = {
        let bin = python_bin.clone();
        thread::spawn(move || probe_version(&bin, TOOL_PROBE_TIMEOUT))
    };
    let macaulay2_task = {
        let bin = macaulay2_bin.clone();
        thread::spawn(move || probe_version(&bin, TOOL_PROBE_TIMEOUT))
    };
    let polymake_task = {
        let bin = polymake_bin.clone();
        thread::spawn(move || probe_version(&bin, TOOL_PROBE_TIMEOUT))
    };
    let julia_task = {
        let bin = julia_bin.clone();
        thread::spawn(move || probe_version(&bin, TOOL_PROBE_TIMEOUT))
    };
    let z3_task = {
        let bin = z3_bin.clone();
        thread::spawn(move || probe_version(&bin, TOOL_PROBE_TIMEOUT))
    };
    let lean_task = {
        let bin = lean_bin.clone();
        thread::spawn(move || probe_version(&bin, TOOL_PROBE_TIMEOUT))
    };
    let dafny_task = {
        let bin = dafny_bin.clone();
        thread::spawn(move || probe_version(&bin, TOOL_PROBE_TIMEOUT))
    };
    let verilog_task = {
        let bin = verilog_bin.clone();
        thread::spawn(move || probe_iverilog(&bin, TOOL_PROBE_TIMEOUT))
    };
    let latex_task = {
        let bin = latex_bin.clone();
        thread::spawn(move || probe_version(&bin, TOOL_PROBE_TIMEOUT))
    };

    let (sage_ok, sage_version) = sage_task.join().unwrap_or((false, String::new()));
    let (python_ok, python_version) = python_task.join().unwrap_or((false, String::new()));
    let (macaulay2_ok, macaulay2_version) = macaulay2_task.join().unwrap_or((false, String::new()));
    let (polymake_ok, polymake_version) = polymake_task.join().unwrap_or((false, String::new()));
    let (oscar_ok, oscar_version) = julia_task.join().unwrap_or((false, String::new()));
    let (z3_ok, z3_version) = z3_task.join().unwrap_or((false, String::new()));
    let (lean_ok, lean_version) = lean_task.join().unwrap_or((false, String::new()));
    let (dafny_ok, dafny_version) = dafny_task.join().unwrap_or((false, String::new()));
    let (verilog_ok, verilog_version) = verilog_task.join().unwrap_or((false, String::new()));
    let (latex_ok, latex_version) = latex_task.join().unwrap_or((false, String::new()));

    serde_json::json!({
        "sage": sage_ok,
        "python": python_ok,
        "macaulay2": macaulay2_ok,
        "polymake": polymake_ok,
        "oscar": oscar_ok,
        "z3": z3_ok,
        "lean": lean_ok,
        "dafny": dafny_ok,
        "verilog": verilog_ok,
        "mathlib": mathlib,
        "pdflatex": latex_ok,
        "paths": {
            "sage": sage_bin,
            "python": python_bin,
            "macaulay2": macaulay2_bin,
            "polymake": polymake_bin,
            "oscar": julia_bin,
            "z3": z3_bin,
            "lean": lean_bin,
            "dafny": dafny_bin,
            "verilog": verilog_bin,
            "pdflatex": latex_bin,
        },
        "versions": {
            "sage": sage_version,
            "python": python_version,
            "macaulay2": macaulay2_version,
            "polymake": polymake_version,
            "oscar": oscar_version,
            "z3": z3_version,
            "lean": lean_version,
            "dafny": dafny_version,
            "verilog": verilog_version,
            "pdflatex": latex_version,
        },
    })
}

/// Snapshot the file's modification time and size, or `None` if it is missing.
fn file_stamp(path: &std::path::Path) -> Option<FileStamp> {
    let metadata = std::fs::metadata(path).ok()?;
    let modified = metadata
        .modified()
        .ok()
        .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|duration| duration.as_nanos().to_string())
        .unwrap_or_default();
    Some(FileStamp {
        modified,
        size: metadata.len(),
    })
}

fn document_extension(path: &std::path::Path) -> Option<String> {
    path.extension()
        .and_then(|extension| extension.to_str())
        .map(|extension| extension.to_ascii_lowercase())
}

/// Only notebooks (and JSON exports) may be read. This keeps a compromised
/// renderer from using `read_document` to exfiltrate arbitrary local files.
fn check_readable_document(path: &str) -> Result<(), String> {
    let extension = document_extension(std::path::Path::new(path));
    if extension
        .as_deref()
        .map(|extension| READ_DOCUMENT_EXTENSIONS.contains(&extension))
        .unwrap_or(false)
    {
        Ok(())
    } else {
        Err(format!(
            "Refusing to read {path}: Tau only opens .tau and .json notebooks."
        ))
    }
}

/// Exports use the same writer, so allow Markdown and LaTeX destinations too.
fn check_writable_document(path: &str, length: usize) -> Result<(), String> {
    let extension = document_extension(std::path::Path::new(path));
    if !extension
        .as_deref()
        .map(|extension| WRITE_DOCUMENT_EXTENSIONS.contains(&extension))
        .unwrap_or(false)
    {
        return Err(format!(
            "Refusing to write {path}: Tau only saves .tau, .json, .tex, and .md files."
        ));
    }
    if length as u64 > MAX_DOCUMENT_BYTES {
        return Err(format!(
            "Refusing to write {path}: the document is {} bytes, which exceeds the {} byte limit.",
            length, MAX_DOCUMENT_BYTES
        ));
    }
    Ok(())
}

#[derive(Serialize)]
struct DocumentSnapshot {
    text: String,
    stamp: Option<FileStamp>,
}

#[tauri::command]
fn read_document(path: String) -> Result<DocumentSnapshot, String> {
    check_readable_document(&path)?;
    let metadata =
        std::fs::metadata(&path).map_err(|error| format!("Could not read {path}: {error}"))?;
    if !metadata.is_file() {
        return Err(format!("Could not read {path}: it is not a file."));
    }
    if metadata.len() > MAX_DOCUMENT_BYTES {
        return Err(format!(
            "Refusing to read {path}: the notebook is {} bytes, which exceeds the {} byte limit.",
            metadata.len(),
            MAX_DOCUMENT_BYTES
        ));
    }
    let text = std::fs::read_to_string(&path)
        .map_err(|error| format!("Could not read {path}: {error}"))?;
    // Read the stamp immediately so the content and fingerprint describe the
    // same on-disk state.
    let stamp = file_stamp(std::path::Path::new(&path));
    Ok(DocumentSnapshot { text, stamp })
}

/// Write a document atomically.
///
/// When `guard` is set, `expected` is the stamp observed at the last read or
/// write. If the file no longer matches, the write is refused so an autosave
/// cannot silently clobber an external edit. Returns the new stamp.
#[tauri::command]
fn write_document(
    path: String,
    contents: String,
    guard: Option<bool>,
    expected: Option<FileStamp>,
) -> Result<Option<FileStamp>, String> {
    check_writable_document(&path, contents.len())?;
    let target = PathBuf::from(&path);
    if guard.unwrap_or(false) {
        let current = file_stamp(&target);
        if current != expected {
            return Err(
                "This notebook changed on disk since it was last read or saved. Reopen it or use Save As to overwrite."
                    .to_string(),
            );
        }
    }

    let parent = target
        .parent()
        .filter(|parent| !parent.as_os_str().is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("."));

    // A unique temp file in the destination directory keeps concurrent saves
    // (autosave plus ⌘S) from clobbering each other's staging file.
    let mut file = tempfile::Builder::new()
        .prefix(".tau-save-")
        .tempfile_in(&parent)
        .map_err(|error| format!("Could not create a temporary file next to {path}: {error}"))?;

    // Keep the notebook's existing permissions (or the usual 0644 for a new
    // file); NamedTempFile defaults to 0600, which would make saved notebooks
    // unexpectedly private.
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mode = std::fs::metadata(&target)
            .map(|metadata| metadata.permissions().mode() & 0o777)
            .unwrap_or(0o644);
        let _ = file
            .as_file()
            .set_permissions(std::fs::Permissions::from_mode(mode));
    }

    file.write_all(contents.as_bytes())
        .and_then(|_| file.flush())
        .and_then(|_| file.as_file().sync_all())
        .map_err(|error| format!("Could not write {path}: {error}"))?;

    // `persist` atomically replaces an existing file on both Unix and Windows.
    // Do not delete the target first: a failed rename would then destroy the
    // previous save.
    file.persist(&target)
        .map_err(|error| format!("Could not write {path}: {}", error.error))?;

    // Flush the directory entry so the rename survives a power loss.
    #[cfg(unix)]
    {
        if let Ok(directory) = std::fs::File::open(&parent) {
            let _ = directory.sync_all();
        }
    }

    Ok(file_stamp(&target))
}

#[tauri::command]
fn open_path(path: String) -> Result<(), String> {
    let candidate = PathBuf::from(&path);
    if !candidate.exists() {
        return Err(format!("File does not exist: {path}"));
    }

    // Only Tau's own PDF exports may be opened by the OS. Anything else could
    // launch an application or script chosen by notebook content.
    let canonical = candidate
        .canonicalize()
        .map_err(|error| format!("Could not open {path}: {error}"))?;
    let temp = std::env::temp_dir();
    let canonical_temp = temp.canonicalize().unwrap_or(temp);
    let name = canonical
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or_default();
    let is_export = name.starts_with("tau-export-") && name.ends_with(".pdf");
    if !canonical.starts_with(&canonical_temp) || !is_export {
        return Err(format!(
            "Refusing to open {path}: only PDFs exported by Tau can be opened."
        ));
    }

    #[cfg(target_os = "macos")]
    let mut command = Command::new("open");
    #[cfg(target_os = "windows")]
    let mut command = {
        let mut command = Command::new("cmd");
        command.args(["/C", "start", ""]);
        command
    };
    #[cfg(all(unix, not(target_os = "macos")))]
    let mut command = Command::new("xdg-open");

    // `--` stops a path that begins with `-` from being parsed as an option.
    #[cfg(not(target_os = "windows"))]
    command.arg("--");

    command
        .arg(&canonical)
        .spawn()
        .map(|_| ())
        .map_err(|error| format!("Could not open {path}: {error}"))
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
            run_sage,
            run_python,
            run_macaulay2,
            run_polymake,
            run_oscar,
            run_z3,
            run_lean,
            run_dafny,
            run_verilog,
            compile_latex,
            cancel_run,
            reset_kernels,
            reset_runtime,
            check_tools,
            read_document,
            write_document,
            clear_pdf_exports,
            open_path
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn executable_falls_back_only_when_unset() {
        assert_eq!(resolve_executable(None, "sage"), "sage");
        assert_eq!(resolve_executable(None, "python3"), "python3");
        assert_eq!(resolve_executable(Some("   ".to_string()), "sage"), "sage");
        assert_eq!(
            resolve_executable(Some(" /opt/bin/sage ".to_string()), "sage"),
            "/opt/bin/sage"
        );
    }

    #[test]
    fn timeout_is_clamped() {
        assert_eq!(execution_timeout(None), Duration::from_secs(120));
        assert_eq!(execution_timeout(Some(0)), Duration::from_secs(1));
        assert_eq!(execution_timeout(Some(9_999)), Duration::from_secs(3_600));
    }

    #[test]
    fn search_path_adds_common_tool_dirs_without_duplicates() {
        let dirs: Vec<PathBuf> = std::env::split_paths(&search_path()).collect();
        assert!(dirs.contains(&PathBuf::from("/usr/local/bin")));
        assert!(dirs.contains(&PathBuf::from("/opt/homebrew/bin")));
        if let Some(home) = std::env::var_os("HOME") {
            assert!(dirs.contains(&PathBuf::from(home).join(".juliaup/bin")));
        }
        let mut unique = dirs.clone();
        unique.sort();
        unique.dedup();
        assert_eq!(unique.len(), dirs.len());
    }

    #[cfg(unix)]
    fn python_available() -> bool {
        Command::new("python3")
            .arg("--version")
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .map(|status| status.success())
            .unwrap_or(false)
    }

    #[cfg(unix)]
    fn stop_test_kernel(key: &str) {
        if let Ok(mut kernels) = KERNELS.lock() {
            if let Some((_, child, _)) = kernels.remove(key) {
                if let Ok(mut child) = child.lock() {
                    let _ = child.kill();
                    let _ = child.wait();
                }
            }
        }
    }

    #[cfg(unix)]
    #[test]
    fn kernel_keeps_definitions_between_runs() {
        if !python_available() {
            return;
        }
        let key = format!("test-continuity-{}", std::process::id());
        let first = run_in_kernel(
            &key,
            "python",
            "python3",
            "x = 41\ndef double(value):\n    return value * 2",
            Duration::from_secs(10),
            RunContext {
                run_id: None,
                app: None,
                restricted: None,
            },
            false,
        )
        .expect("first run should start the session");
        assert!(first.success, "{}", first.stderr);

        let second = run_in_kernel(
            &key,
            "python",
            "python3",
            "print(double(x) + 0)",
            Duration::from_secs(10),
            RunContext {
                run_id: None,
                app: None,
                restricted: None,
            },
            false,
        )
        .expect("second run should reuse the session");
        assert!(second.success, "{}", second.stderr);
        assert_eq!(second.stdout.trim(), "82");
        stop_test_kernel(&key);
    }

    #[cfg(unix)]
    #[test]
    fn kernel_timeout_restarts_the_session() {
        if !python_available() {
            return;
        }
        let key = format!("test-timeout-{}", std::process::id());
        let result = run_in_kernel(
            &key,
            "python",
            "python3",
            "import time\ntime.sleep(30)",
            Duration::from_secs(1),
            RunContext {
                run_id: None,
                app: None,
                restricted: None,
            },
            false,
        )
        .expect("timeout should still return a result");
        assert!(result.timed_out);
        assert!(!result.success);
        stop_test_kernel(&key);
    }

    #[test]
    fn mathlib_detection_requires_a_project_with_mathlib() {
        assert!(!mathlib_available(None));
        assert!(!mathlib_available(Some("")));

        let dir = tempfile::tempdir().expect("temp dir should be created");
        let path = dir.path().to_string_lossy().into_owned();
        assert!(!mathlib_available(Some(&path)));

        std::fs::create_dir_all(dir.path().join(".lake/packages/mathlib"))
            .expect("mathlib dir should be created");
        std::fs::write(dir.path().join(".lake/packages/mathlib/Mathlib.lean"), "")
            .expect("mathlib file should be created");
        assert!(mathlib_available(Some(&path)));
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn restricted_mode_wraps_commands_in_sandbox_exec() {
        let mut command = Command::new("/bin/echo");
        command.arg("hello");
        apply_sandbox(&mut command, Some(true));
        assert_eq!(
            command.get_program(),
            std::ffi::OsStr::new("/usr/bin/sandbox-exec")
        );
        let args: Vec<String> = command
            .get_args()
            .map(|arg| arg.to_string_lossy().into_owned())
            .collect();
        assert!(args.iter().any(|arg| arg.contains("deny network")));
        assert!(args.iter().any(|arg| arg == "/bin/echo"));
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn unrestricted_mode_leaves_commands_alone() {
        let mut command = Command::new("/bin/echo");
        apply_sandbox(&mut command, None);
        assert_eq!(command.get_program(), std::ffi::OsStr::new("/bin/echo"));
    }

    #[cfg(unix)]
    fn write_script(dir: &std::path::Path, body: &str) -> PathBuf {
        use std::os::unix::fs::PermissionsExt;
        let path = dir.join("fake-tool");
        std::fs::write(&path, body).expect("write script");
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755))
            .expect("make script executable");
        path
    }

    #[cfg(unix)]
    #[test]
    fn runs_source_files_from_a_writable_temp_directory() {
        let dir = tempfile::tempdir().expect("temp dir");
        // A fake runtime: report its working directory and the script's
        // directory, then leave a side-effect file next to the script.
        let path = write_script(
            dir.path(),
            "#!/bin/sh\n\
             echo \"cwd:$(/bin/pwd -P)\"\n\
             echo \"script-dir:$(cd \"$(dirname \"$2\")\" && /bin/pwd -P)\"\n\
             echo \"arg:$1\"\n\
             cat \"$2\"\n\
             touch side-effect.txt\n",
        );
        let bin = path.to_string_lossy().into_owned();
        let result = run_source_file(
            "make tau;\n",
            ".dfy",
            "Dafny",
            &bin,
            &["verify"],
            Some(10),
            None,
            None,
            None,
        )
        .expect("script should run");
        assert!(result.success, "{}", result.stderr);
        assert!(result.stdout.contains("arg:verify"), "{}", result.stdout);
        assert!(result.stdout.contains("make tau;"), "{}", result.stdout);
        let field = |name: &str| {
            result
                .stdout
                .lines()
                .find_map(|line| line.strip_prefix(&format!("{name}:")))
                .map(str::to_owned)
                .unwrap_or_else(|| panic!("missing {name} in {}", result.stdout))
        };
        let cwd = field("cwd");
        assert_ne!(
            cwd, "/",
            "the read-only app working directory must not be used"
        );
        assert_eq!(cwd, field("script-dir"));
        // The script directory is temporary and removed after the run.
        assert!(!std::path::Path::new(&cwd).exists(), "{cwd}");
    }

    #[cfg(unix)]
    #[test]
    fn dafny_verifies_a_program() {
        if !runtime_available("dafny") {
            return;
        }
        let result = run_source_file(
            "method Inc(x: int) returns (y: int)\n  ensures y == x + 1\n{\n  y := x + 1;\n}",
            ".dfy",
            "Dafny",
            "dafny",
            &["verify"],
            Some(120),
            None,
            None,
            None,
        )
        .expect("dafny should run");
        assert!(result.success, "{} {}", result.stdout, result.stderr);

        let broken = run_source_file(
            "method Bad(x: int) returns (y: int)\n  ensures y > x\n{\n  y := x;\n}",
            ".dfy",
            "Dafny",
            "dafny",
            &["verify"],
            Some(120),
            None,
            None,
            None,
        )
        .expect("dafny should report the failure");
        assert!(!broken.success, "{}", broken.stdout);
    }

    #[cfg(unix)]
    #[test]
    fn verilog_compiles_then_simulates() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().expect("temp dir");
        let write = |name: &str, body: &str| {
            let path = dir.path().join(name);
            std::fs::write(&path, body).expect("write script");
            std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755))
                .expect("make script executable");
            path
        };
        // A fake toolchain: `iverilog` turns the source into an executable
        // image, and `vvp` runs it.
        let iverilog = write(
            "iverilog",
            "#!/bin/sh\n\
             while [ $# -gt 0 ]; do\n\
               case \"$1\" in\n\
                 -o) image=\"$2\"; shift 2 ;;\n\
                 -g*) shift ;;\n\
                 *) shift ;;\n\
               esac\n\
             done\n\
             printf '#!/bin/sh\\necho simulated\\n' > \"$image\"\n\
             chmod +x \"$image\"\n",
        );
        write("vvp", "#!/bin/sh\nsh \"$1\"\n");

        let result = run_verilog_source(
            "module t; endmodule",
            &iverilog.to_string_lossy(),
            Some(10),
            None,
            None,
            None,
        )
        .expect("fake verilog should run");
        assert!(result.success, "{} {}", result.stdout, result.stderr);
        assert!(result.stdout.contains("simulated"), "{}", result.stdout);
    }

    #[cfg(unix)]
    #[test]
    fn verilog_skips_simulation_when_compilation_fails() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().expect("temp dir");
        let iverilog = dir.path().join("iverilog");
        std::fs::write(
            &iverilog,
            "#!/bin/sh\necho 'design.v:1: syntax error' >&2\nexit 1\n",
        )
        .expect("write script");
        std::fs::set_permissions(&iverilog, std::fs::Permissions::from_mode(0o755))
            .expect("make script executable");
        let vvp = dir.path().join("vvp");
        std::fs::write(&vvp, "#!/bin/sh\necho ran-vvp\n").expect("write script");
        std::fs::set_permissions(&vvp, std::fs::Permissions::from_mode(0o755))
            .expect("make script executable");

        let result = run_verilog_source(
            "module t; endmodule",
            &iverilog.to_string_lossy(),
            Some(10),
            None,
            None,
            None,
        )
        .expect("fake verilog should run");
        assert!(!result.success);
        assert!(result.stderr.contains("syntax error"), "{}", result.stderr);
        assert!(!result.stdout.contains("ran-vvp"), "{}", result.stdout);
    }

    #[cfg(unix)]
    #[test]
    fn verilog_compiles_and_simulates_a_module() {
        // `iverilog --version` is unsupported, so probe with `-V`.
        let installed = command("iverilog")
            .arg("-V")
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .map(|status| status.success())
            .unwrap_or(false);
        if !installed {
            return;
        }
        let result = run_verilog_source(
            "module main;\n  initial begin\n    $display(\"hello %0d\", 2 + 2);\n    $finish;\n  end\nendmodule",
            "iverilog",
            Some(60),
            None,
            None,
            None,
        )
        .expect("verilog should run");
        assert!(result.success, "{} {}", result.stdout, result.stderr);
        assert!(result.stdout.contains("hello 4"), "{}", result.stdout);

        let broken = run_verilog_source(
            "module main;\n  initial begin\n    $display(\"missing semicolon\")\n  end\nendmodule",
            "iverilog",
            Some(60),
            None,
            None,
            None,
        )
        .expect("iverilog should report the failure");
        assert!(!broken.success, "{}", broken.stdout);
        assert!(broken.stderr.contains("error"), "{}", broken.stderr);
    }

    #[cfg(unix)]
    #[test]
    fn probe_version_reports_the_first_line() {
        let dir = tempfile::tempdir().expect("temp dir");
        let path = write_script(dir.path(), "#!/bin/sh\necho 'tau 1.2.3'\n");
        let bin = path.to_string_lossy().into_owned();
        let (ok, version) = probe_version(&bin, Duration::from_secs(5));
        assert!(ok);
        assert_eq!(version, "tau 1.2.3");
    }

    #[cfg(unix)]
    #[test]
    fn probe_version_gives_up_on_hung_tools() {
        let dir = tempfile::tempdir().expect("temp dir");
        // `exec` so the kill lands on the sleeping process itself.
        let path = write_script(dir.path(), "#!/bin/sh\nexec sleep 30\n");
        let bin = path.to_string_lossy().into_owned();
        let started = Instant::now();
        let (ok, version) = probe_version(&bin, Duration::from_millis(200));
        assert!(!ok);
        assert!(version.contains("timed out"), "got {version:?}");
        assert!(started.elapsed() < Duration::from_secs(5));
    }

    #[cfg(unix)]
    #[test]
    fn captures_stdout_and_success() {
        let mut command = Command::new("/bin/echo");
        command.arg("hello tau");
        let result =
            run_command(command, Duration::from_secs(5), None, None).expect("command should run");
        assert!(result.success);
        assert!(!result.timed_out);
        assert_eq!(result.stdout.trim(), "hello tau");
    }

    #[cfg(unix)]
    fn runtime_available(program: &str) -> bool {
        command(program)
            .arg("--version")
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .map(|status| status.success())
            .unwrap_or(false)
    }

    #[cfg(unix)]
    #[test]
    fn z3_session_keeps_assertions_between_runs() {
        if !runtime_available("z3") {
            return;
        }
        let key = format!("test-z3-continuity-{}", std::process::id());
        let first = run_in_raw_session(
            &key,
            "z3",
            "(declare-const x Int)\n(assert (= x 7))",
            Duration::from_secs(30),
            RunContext {
                run_id: None,
                app: None,
                restricted: None,
            },
            &Z3_SESSION,
        )
        .expect("z3 should start");
        assert!(first.success, "{}", first.stderr);
        let second = run_in_raw_session(
            &key,
            "z3",
            "(check-sat)\n(get-value (x))",
            Duration::from_secs(30),
            RunContext {
                run_id: None,
                app: None,
                restricted: None,
            },
            &Z3_SESSION,
        )
        .expect("z3 should respond");
        stop_test_kernel(&key);
        assert!(second.success, "{}", second.stderr);
        assert!(second.stdout.contains("sat"), "{}", second.stdout);
        assert!(second.stdout.contains('7'), "{}", second.stdout);
    }

    #[cfg(unix)]
    #[test]
    fn polymake_session_keeps_definitions_between_runs() {
        if !runtime_available("polymake") {
            return;
        }
        let key = format!("test-polymake-continuity-{}", std::process::id());
        let first = run_in_raw_session(
            &key,
            "polymake",
            "$c = cube(3);\nprint $c->F_VECTOR, \"\\n\";",
            Duration::from_secs(60),
            RunContext {
                run_id: None,
                app: None,
                restricted: None,
            },
            &POLYMAKE_SESSION,
        )
        .expect("polymake should start");
        assert!(first.success, "{} {}", first.stdout, first.stderr);
        let second = run_in_raw_session(
            &key,
            "polymake",
            "print $c->FACETS;",
            Duration::from_secs(60),
            RunContext {
                run_id: None,
                app: None,
                restricted: None,
            },
            &POLYMAKE_SESSION,
        )
        .expect("polymake should respond");
        let broken = run_in_raw_session(
            &key,
            "polymake",
            "$bad = ;",
            Duration::from_secs(60),
            RunContext {
                run_id: None,
                app: None,
                restricted: None,
            },
            &POLYMAKE_SESSION,
        )
        .expect("polymake should report the error");
        stop_test_kernel(&key);
        assert!(second.success, "{} {}", second.stdout, second.stderr);
        assert!(second.stdout.contains("1 1 0 0"), "{}", second.stdout);
        assert!(!broken.success, "{}", broken.stdout);
    }

    #[cfg(unix)]
    #[test]
    fn julia_session_keeps_definitions_between_runs() {
        if !runtime_available("julia") {
            return;
        }
        let key = format!("test-julia-continuity-{}", std::process::id());
        let first = run_in_kernel(
            &key,
            "julia",
            "julia",
            "x = 41\ndouble(value) = 2value",
            Duration::from_secs(60),
            RunContext {
                run_id: None,
                app: None,
                restricted: None,
            },
            false,
        )
        .expect("julia should start");
        assert!(first.success, "{}", first.stderr);
        let second = run_in_kernel(
            &key,
            "julia",
            "julia",
            "println(double(x) + 1)",
            Duration::from_secs(60),
            RunContext {
                run_id: None,
                app: None,
                restricted: None,
            },
            false,
        )
        .expect("julia should respond");
        stop_test_kernel(&key);
        assert!(second.success, "{}", second.stderr);
        assert!(second.stdout.contains("83"), "{}", second.stdout);
    }

    #[cfg(unix)]
    #[test]
    fn reads_lsp_frames_from_a_fake_server() {
        let dir = tempfile::tempdir().expect("temp dir");
        let path = write_script(
            dir.path(),
            "#!/bin/sh\nprintf 'Content-Length: 17\\r\\n\\r\\n{\"jsonrpc\":\"2.0\"}'\n",
        );
        let kernel = start_session(
            Command::new(&path),
            "fake LSP server",
            SessionReader::LspFrames,
        )
        .expect("fake server should start");
        let message = kernel
            .lines
            .recv_timeout(Duration::from_secs(5))
            .expect("a framed message");
        assert_eq!(message, "{\"jsonrpc\":\"2.0\"}");
        kill_kernel(&kernel);
    }

    #[test]
    fn filters_macaulay2_interpreter_noise() {
        let output = "R = QQ[x,y]\n\no2 : PolynomialRing\n42\n";
        assert_eq!(macaulay2_clean(output, "R = QQ[x,y]"), "42");
        assert!(macaulay2_failed(
            "stdio:1:1:(3):[1]: error: division by zero"
        ));
        assert!(!macaulay2_failed("42"));
    }

    #[cfg(unix)]
    #[test]
    fn caps_raw_session_output() {
        let key = format!("test-output-cap-{}", std::process::id());
        let spec = RawSessionSpec {
            args: &["-c", "yes tau | head -c 3000000; echo TAU_DONE_TEST"],
            label: "Test",
            setup: None,
            sentinel: |_| "TAU_DONE_TEST".to_string(),
            failed: |_| false,
            clean: identity_clean,
        };
        let result = run_in_raw_session(
            &key,
            "/bin/sh",
            "",
            Duration::from_secs(30),
            RunContext {
                run_id: None,
                app: None,
                restricted: None,
            },
            &spec,
        )
        .expect("test session should run");
        stop_test_kernel(&key);
        assert!(
            result.stdout.len() <= MAX_OUTPUT_BYTES,
            "len {}",
            result.stdout.len()
        );
        assert!(
            result.stdout.ends_with("[output truncated at 2 MB]\n"),
            "tail {:?}",
            &result.stdout[result.stdout.len().saturating_sub(80)..]
        );
    }

    #[test]
    fn formats_z3_models_readably() {
        let output = "sat\n(\n  (define-fun x () Int\n    6)\n  (define-fun y () Int\n    4)\n)\n";
        let cleaned = z3_clean(output, "");
        assert!(cleaned.contains("x = 6"), "{cleaned}");
        assert!(cleaned.contains("y = 4"), "{cleaned}");
    }

    #[cfg(unix)]
    #[test]
    fn reset_runtime_stops_only_that_runtime() {
        if !runtime_available("julia") || !runtime_available("z3") {
            return;
        }
        let session = format!("test-reset-{}", std::process::id());
        let julia_key = format!("{session}:julia:test");
        let z3_key = format!("{session}:z3:test");
        run_in_kernel(
            &julia_key,
            "julia",
            "julia",
            "x = 1",
            Duration::from_secs(30),
            RunContext {
                run_id: None,
                app: None,
                restricted: None,
            },
            false,
        )
        .expect("julia should start");
        run_in_raw_session(
            &z3_key,
            "z3",
            "(declare-const x Int)",
            Duration::from_secs(30),
            RunContext {
                run_id: None,
                app: None,
                restricted: None,
            },
            &Z3_SESSION,
        )
        .expect("z3 should start");

        reset_runtime(session.clone(), "julia".to_string());
        let remaining: Vec<String> = KERNELS
            .lock()
            .map(|kernels| kernels.keys().cloned().collect())
            .unwrap_or_default();
        assert!(!remaining.contains(&julia_key), "{remaining:?}");
        assert!(remaining.contains(&z3_key), "{remaining:?}");

        reset_runtime(session, "z3".to_string());
        let remaining: Vec<String> = KERNELS
            .lock()
            .map(|kernels| kernels.keys().cloned().collect())
            .unwrap_or_default();
        assert!(!remaining.contains(&z3_key), "{remaining:?}");
    }

    #[cfg(unix)]
    #[test]
    fn julia_session_returns_rich_displays() {
        if !runtime_available("julia") {
            return;
        }
        let key = format!("test-julia-display-{}", std::process::id());
        let code = r#"struct TauRich end
Base.show(io::IO, ::MIME"text/latex", ::TauRich) = print(io, "x^2")
TauRich()"#;
        let result = run_in_kernel(
            &key,
            "julia",
            "julia",
            code,
            Duration::from_secs(60),
            RunContext {
                run_id: None,
                app: None,
                restricted: None,
            },
            true,
        )
        .expect("julia should run");
        stop_test_kernel(&key);
        assert!(result.success, "{}", result.stderr);
        assert!(
            result
                .displays
                .iter()
                .any(|display| display.mime == "text/latex" && display.data == "x^2"),
            "displays: {}",
            result
                .displays
                .iter()
                .map(|display| display.mime.as_str())
                .collect::<Vec<_>>()
                .join(", ")
        );
    }

    #[cfg(unix)]
    fn session_pid(key: &str) -> Option<u32> {
        let kernels = KERNELS.lock().ok()?;
        let (_, child, _) = kernels.get(key)?;
        let child = child.lock().ok()?;
        Some(child.id())
    }

    #[cfg(unix)]
    #[test]
    fn lean_session_keeps_definitions_between_runs() {
        if !runtime_available("lean") {
            return;
        }
        let key = format!("test-lean-continuity-{}", std::process::id());
        let first = run_in_lean_session(
            &key,
            "lean",
            None,
            "def x := 41",
            Duration::from_secs(60),
            RunContext {
                run_id: None,
                app: None,
                restricted: None,
            },
        )
        .expect("lean should start");
        assert!(
            first.success,
            "stdout: {:?} stderr: {:?}",
            first.stdout, first.stderr
        );
        let pid_after_first = session_pid(&key);
        let second = run_in_lean_session(
            &key,
            "lean",
            None,
            "def x := 41\n#eval x + 1",
            Duration::from_secs(60),
            RunContext {
                run_id: None,
                app: None,
                restricted: None,
            },
        )
        .expect("lean should respond");
        let broken = run_in_lean_session(
            &key,
            "lean",
            None,
            "def x := 41\nexample : 1 = 2 := rfl",
            Duration::from_secs(60),
            RunContext {
                run_id: None,
                app: None,
                restricted: None,
            },
        )
        .expect("lean should report the error");
        let pending = run_in_lean_session(
            &key,
            "lean",
            None,
            "def x := 41\nexample : 1 = 2 := by",
            Duration::from_secs(60),
            RunContext {
                run_id: None,
                app: None,
                restricted: None,
            },
        )
        .expect("lean should report goals");
        assert_eq!(
            session_pid(&key),
            pid_after_first,
            "the Lean server should be reused"
        );
        stop_test_kernel(&key);
        assert!(pending.stdout.contains("1 = 2"), "{}", pending.stdout);
        assert!(
            second.success,
            "stdout: {:?} stderr: {:?}",
            second.stdout, second.stderr
        );
        assert!(
            second.stdout.contains("42"),
            "stdout: {:?} stderr: {:?}",
            second.stdout,
            second.stderr
        );
        assert!(
            !broken.success,
            "stdout: {:?} stderr: {:?}",
            broken.stdout, broken.stderr
        );
        assert!(
            broken.stdout.contains("error"),
            "stdout: {:?} stderr: {:?}",
            broken.stdout,
            broken.stderr
        );
    }

    #[cfg(unix)]
    #[test]
    fn macaulay2_session_keeps_definitions_between_runs() {
        if !runtime_available("M2") {
            return;
        }
        let key = format!("test-m2-continuity-{}", std::process::id());
        let first = run_in_raw_session(
            &key,
            "M2",
            "a = 41\nb = a + 1",
            Duration::from_secs(60),
            RunContext {
                run_id: None,
                app: None,
                restricted: None,
            },
            &MACAULAY2_SESSION,
        )
        .expect("M2 should start");
        assert!(first.success, "{} {}", first.stdout, first.stderr);
        let second = run_in_raw_session(
            &key,
            "M2",
            "print(b + 1)",
            Duration::from_secs(60),
            RunContext {
                run_id: None,
                app: None,
                restricted: None,
            },
            &MACAULAY2_SESSION,
        )
        .expect("M2 should respond");
        let broken = run_in_raw_session(
            &key,
            "M2",
            "1/0",
            Duration::from_secs(60),
            RunContext {
                run_id: None,
                app: None,
                restricted: None,
            },
            &MACAULAY2_SESSION,
        )
        .expect("M2 should report the error");
        stop_test_kernel(&key);
        assert!(second.success, "{} {}", second.stdout, second.stderr);
        assert!(second.stdout.contains("43"), "{}", second.stdout);
        assert!(!broken.success, "{} {}", broken.stdout, broken.stderr);
    }

    #[cfg(unix)]
    fn sage_available() -> bool {
        Command::new("sage")
            .arg("--version")
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .map(|status| status.success())
            .unwrap_or(false)
    }

    #[cfg(unix)]
    #[test]
    fn sage_show_returns_rich_displays() {
        if !sage_available() {
            return;
        }
        let key = "test-sage-show";
        let result = run_in_kernel(
            key,
            "sage",
            "sage",
            "x = var('x')\nshow(plot(sin(x), (x, -pi, pi)))\nP = polytopes.cube()\nP.show()\nshow(integrate(x**2, x))\nprint('plain text')",
            Duration::from_secs(120),
            RunContext {
                run_id: None,
                app: None,
                restricted: None,
            },
            false,
        )
        .expect("sage should run");
        stop_test_kernel(key);
        assert!(result.success, "{}", result.stderr);
        assert!(result.stdout.contains("plain text"), "{}", result.stdout);
        assert!(
            result
                .displays
                .iter()
                .any(|display| display.mime == "image/png" && !display.data.is_empty()),
            "missing 2D plot image"
        );
        let scene = result
            .displays
            .iter()
            .find(|display| display.mime == "application/vnd.tau.scene3d+json")
            .expect("missing interactive 3D scene");
        let scene: serde_json::Value =
            serde_json::from_str(&scene.data).expect("3D scene should be JSON");
        assert!(
            scene["surfaces"]
                .as_array()
                .map(|surfaces| !surfaces.is_empty())
                .unwrap_or(false),
            "3D scene should contain surfaces: {scene}"
        );
        assert!(
            !scene.to_string().contains("<script"),
            "3D scene should contain data only"
        );
        assert!(
            result
                .displays
                .iter()
                .any(|display| display.mime == "text/latex" && display.data.contains("frac")),
            "missing rendered math"
        );
    }

    #[cfg(unix)]
    #[test]
    fn stops_a_runaway_command() {
        let mut command = Command::new("/bin/sleep");
        command.arg("30");
        let started = Instant::now();
        let result = run_command(command, Duration::from_millis(150), None, None)
            .expect("command should run");
        assert!(!result.success);
        assert!(result.timed_out);
        assert!(started.elapsed() < Duration::from_secs(3));
        assert!(result.stderr.contains("timed out"));
    }

    #[cfg(unix)]
    #[test]
    fn caps_runaway_output() {
        let mut command = Command::new("/bin/sh");
        command.args(["-c", "yes tau | head -c 3000000"]);
        let result =
            run_command(command, Duration::from_secs(10), None, None).expect("command should run");
        assert!(result.stdout.len() <= MAX_OUTPUT_BYTES);
        assert!(result.stdout.ends_with("[output truncated at 2 MB]\n"));
    }

    #[test]
    fn writes_documents_without_leaving_temp_files() {
        let dir = tempfile::tempdir().expect("temp dir");
        let path = dir.path().join("note.tau");
        let contents = "{\"format\":\"tau\",\"version\":1}".to_string();

        write_document(
            path.to_string_lossy().into_owned(),
            contents.clone(),
            None,
            None,
        )
        .expect("document should write");
        assert_eq!(
            std::fs::read_to_string(&path).expect("saved file"),
            contents
        );

        let leftovers: Vec<_> = std::fs::read_dir(dir.path())
            .expect("list temp dir")
            .filter_map(Result::ok)
            .filter(|entry| {
                entry
                    .file_name()
                    .to_string_lossy()
                    .starts_with(".tau-save-")
            })
            .collect();
        assert!(
            leftovers.is_empty(),
            "temporary staging files should be renamed or removed"
        );
    }

    #[test]
    fn guarded_writes_refuse_to_clobber_external_edits() {
        let dir = tempfile::tempdir().expect("temp dir");
        let path = dir.path().join("note.tau");
        let path_string = path.to_string_lossy().into_owned();

        let first = write_document(path_string.clone(), "first".to_string(), Some(true), None)
            .expect("initial guarded write")
            .expect("stamp returned");
        assert_eq!(first, file_stamp(&path).expect("stamp on disk"));

        // Simulate another editor changing the file after we saved it.
        std::fs::write(&path, "external").expect("external edit");

        let blocked = write_document(
            path_string.clone(),
            "second".to_string(),
            Some(true),
            Some(first),
        );
        assert!(blocked.is_err(), "stale stamp should be rejected");
        assert_eq!(std::fs::read_to_string(&path).expect("disk"), "external");

        let current = file_stamp(&path).expect("current stamp");
        write_document(path_string, "third".to_string(), Some(true), Some(current))
            .expect("matching stamp should write");
        assert_eq!(std::fs::read_to_string(&path).expect("disk"), "third");
    }

    #[test]
    fn newer_pdf_exports_replace_older_files() {
        let dir = tempfile::tempdir().expect("temp dir");
        let first = dir.path().join("first.pdf");
        let second = dir.path().join("second.pdf");
        std::fs::write(&first, b"one").expect("first pdf");
        std::fs::write(&second, b"two").expect("second pdf");

        track_pdf_export(first.clone());
        track_pdf_export(second.clone());
        assert!(!first.exists(), "the previous export should be removed");
        assert!(second.exists(), "the newest export should be kept");

        clear_pdf_exports();
        assert!(!second.exists(), "exit cleanup should remove exports");
    }

    #[test]
    fn parses_export_pids() {
        assert_eq!(export_pid("tau-export-4321-1700000000.pdf"), Some(4321));
        assert_eq!(export_pid("tau-export-notanumber-1.pdf"), None);
        assert_eq!(export_pid("notes.pdf"), None);
        assert_eq!(export_pid("tau-export-.pdf"), None);
    }

    #[test]
    fn document_guards_limit_extensions_and_size() {
        assert!(check_readable_document("/tmp/notes.tau").is_ok());
        assert!(check_readable_document("/tmp/notes.TAU").is_ok());
        assert!(check_readable_document("/tmp/notes.json").is_ok());
        assert!(check_readable_document("/tmp/notes.txt").is_err());
        assert!(check_readable_document("/tmp/notes").is_err());

        assert!(check_writable_document("/tmp/notes.tau", 10).is_ok());
        assert!(check_writable_document("/tmp/notes.md", 10).is_ok());
        assert!(check_writable_document("/tmp/notes.tex", 10).is_ok());
        assert!(check_writable_document("/tmp/notes.sh", 10).is_err());
        assert!(
            check_writable_document("/tmp/notes.tau", (MAX_DOCUMENT_BYTES + 1) as usize).is_err()
        );
    }

    #[test]
    fn kernel_prefix_groups_sessions_without_runtime_settings() {
        assert_eq!(
            kernel_prefix("notebook-1:sage:sage:false").as_deref(),
            Some("notebook-1:sage:")
        );
        assert_eq!(kernel_prefix("single").as_deref(), None);
        assert_eq!(kernel_prefix(":sage:").as_deref(), None);
    }

    #[test]
    fn session_line_reader_bounds_oversized_lines() {
        let mut data = vec![b'a'; MAX_SESSION_LINE_BYTES + 16];
        data.extend_from_slice(b"\nafter\n");
        let mut lines: Vec<String> = Vec::new();
        for_each_session_line(std::io::Cursor::new(data), |line| {
            lines.push(line.to_string());
            true
        });
        assert!(
            lines
                .iter()
                .any(|line| line.contains("[tau: line truncated at 4 MB]")),
            "an oversized line should be truncated"
        );
        assert_eq!(lines.last().map(String::as_str), Some("after"));
    }

    #[cfg(unix)]
    #[test]
    fn sweep_removes_stale_pdf_exports_but_keeps_live_ones() {
        let dir = tempfile::tempdir().expect("temp dir");
        // A pid above the usual macOS/Linux pid_max is guaranteed to be dead.
        let stale = dir.path().join("tau-export-2000000000-1.pdf");
        let live = dir
            .path()
            .join(format!("tau-export-{}-1.pdf", std::process::id()));
        let unrelated = dir.path().join("notes.pdf");
        std::fs::write(&stale, b"stale").expect("stale export");
        std::fs::write(&live, b"live").expect("live export");
        std::fs::write(&unrelated, b"keep").expect("unrelated file");

        sweep_stale_pdf_exports_in(dir.path());

        assert!(
            !stale.exists(),
            "stale exports from crashed runs are removed"
        );
        assert!(live.exists(), "the current process's export is kept");
        assert!(unrelated.exists(), "unrelated files are left alone");
    }

    #[cfg(unix)]
    #[test]
    fn cancels_a_running_command() {
        let run_id = "tau-test-cancel";
        let handle = thread::spawn(move || {
            let mut command = Command::new("/bin/sleep");
            command.arg("30");
            run_command(command, Duration::from_secs(30), Some(run_id), None)
        });
        thread::sleep(Duration::from_millis(300));
        assert!(cancel_run("tau-test-cancel".to_string()));
        let result = handle
            .join()
            .expect("thread should finish")
            .expect("command should run");
        assert!(result.cancelled);
        assert!(!result.success);
        assert!(result.stderr.contains("cancelled"));
    }
}
