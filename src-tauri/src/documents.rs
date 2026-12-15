//! Extracted from the original monolithic lib.rs.

use std::{
    io::Write,
    path::PathBuf,
    process::Command,
    sync::{LazyLock, Mutex},
};

use serde::{Deserialize, Serialize};

use crate::process::{
    apply_sandbox, check_executable, command, execution_timeout, resolve_executable, run_command,
};
use crate::{RunResult, MAX_DOCUMENT_BYTES, READ_DOCUMENT_EXTENSIONS, WRITE_DOCUMENT_EXTENSIONS};

/// A lightweight fingerprint of a file on disk, used to detect external edits
/// before an autosave or plain Save overwrites them.
#[derive(Serialize, Deserialize, Clone, PartialEq, Eq, Debug)]
pub struct FileStamp {
    /// Modification time in nanoseconds since the Unix epoch, kept as a string
    /// so it survives JSON without losing precision in JavaScript.
    modified: String,
    size: u64,
}

/// PDFs copied out of the LaTeX build directory, so they can be removed when a
/// newer export replaces them and when the app exits.
pub static PDF_EXPORTS: LazyLock<Mutex<Vec<PathBuf>>> = LazyLock::new(|| Mutex::new(Vec::new()));

/// Remember a freshly exported PDF, removing any previous export first. Only
pub fn track_pdf_export(dest: PathBuf) {
    if let Ok(mut exports) = PDF_EXPORTS.lock() {
        for old in exports.drain(..) {
            let _ = std::fs::remove_file(&old);
        }
        exports.push(dest);
    }
}

/// Remove every PDF this process exported (used on exit).
#[tauri::command]
pub fn clear_pdf_exports() {
    if let Ok(mut exports) = PDF_EXPORTS.lock() {
        for path in exports.drain(..) {
            let _ = std::fs::remove_file(&path);
        }
    }
}

/// Parse the process id out of a `tau-export-<pid>-<stamp>.pdf` filename.
pub fn export_pid(name: &str) -> Option<u32> {
    name.strip_prefix("tau-export-")?
        .split('-')
        .next()?
        .parse()
        .ok()
}

/// Whether a process with this id currently exists.
#[cfg(unix)]
pub fn process_is_alive(pid: u32) -> bool {
    let Ok(pid) = libc::pid_t::try_from(pid) else {
        return false;
    };
    // Signal 0 performs existence and permission checks without sending a
    // signal. EPERM still means the process exists, just under another user.
    let result = unsafe { libc::kill(pid, 0) };
    result == 0 || std::io::Error::last_os_error().raw_os_error() == Some(libc::EPERM)
}

#[cfg(not(unix))]
pub fn process_is_alive(_pid: u32) -> bool {
    // There is no portable liveness check here, so leave other files alone.
    true
}

/// Remove PDFs left in `dir` by earlier runs that crashed before their exit
/// cleanup could run. Exports belonging to a live Tau process are kept so a
/// second window does not delete the first one's PDF.
pub fn sweep_stale_pdf_exports_in(dir: &std::path::Path) {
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

pub fn sweep_stale_pdf_exports() {
    sweep_stale_pdf_exports_in(&std::env::temp_dir());
}

#[tauri::command]
pub fn compile_latex(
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

pub fn file_stamp(path: &std::path::Path) -> Option<FileStamp> {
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

pub fn document_extension(path: &std::path::Path) -> Option<String> {
    path.extension()
        .and_then(|extension| extension.to_str())
        .map(|extension| extension.to_ascii_lowercase())
}

/// Only notebooks (and JSON exports) may be read. This keeps a compromised
/// renderer from using `read_document` to exfiltrate arbitrary local files.
pub fn check_readable_document(path: &str) -> Result<(), String> {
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
pub fn check_writable_document(path: &str, length: usize) -> Result<(), String> {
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
pub struct DocumentSnapshot {
    text: String,
    stamp: Option<FileStamp>,
}

#[tauri::command]
pub fn read_document(path: String) -> Result<DocumentSnapshot, String> {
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
pub fn write_document(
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

    // Re-check the guard right before replacing the file: the first check ran
    // before the temp file was written, and an external edit in between must
    // still not be clobbered.
    if guard.unwrap_or(false) && file_stamp(&target) != expected {
        return Err(
            "This notebook changed on disk since it was last read or saved. Reopen it or use Save As to overwrite."
                .to_string(),
        );
    }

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
pub fn open_path(path: String) -> Result<(), String> {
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
