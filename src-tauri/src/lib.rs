use serde::Serialize;
use std::{
    io::{Read, Write},
    path::PathBuf,
    process::{Command, ExitStatus, Stdio},
    sync::mpsc,
    thread,
    time::{Duration, Instant},
};

const DEFAULT_TIMEOUT_SECS: u64 = 120;
const MAX_TIMEOUT_SECS: u64 = 3_600;

#[derive(Serialize)]
struct RunResult {
    stdout: String,
    stderr: String,
    success: bool,
    timed_out: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pdf_path: Option<String>,
}

impl RunResult {
    fn new(stdout: String, stderr: String, success: bool, timed_out: bool) -> Self {
        Self {
            stdout,
            stderr,
            success,
            timed_out,
            pdf_path: None,
        }
    }
}

/// Return the configured executable when it is a non-empty string, otherwise the fallback.
fn resolve_executable(executable: Option<String>, fallback: &str) -> String {
    executable
        .and_then(|value| {
            let trimmed = value.trim();
            (!trimmed.is_empty()).then(|| trimmed.to_string())
        })
        .unwrap_or_else(|| fallback.to_string())
}

fn execution_timeout(seconds: Option<u64>) -> Duration {
    Duration::from_secs(
        seconds
            .unwrap_or(DEFAULT_TIMEOUT_SECS)
            .clamp(1, MAX_TIMEOUT_SECS),
    )
}

/// Run a command while draining stdout/stderr and enforcing a wall-clock timeout.
///
/// `Command::output()` cannot be cancelled, so we spawn the child manually and
/// collect both pipes on dedicated threads. This keeps a runaway Sage or Lean
/// process from hanging the whole app.
fn run_command(mut command: Command, limit: Duration) -> Result<RunResult, String> {
    command
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    let mut child = command.spawn().map_err(|error| error.to_string())?;

    let mut stdout_pipe = child
        .stdout
        .take()
        .ok_or_else(|| "Could not capture command output".to_string())?;
    let mut stderr_pipe = child
        .stderr
        .take()
        .ok_or_else(|| "Could not capture command errors".to_string())?;

    let (stdout_tx, stdout_rx) = mpsc::channel();
    let (stderr_tx, stderr_rx) = mpsc::channel();

    thread::spawn(move || {
        let mut buffer = Vec::new();
        let _ = stdout_pipe.read_to_end(&mut buffer);
        let _ = stdout_tx.send(buffer);
    });
    thread::spawn(move || {
        let mut buffer = Vec::new();
        let _ = stderr_pipe.read_to_end(&mut buffer);
        let _ = stderr_tx.send(buffer);
    });

    let started = Instant::now();
    let mut timed_out = false;
    let status: Option<ExitStatus> = loop {
        match child.try_wait() {
            Ok(Some(status)) => break Some(status),
            Ok(None) if started.elapsed() >= limit => {
                timed_out = true;
                let _ = child.kill();
                break child.wait().ok();
            }
            Ok(None) => thread::sleep(Duration::from_millis(20)),
            Err(error) => {
                let _ = child.kill();
                return Err(format!("Could not monitor the process: {error}"));
            }
        }
    };

    // A killed process can leave a grandchild holding the pipe open. Bound the
    // drain wait so the UI still receives a result instead of hanging forever.
    let drain_timeout = Duration::from_secs(5);
    let stdout = stdout_rx.recv_timeout(drain_timeout).unwrap_or_default();
    let stderr = stderr_rx.recv_timeout(drain_timeout).unwrap_or_default();
    let success = !timed_out && status.map(|status| status.success()).unwrap_or(false);

    let mut stderr = String::from_utf8_lossy(&stderr).into_owned();
    if timed_out {
        if !stderr.is_empty() && !stderr.ends_with('\n') {
            stderr.push('\n');
        }
        stderr.push_str(&format!(
            "Execution timed out after {} second(s) and was stopped.",
            limit.as_secs()
        ));
    }

    Ok(RunResult::new(
        String::from_utf8_lossy(&stdout).into_owned(),
        stderr,
        success,
        timed_out,
    ))
}

#[tauri::command]
fn run_sage(
    code: String,
    executable: Option<String>,
    timeout_secs: Option<u64>,
) -> Result<RunResult, String> {
    let mut command = Command::new(resolve_executable(executable, "sage"));
    command.arg("-c").arg(code);
    run_command(command, execution_timeout(timeout_secs)).map_err(|error| {
        format!("Could not start SageMath. Check the executable path in Settings. Details: {error}")
    })
}

#[tauri::command]
fn run_python(
    code: String,
    executable: Option<String>,
    timeout_secs: Option<u64>,
) -> Result<RunResult, String> {
    let mut command = Command::new(resolve_executable(executable, "python3"));
    command.arg("-c").arg(code);
    run_command(command, execution_timeout(timeout_secs)).map_err(|error| {
        format!("Could not start Python. Check the executable path in Settings. Details: {error}")
    })
}

