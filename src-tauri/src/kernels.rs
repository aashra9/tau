//! Extracted from the original monolithic lib.rs.

use std::{
    collections::HashMap,
    io::{BufRead, BufReader, Read, Write},
    process::{Child, ChildStdin, Command, Stdio},
    sync::{
        atomic::{AtomicBool, AtomicU64, Ordering},
        mpsc::{self, RecvTimeoutError},
        Arc, LazyLock, Mutex,
    },
    thread,
    time::{Duration, Instant},
};

use serde::Deserialize;

use crate::drivers::{JULIA_DRIVER, KERNEL_DRIVER, SAGE_PREAMBLE};
use crate::process::{
    apply_sandbox, command, emit_run_output, finish_run, isolate_process_group, terminate_child,
    RunningProcess, RUNNING,
};
use crate::{
    Display, RunResult, MAX_LSP_FRAME_BYTES, MAX_LSP_HEADER_BYTES, MAX_OUTPUT_BYTES,
    MAX_SESSION_LINE_BYTES, OUTPUT_TRUNCATED_MARKER,
};

/// Convert one buffered line to text, truncating at [`MAX_SESSION_LINE_BYTES`].
/// The slice may land inside a multi-byte character; lossy decoding replaces
/// the partial character rather than failing.
pub fn session_line_text(line: &[u8]) -> String {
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
pub fn for_each_session_line<R: Read>(pipe: R, mut on_line: impl FnMut(&str) -> bool) {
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

pub struct LeanState {
    uri: String,
    path: String,
    version: i64,
    opened: bool,
}

/// A long-lived code session (an interpreter or language server) so
/// definitions survive from cell to cell.
pub struct Kernel {
    pub child: Arc<Mutex<Child>>,
    pub stdin: ChildStdin,
    pub lines: mpsc::Receiver<String>,
    stderr_log: Arc<Mutex<String>>,
    /// Language-server bookkeeping for Lean sessions.
    lean: Option<LeanState>,
}

pub type KernelHandle = Arc<Mutex<Kernel>>;
/// The handle, its child process, and the reset epoch it was spawned under.
pub type KernelEntry = (KernelHandle, Arc<Mutex<Child>>, u64);

pub static KERNELS: LazyLock<Mutex<HashMap<String, KernelEntry>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));
pub static KERNEL_REQUESTS: AtomicU64 = AtomicU64::new(0);
/// Incremented by `reset_kernels`. Kernels spawned at or before the epoch are
/// stopped; kernels spawned after it survive, which prevents a slow reset from
/// killing the next document's session.
pub static KERNEL_EPOCH: AtomicU64 = AtomicU64::new(0);

