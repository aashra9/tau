//! Unit and integration tests for the backend, kept out of the main modules.

use std::{
    path::PathBuf,
    process::{Command, Stdio},
    sync::{
        atomic::{AtomicU64, Ordering},
        Arc,
    },
    thread,
    time::Instant,
};

use crate::commands::*;
use crate::documents::*;
use crate::kernels::*;
use crate::process::*;
use crate::tools::*;
use crate::*;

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
fn spawn_cat_session(starts: &Arc<AtomicU64>) -> Result<Kernel, String> {
    starts.fetch_add(1, Ordering::SeqCst);
    start_session(command("/bin/cat"), "test session", SessionReader::Lines)
}

#[cfg(unix)]
#[test]
fn ensure_kernel_reuses_one_session_per_key() {
    let key = format!("test-ensure-{}", std::process::id());
    let starts = Arc::new(AtomicU64::new(0));
    let first = ensure_kernel(&key, || spawn_cat_session(&starts)).expect("first session");
    let second = ensure_kernel(&key, || spawn_cat_session(&starts)).expect("reused session");
    assert!(
        Arc::ptr_eq(&first, &second),
        "the same session should be reused"
    );
    assert_eq!(
        starts.load(Ordering::SeqCst),
        1,
        "the session should start at most once"
    );
    stop_test_kernel(&key);
}

#[cfg(unix)]
#[test]
fn ensure_kernel_evicts_older_sessions_for_the_same_runtime() {
    let session = format!("test-evict-{}", std::process::id());
    let old_key = format!("{session}:python:/bin/cat:false");
    let new_key = format!("{session}:python:/bin/cat:true");
    let starts = Arc::new(AtomicU64::new(0));
    let old = ensure_kernel(&old_key, || spawn_cat_session(&starts)).expect("old session");
    let new = ensure_kernel(&new_key, || spawn_cat_session(&starts)).expect("new session");
    let keys: Vec<String> = KERNELS
        .lock()
        .map(|kernels| kernels.keys().cloned().collect())
        .unwrap_or_default();
    assert!(!keys.contains(&old_key), "{keys:?}");
    assert!(keys.contains(&new_key), "{keys:?}");
    assert!(!Arc::ptr_eq(&old, &new));
    stop_test_kernel(&new_key);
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
    let result =
        run_command(command, Duration::from_millis(150), None, None).expect("command should run");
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
    assert!(check_writable_document("/tmp/notes.tau", (MAX_DOCUMENT_BYTES + 1) as usize).is_err());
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
