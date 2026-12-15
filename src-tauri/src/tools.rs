//! Extracted from the original monolithic lib.rs.

use std::{path::PathBuf, thread};

use crate::process::{probe_iverilog, probe_version, resolve_executable};
use crate::TOOL_PROBE_TIMEOUT;

pub fn mathlib_available(project: Option<&str>) -> bool {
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

#[tauri::command]
/// Tauri command: the arguments are the IPC contract.
#[allow(clippy::too_many_arguments)]
pub fn check_tools(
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