#[derive(Deserialize)]
pub struct KernelResponse {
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
pub enum SessionReader {
    /// One message per line (JSON drivers and raw runtimes).
    Lines,
    /// LSP frames: `Content-Length` headers followed by a JSON body.
    LspFrames,
}

/// Wire up stdio, reader threads, and the kernel state for an already-built
/// command. Shared by the line-protocol sessions, the raw runtimes, and Lean's
/// language-server session.
pub fn start_session(
    mut command: Command,
    label: &str,
    reader: SessionReader,
) -> Result<Kernel, String> {
    isolate_process_group(&mut command);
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
                    // Bound the read itself: read_line would grow without
                    // limit before the size check could run.
                    match (&mut reader)
                        .take(MAX_LSP_HEADER_BYTES as u64)
                        .read_line(&mut header)
                    {
                        Ok(0) | Err(_) => return,
                        Ok(_) => {}
                    }
                    // Filling the cap without a newline means the line was
                    // longer than any real header.
                    if header.len() >= MAX_LSP_HEADER_BYTES && !header.ends_with('\n') {
                        return;
                    }
                    let header = header.trim_end();
                    if header.is_empty() {
                        break;
                    }
                    if let Some((name, value)) = header.split_once(':') {
                        if name.eq_ignore_ascii_case("content-length") {
                            // A malformed or conflicting length would desync
                            // the stream; stop instead of reading garbage.
                            let Ok(parsed) = value.trim().parse::<usize>() else {
                                return;
                            };
                            match length {
                                Some(existing) if existing != parsed => return,
                                _ => length = Some(parsed),
                            }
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
pub fn write_kernel_request(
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

pub fn spawn_kernel(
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
pub fn drop_kernel(key: &str, kernel: &KernelHandle) {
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

pub fn kill_kernel(kernel: &Kernel) {
    if let Ok(mut child) = kernel.child.lock() {
        terminate_child(&mut child);
        let _ = child.wait();
    }
}

/// Execution context shared by kernel runs.
pub struct RunContext<'a> {
    pub run_id: Option<&'a str>,
    pub app: Option<&'a tauri::AppHandle>,
    pub restricted: Option<bool>,
}

/// The `<notebook session>:<runtime>:` prefix shared by every kernel key for a
/// given runtime. The executable and sandbox mode are appended after it, so a
/// settings change produces a different key but the same prefix.
pub fn kernel_prefix(key: &str) -> Option<String> {
    let mut parts = key.splitn(3, ':');
    let session = parts.next()?;
    let runtime = parts.next()?;
    if session.is_empty() || runtime.is_empty() {
        return None;
    }
    Some(format!("{session}:{runtime}:"))
}

/// Remove older sessions for the same notebook + runtime (a settings change
/// produced a new kernel key) and return them, so the caller can stop them
/// without holding the global map lock.
pub fn take_older_kernels(
    kernels: &mut HashMap<String, KernelEntry>,
    key: &str,
) -> Vec<KernelEntry> {
    let Some(prefix) = kernel_prefix(key) else {
        return Vec::new();
    };
    let stale: Vec<String> = kernels
        .keys()
        .filter(|existing| existing.starts_with(&prefix) && existing.as_str() != key)
        .cloned()
        .collect();
    stale
        .into_iter()
        .filter_map(|stale_key| kernels.remove(&stale_key))
        .collect()
}

/// Stop sessions that were removed from the map. Called without the map lock
/// held so waiting on a child cannot stall other runtimes.
pub fn stop_kernels(entries: Vec<KernelEntry>) {
    for (_, child, _) in entries {
        if let Ok(mut child) = child.lock() {
            terminate_child(&mut child);
            let _ = child.wait();
        }
    }
}

/// Return the session for `key`, starting it with `spawn` when it is absent.
///
/// The blocking startup handshake (Sage imports can take a minute) deliberately
/// runs outside the global map lock: holding it would stall every other
/// runtime, `reset_kernels`, and app exit for the duration.
pub fn ensure_kernel(
    key: &str,
    spawn: impl FnOnce() -> Result<Kernel, String>,
) -> Result<KernelHandle, String> {
    if let Some((kernel, _, _)) = KERNELS
        .lock()
        .map_err(|_| "The code session is unavailable".to_string())?
        .get(key)
    {
        return Ok(kernel.clone());
    }

    // Start the session outside the lock.
    let kernel = Arc::new(Mutex::new(spawn()?));
    let child = kernel
        .lock()
        .map_err(|_| "The code session is unavailable".to_string())?
        .child
        .clone();

    let (handle, stale) = {
        let mut kernels = KERNELS
            .lock()
            .map_err(|_| "The code session is unavailable".to_string())?;
        // Another run may have started the same session while we were
        // starting ours: keep theirs and stop the duplicate below.
        if let Some((existing, _, _)) = kernels.get(key) {
            (existing.clone(), Vec::new())
        } else {
            let stale = take_older_kernels(&mut kernels, key);
            // Read the epoch while holding the map lock so a concurrent reset
            // either sees this entry or is ordered before it.
            let epoch = KERNEL_EPOCH.load(Ordering::SeqCst);
            kernels.insert(key.to_string(), (kernel.clone(), child, epoch));
            (kernel.clone(), stale)
        }
    };

    if !Arc::ptr_eq(&handle, &kernel) {
        // Lost the race: stop the session we started and use the existing one.
        if let Ok(kernel) = kernel.lock() {
            kill_kernel(&kernel);
        }
    }
    stop_kernels(stale);
    Ok(handle)
}

/// Run code inside the persistent session for `key`, starting one if needed.
pub fn run_in_kernel(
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
    // Changing the executable or sandbox mode creates a new key; ensure_kernel
    // stops the old session for the same notebook + runtime.
    let kernel_handle = ensure_kernel(key, || {
        spawn_kernel(language, executable, restricted, show_values)
    })?;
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
            running.insert(id.to_string(), process.clone());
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

    if let Some(response) = response {
        let was_cancelled = finish_run(run_id, &process);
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

    let was_cancelled = finish_run(run_id, &process);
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
pub fn reset_kernels() {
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
    stop_kernels(entries);
}

/// Stop the sessions for one runtime in one notebook session.
#[tauri::command]
pub fn reset_runtime(session: String, runtime: String) {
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
    stop_kernels(entries);
}

/// Stop a running cell by the run id the frontend passed to its run command.
#[tauri::command]
pub fn cancel_run(run_id: String) -> bool {
    // Set the flag while holding the map lock: run paths remove the entry and
    // read the flag under the same lock, so a cancel is either observed by the
    // run or arrives after it finished (and finds nothing to kill).
    let process = RUNNING.lock().ok().and_then(|running| {
        running.get(&run_id).map(|process| {
            process.cancelled.store(true, Ordering::SeqCst);
            process.clone()
        })
    });
    let Some(process) = process else {
        return false;
    };
    if process.interruptible {
        #[cfg(unix)]
        {
            if let Ok(child) = process.child.lock() {
                if unsafe { libc::kill(child.id() as libc::pid_t, libc::SIGINT) } == 0 {
                    return true;
                }
            }
        }
    }
    process
        .child
        .lock()
        .map(|mut child| {
            terminate_child(&mut child);
            true
        })
        .unwrap_or(false)
}

pub fn file_uri(path: &std::path::Path) -> String {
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
pub fn write_lsp(stdin: &mut ChildStdin, message: &serde_json::Value) -> Result<(), String> {
    let body = serde_json::to_vec(message).map_err(|error| error.to_string())?;
    write!(stdin, "Content-Length: {}\r\n\r\n", body.len())
        .and_then(|_| stdin.write_all(&body))
        .and_then(|_| stdin.flush())
        .map_err(|error| error.to_string())
}

/// Render LSP diagnostics as `<file>:<line>:<column>: <severity>: <message>`,
/// the shape Lean's command-line output uses, so the existing parser and
/// jump-to-error behavior keep working.
pub fn format_lean_diagnostics(diagnostics: &[serde_json::Value], path: &str) -> String {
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
pub fn run_in_lean_session(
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
    let kernel_handle = ensure_kernel(key, || {
        let root = project_dir.map(|dir| dir.to_path_buf());
        let has_lake = root
            .as_ref()
            .map(|dir| dir.join("lakefile.lean").exists() || dir.join("lakefile.toml").exists())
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
                    let Ok(message) = serde_json::from_str::<serde_json::Value>(&line) else {
                        continue;
                    };
                    if message["id"].as_i64() == Some(init_id) && message.get("result").is_some() {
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
        Ok(kernel)
    })?;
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
            running.insert(id.to_string(), process.clone());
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
                // Diagnostics already arrived: the server finished the cell but
                // never sent the progress notification. Report the result and
                // keep the session instead of killing a healthy server.
                if finished_at.is_some() || diagnostics.is_some() {
                    done = true;
                } else {
                    timed_out = true;
                }
                break;
            }
            Err(RecvTimeoutError::Disconnected) => break,
        }
    }

    let was_cancelled = finish_run(run_id, &process);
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
pub fn request_lean_goals(kernel: &mut Kernel, uri: &str, code: &str) -> Option<String> {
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

pub struct RawSessionSpec {
    /// Arguments that start the runtime in interactive stdin mode.
    pub args: &'static [&'static str],
    /// Human-readable runtime name for messages.
    pub label: &'static str,
    /// Optional setup written before every request (idempotent).
    pub setup: Option<&'static str>,
    /// Text appended after a cell that marks the end of its output.
    pub sentinel: fn(&str) -> String,
    /// Whether some output reports an error.
    pub failed: fn(&str) -> bool,
    /// Remove interpreter noise (echoed input, output labels) from a cell.
    pub clean: fn(&str, &str) -> String,
}

pub fn identity_clean(output: &str, _request: &str) -> String {
    output.to_string()
}

pub fn z3_sentinel(token: &str) -> String {
    format!("(echo \"{token}\")")
}

pub fn z3_failed(output: &str) -> bool {
    output.contains("(error")
}

pub fn polymake_sentinel(token: &str) -> String {
    format!("print \"{token}\\n\";")
}

pub fn polymake_failed(output: &str) -> bool {
    output
        .lines()
        .any(|line| line.trim_start().starts_with("polymake:") && line.contains("ERROR"))
}

pub fn macaulay2_sentinel(token: &str) -> String {
    format!("<< \"{token}\" << endl")
}

pub fn macaulay2_failed(output: &str) -> bool {
    output.lines().any(|line| line.contains(": error:"))
}

/// Interactive Macaulay2 echoes input and prints `oN = value` / `oN : Type`
/// labels. Output display is disabled when the session starts, so what remains
/// is the echoed request (removed here) and type labels.
pub fn macaulay2_clean(output: &str, request: &str) -> String {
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
pub fn z3_clean(output: &str, _request: &str) -> String {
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

pub const Z3_SESSION: RawSessionSpec = RawSessionSpec {
    args: &["-in", "-smt2"],
    label: "Z3",
    setup: None,
    sentinel: z3_sentinel,
    failed: z3_failed,
    clean: z3_clean,
};

pub const POLYMAKE_SESSION: RawSessionSpec = RawSessionSpec {
    // Start with the polytope application, which the starter cells use;
    // further applications can be loaded from a cell.
    args: &["-A", "polytope", "-"],
    label: "Polymake",
    setup: Some("$| = 1;\n"),
    sentinel: polymake_sentinel,
    failed: polymake_failed,
    clean: identity_clean,
};

pub const MACAULAY2_SESSION: RawSessionSpec = RawSessionSpec {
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
pub fn macaulay2_echo_clean(output: &str, request: &str) -> String {
    let echoed: std::collections::HashSet<&str> = request.lines().map(str::trim_end).collect();
    output
        .lines()
        .filter(|line| !echoed.contains(line.trim_end()))
        .collect::<Vec<_>>()
        .join("\n")
        .trim()
        .to_string()
}

pub const MACAULAY2_REPL_SESSION: RawSessionSpec = RawSessionSpec {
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
pub fn run_in_raw_session(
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
    let kernel_handle = ensure_kernel(key, || {
        let mut command = command(executable);
        command.args(spec.args);
        apply_sandbox(&mut command, restricted);
        start_session(
            command,
            &format!("{label} session (`{executable}`)"),
            SessionReader::Lines,
        )
    })?;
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
            running.insert(id.to_string(), process.clone());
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

    let was_cancelled = finish_run(run_id, &process);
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