#[tauri::command]
fn run_lean(
    code: String,
    executable: Option<String>,
    project_dir: Option<String>,
    timeout_secs: Option<u64>,
) -> Result<RunResult, String> {
    let bin = resolve_executable(executable, "lean");

    let mut file = tempfile::Builder::new()
        .prefix("tau-")
        .suffix(".lean")
        .tempfile()
        .map_err(|error| format!("Could not create a temporary Lean file: {error}"))?;
    file.write_all(code.as_bytes())
        .and_then(|_| file.flush())
        .map_err(|error| format!("Could not write the temporary Lean file: {error}"))?;
    let path = file.path().to_path_buf();
    let project_dir = project_dir.filter(|value| !value.trim().is_empty());
    let has_project = project_dir.is_some();

    let command = match project_dir {
        Some(dir) => {
            let root = PathBuf::from(dir.trim());
            if !root.is_dir() {
                return Err(format!(
                    "Lean project directory does not exist: {}",
                    root.display()
                ));
            }
            if root.join("lakefile.lean").exists() || root.join("lakefile.toml").exists() {
                let mut command = Command::new("lake");
                command.current_dir(&root).arg("env").arg(&bin).arg(&path);
                command
            } else {
                let mut command = Command::new(&bin);
                command.current_dir(&root).arg(&path);
                command
            }
        }
        None => {
            let mut command = Command::new(&bin);
            command.arg(&path);
            command
        }
    };

    // The temporary file stays alive until the command has finished reading it.
    let mut result = run_command(command, execution_timeout(timeout_secs)).map_err(|error| {
        format!(
            "Could not start Lean. Check the Lean installation and project settings. Details: {error}"
        )
    })?;

    if !result.success && !has_project && code.contains("import Mathlib") {
        result.stderr.push_str(
            "\n\nHint: Mathlib is not available because no Lake project is configured. Remove \
             `import Mathlib` to use core Lean, or create a project with Mathlib (`lake update`, \
             `lake exe cache get`) and set its directory as the Lean project in Settings.",
        );
    }

    Ok(result)
}

#[tauri::command]
fn compile_latex(
    source: String,
    engine: Option<String>,
    timeout_secs: Option<u64>,
) -> Result<RunResult, String> {
    let dir = tempfile::tempdir()
        .map_err(|error| format!("Could not create a temp directory: {error}"))?;
    let tex_path = dir.path().join("tau-export.tex");
    std::fs::write(&tex_path, source)
        .map_err(|error| format!("Could not write the LaTeX source: {error}"))?;

    let mut command = Command::new(resolve_executable(engine, "pdflatex"));
    command.current_dir(dir.path()).args([
        "-interaction=nonstopmode",
        "-halt-on-error",
        "tau-export.tex",
    ]);

    let mut run = run_command(command, execution_timeout(timeout_secs)).map_err(|error| {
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

#[tauri::command]
fn check_tools(
    sage: Option<String>,
    python: Option<String>,
    lean: Option<String>,
    lean_project: Option<String>,
    pdflatex: Option<String>,
) -> serde_json::Value {
    fn check(bin: &str) -> bool {
        if bin.trim().is_empty() {
            return false;
        }
        Command::new(bin)
            .arg("--version")
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .map(|status| status.success())
            .unwrap_or(false)
    }

    let mathlib = mathlib_available(lean_project.as_deref());
    let sage_bin = resolve_executable(sage, "sage");
    let python_bin = resolve_executable(python, "python3");
    let lean_bin = resolve_executable(lean, "lean");
    let latex_bin = resolve_executable(pdflatex, "pdflatex");

    // Probe independently so a slow Sage startup does not delay the other checks.
    let sage_task = thread::spawn(move || check(&sage_bin));
    let python_task = thread::spawn(move || check(&python_bin));
    let lean_task = thread::spawn(move || check(&lean_bin));
    let latex_task = thread::spawn(move || check(&latex_bin));

    serde_json::json!({
        "sage": sage_task.join().unwrap_or(false),
        "python": python_task.join().unwrap_or(false),
        "lean": lean_task.join().unwrap_or(false),
        "mathlib": mathlib,
        "pdflatex": latex_task.join().unwrap_or(false),
    })
}

#[tauri::command]
fn read_document(path: String) -> Result<String, String> {
    std::fs::read_to_string(&path).map_err(|error| format!("Could not read {path}: {error}"))
}

#[tauri::command]
fn write_document(path: String, contents: String) -> Result<(), String> {
    std::fs::write(&path, contents).map_err(|error| format!("Could not write {path}: {error}"))
}

#[tauri::command]
fn open_path(path: String) -> Result<(), String> {
    let candidate = PathBuf::from(&path);
    if !candidate.exists() {
        return Err(format!("File does not exist: {path}"));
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

    command
        .arg(&path)
        .spawn()
        .map(|_| ())
        .map_err(|error| format!("Could not open {path}: {error}"))
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![
            run_sage,
            run_python,
            run_lean,
            compile_latex,
            check_tools,
            read_document,
            write_document,
            open_path
        ])
        .run(tauri::generate_context!())
        .expect("error while running Tau");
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

    #[cfg(unix)]
    #[test]
    fn captures_stdout_and_success() {
        let mut command = Command::new("/bin/echo");
        command.arg("hello tau");
        let result = run_command(command, Duration::from_secs(5)).expect("command should run");
        assert!(result.success);
        assert!(!result.timed_out);
        assert_eq!(result.stdout.trim(), "hello tau");
    }

    #[cfg(unix)]
    #[test]
    fn stops_a_runaway_command() {
        let mut command = Command::new("/bin/sleep");
        command.arg("30");
        let started = Instant::now();
        let result = run_command(command, Duration::from_millis(150)).expect("command should run");
        assert!(!result.success);
        assert!(result.timed_out);
        assert!(started.elapsed() < Duration::from_secs(3));
        assert!(result.stderr.contains("timed out"));
    }
}
