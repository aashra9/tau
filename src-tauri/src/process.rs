//! Extracted from the original monolithic lib.rs.

use std::{
    collections::HashMap,
    io::{BufReader, Read},
    path::PathBuf,
    process::{Child, Command, ExitStatus, Stdio},
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc, Arc, LazyLock, Mutex,
    },
    thread,
    time::{Duration, Instant},
};

use tauri::Emitter;

use crate::{
    RunResult, DEFAULT_TIMEOUT_SECS, MAX_OUTPUT_BYTES, MAX_TIMEOUT_SECS, OUTPUT_TRUNCATED_MARKER,
};

/// A subprocess that can be stopped from another Tauri command.
pub struct RunningProcess {
    pub child: Arc<Mutex<Child>>,
    pub cancelled: Arc<AtomicBool>,
    /// Persistent code sessions are interrupted with SIGINT so they can reply
    /// with a traceback before being restarted.
    pub interruptible: bool,
}

/// Remove a run from `RUNNING` and read its cancel flag in one critical
/// section. `cancel_run` sets the flag under the same lock, so a cancel is
/// either observed here or arrives after the run finished (and finds nothing).
pub fn finish_run(run_id: Option<&str>, process: &RunningProcess) -> bool {
    if let Some(id) = run_id {
        if let Ok(mut running) = RUNNING.lock() {
            running.remove(id);
            return process.cancelled.load(Ordering::SeqCst);
        }
    }
    process.cancelled.load(Ordering::SeqCst)
}

/// Put the child in its own process group (Unix) so a kill reaches the
/// grandchildren that inherited its pipes. Without this, drain threads can
/// block forever on a pipe a grandchild still holds.
#[cfg(unix)]
pub fn isolate_process_group(command: &mut Command) {
    use std::os::unix::process::CommandExt;
    // SAFETY: `setpgid` is async-signal-safe and the closure touches no
    // allocator or shared state after the fork.
    unsafe {
        command.pre_exec(|| {
            if libc::setpgid(0, 0) == -1 {
                return Err(std::io::Error::last_os_error());
            }
            Ok(())
        });
    }
}

#[cfg(not(unix))]
pub fn isolate_process_group(_command: &mut Command) {}

/// Kill a child and, on Unix, its whole process group.
pub fn terminate_child(child: &mut Child) {
    #[cfg(unix)]
    {
        let pid = child.id() as libc::pid_t;
        // Only signal the group when the child actually leads one; otherwise
        // -pid could target the app's own process group.
        if unsafe { libc::getpgid(pid) } == pid {
            unsafe {
                libc::kill(-pid, libc::SIGKILL);
            }
        }
    }
    let _ = child.kill();
}

/// Processes started from the UI, keyed by the run id supplied by the frontend.
pub static RUNNING: LazyLock<Mutex<HashMap<String, Arc<RunningProcess>>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

