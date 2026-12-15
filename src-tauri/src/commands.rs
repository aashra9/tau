//! Extracted from the original monolithic lib.rs.

use std::{path::PathBuf, time::Instant};

use crate::kernels::{
    run_in_kernel, run_in_lean_session, run_in_raw_session, RunContext, MACAULAY2_REPL_SESSION,
    MACAULAY2_SESSION, POLYMAKE_SESSION, Z3_SESSION,
};
use crate::process::{
    apply_sandbox, check_executable, command, execution_timeout, resolve_executable, run_command,
};
use crate::RunResult;

#[tauri::command]
pub fn run_sage(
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
pub fn run_python(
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

#[tauri::command]
/// Tauri command: the arguments are the IPC contract.
#[allow(clippy::too_many_arguments)]
pub fn run_lean(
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
pub fn run_source_file(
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
pub fn run_dafny(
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
pub fn sibling_executable(bin: &str, name: &str) -> String {
    std::path::Path::new(bin)
        .parent()
        .filter(|parent| !parent.as_os_str().is_empty())
        .map(|parent| parent.join(name))
        .filter(|candidate| candidate.is_file())
        .map(|candidate| candidate.to_string_lossy().into_owned())
        .unwrap_or_else(|| name.to_string())
}

/// Join the output of two sequential commands, skipping empty sections.
pub fn join_output(first: &str, second: &str) -> String {
    match (first.trim().is_empty(), second.trim().is_empty()) {
        (true, true) => String::new(),
        (true, false) => second.to_string(),
        (false, true) => first.to_string(),
        (false, false) => format!("{}\n{}", first.trim_end(), second),
    }
}

#[tauri::command]
pub fn run_verilog(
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
pub fn run_verilog_source(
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
    // One deadline covers compile and simulation together, so the pair cannot
    // run for twice the configured limit.
    let limit = execution_timeout(timeout_secs);
    let started = Instant::now();
    let compiled = run_command(compile, limit, run_id, app).map_err(|error| {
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
        limit.saturating_sub(started.elapsed()),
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
/// Tauri command: the arguments are the IPC contract.
#[allow(clippy::too_many_arguments)]
pub fn run_macaulay2(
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
pub fn run_polymake(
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
/// Tauri command: the arguments are the IPC contract.
#[allow(clippy::too_many_arguments)]
pub fn run_oscar(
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

#[tauri::command]
pub fn run_z3(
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