pub fn resolve_executable(executable: Option<String>, fallback: &str) -> String {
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
pub fn search_path() -> std::ffi::OsString {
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
pub fn command(program: &str) -> Command {
    let mut command = Command::new(program);
    command.env("PATH", search_path());
    command
}

/// Catch the common configuration mistakes before spawning. Bare command names
/// are resolved through PATH, so only explicit paths can be inspected here.
pub fn check_executable(program: &str) -> Result<(), String> {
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
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if path
            .metadata()
            .map(|metadata| metadata.permissions().mode() & 0o111 == 0)
            .unwrap_or(false)
        {
            return Err(format!(
                "`{program}` is not executable. Check the path in Settings."
            ));
        }
    }
    Ok(())
}

pub fn execution_timeout(seconds: Option<u64>) -> Duration {
    Duration::from_secs(
        seconds
            .unwrap_or(DEFAULT_TIMEOUT_SECS)
            .clamp(1, MAX_TIMEOUT_SECS),
    )
}

/// macOS: wrap a command in `sandbox-exec` with network access denied.
/// This is a best-effort guard, not a full sandbox: file access stays as-is.
pub fn apply_sandbox(command: &mut Command, restricted: Option<bool>) {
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
pub fn emit_run_output(app: &tauri::AppHandle, run_id: Option<&str>, stream: &str, text: &str) {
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
pub fn drain_pipe<R: Read>(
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

/// Run a command while draining stdout/stderr and enforcing a wall-clock timeout.
///
/// `Command::output()` cannot be cancelled, so we spawn the child manually and
/// collect both pipes on dedicated threads. This keeps a runaway Sage or Lean
/// process from hanging the whole app.
pub fn run_command(
    mut command: Command,
    limit: Duration,
    run_id: Option<&str>,
    app: Option<&tauri::AppHandle>,
) -> Result<RunResult, String> {
    isolate_process_group(&mut command);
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

    // Take the pipes before registering the run: an error here must not leave
    // an entry in RUNNING that Stop would target forever.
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

    if let Some(id) = run_id {
        if let Ok(mut running) = RUNNING.lock() {
            running.insert(id.to_string(), process.clone());
        }
    }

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
                terminate_child(&mut child);
                break child.wait().ok();
            }
            Ok(None) if process.cancelled.load(Ordering::SeqCst) => {
                terminate_child(&mut child);
                break child.wait().ok();
            }
            Ok(None) => {}
            Err(error) => {
                terminate_child(&mut child);
                drop(child);
                finish_run(run_id, &process);
                return Err(format!("Could not monitor the process: {error}"));
            }
        }
        drop(child);
        thread::sleep(Duration::from_millis(20));
    };
    let cancelled = finish_run(run_id, &process);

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

pub fn probe_version(bin: &str, timeout: Duration) -> (bool, String) {
    probe_version_args(bin, &["--version"], timeout)
}

/// `iverilog` prints its version with `-V` and rejects `--version`.
pub fn probe_iverilog(bin: &str, timeout: Duration) -> (bool, String) {
    probe_version_args(bin, &["-V"], timeout)
}

pub fn probe_version_args(bin: &str, args: &[&str], timeout: Duration) -> (bool, String) {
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

    // Drain both pipes on their own threads while waiting. Reading only after
    // the child exits deadlocks when it fills the pipe buffer, and a wrapper
    // that leaves a grandchild holding the pipe would block the read forever.
    // Version output is tiny; cap what a probe may buffer.
    const PROBE_CAPTURE_BYTES: u64 = 64 * 1024;
    let (tx, rx) = mpsc::channel::<(&'static str, String)>();
    let mut expected = 0;
    if let Some(pipe) = child.stdout.take() {
        expected += 1;
        let tx = tx.clone();
        thread::spawn(move || {
            let mut text = String::new();
            let _ = pipe.take(PROBE_CAPTURE_BYTES).read_to_string(&mut text);
            let _ = tx.send(("stdout", text));
        });
    }
    if let Some(pipe) = child.stderr.take() {
        expected += 1;
        let tx = tx.clone();
        thread::spawn(move || {
            let mut text = String::new();
            let _ = pipe.take(PROBE_CAPTURE_BYTES).read_to_string(&mut text);
            let _ = tx.send(("stderr", text));
        });
    }
    drop(tx);

    let deadline = Instant::now() + timeout;
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break Some(status),
            Ok(None) => {
                if Instant::now() >= deadline {
                    let _ = child.kill();
                    let _ = child.wait();
                    break None;
                }
                thread::sleep(Duration::from_millis(50));
            }
            Err(_) => {
                let _ = child.kill();
                let _ = child.wait();
                break None;
            }
        }
    };

    // Collect what the drain threads captured, bounded by the same deadline.
    let mut stdout = String::new();
    let mut stderr = String::new();
    let mut received = 0;
    while received < expected {
        let Some(remaining) = deadline.checked_duration_since(Instant::now()) else {
            break;
        };
        if remaining.is_zero() {
            break;
        }
        match rx.recv_timeout(remaining) {
            Ok((name, text)) => {
                received += 1;
                if name == "stdout" {
                    stdout = text;
                } else {
                    stderr = text;
                }
            }
            Err(_) => break,
        }
    }

    let Some(status) = status else {
        return (false, format!("timed out after {}s", timeout.as_secs()));
    };

    let mut text = stdout;
    if text.trim().is_empty() {
        text = stderr;
    }
    let version = text
        .lines()
        .find(|line| !line.trim().is_empty())
        .unwrap_or_default()
        .trim()
        .to_string();
    (status.success(), version)
}
