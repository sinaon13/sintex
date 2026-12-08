use crate::files::normalize_canonical_path;
use once_cell::sync::Lazy;
use regex::Regex;
use serde::Serialize;
use std::env;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::Instant;

#[cfg(windows)]
use std::os::windows::process::CommandExt;

static BUILD_SEQ: AtomicU64 = AtomicU64::new(0);
static BUILD_LOCK: Lazy<Mutex<()>> = Lazy::new(|| Mutex::new(()));
static ACTIVE_CHILD_PID: Lazy<Mutex<Option<u32>>> = Lazy::new(|| Mutex::new(None));

static RE_FILE_LINE_ERR: Lazy<Regex> = Lazy::new(|| {
    Regex::new(r"^(?P<file>(?:[A-Za-z]:)?[^\r\n:]+?):(?P<line>\d+):\s*(?P<msg>.+)$").unwrap()
});
static RE_LATEX_WARN_LINE: Lazy<Regex> = Lazy::new(|| {
    Regex::new(r"^(?:LaTeX|Package\s+\S+|Class\s+\S+)\s+Warning:\s*(?P<msg>.+?)(?:\s+on input line\s+(?P<line>\d+))?\.?$").unwrap()
});

#[derive(Debug, Serialize, Clone)]
pub struct TexEnvironment {
    pub ok: bool,
    pub xelatex_path: Option<String>,
    pub xelatex_version: Option<String>,
    pub synctex_cli_path: Option<String>,
    pub synctex_mode: String, // "cli" | "builtin"
    pub distribution: String, // "texlive" | "miktex" | "unknown"
    pub message: String,
}

#[derive(Debug, Serialize, Clone, PartialEq, Eq)]
pub struct Diagnostic {
    pub severity: String, // "error" | "warning"
    pub file: Option<String>,
    pub line: Option<u32>,
    pub message: String,
}

#[derive(Debug, Serialize, Clone)]
pub struct CompileResult {
    pub success: bool,
    pub cancelled: bool,
    pub pdf_path: Option<String>,
    pub passes: u8,
    pub elapsed_ms: u64,
    pub diagnostics: Vec<Diagnostic>,
    pub raw_log: String,
}

pub fn find_executable(name: &str) -> Option<PathBuf> {
    let exe_name = if cfg!(windows) && !name.ends_with(".exe") {
        format!("{}.exe", name)
    } else {
        name.to_string()
    };

    // 1. Search PATH
    if let Ok(path_var) = env::var("PATH") {
        for dir in env::split_paths(&path_var) {
            let candidate = dir.join(&exe_name);
            if candidate.is_file() {
                return Some(candidate);
            }
        }
    }

    // 2. OS-specific standard TeX Live & MiKTeX install locations
    let mut candidates: Vec<PathBuf> = Vec::new();

    #[cfg(windows)]
    {
        if let Ok(local_app) = env::var("LOCALAPPDATA") {
            candidates.push(
                PathBuf::from(&local_app)
                    .join("Programs")
                    .join("MiKTeX")
                    .join("miktex")
                    .join("bin")
                    .join("x64")
                    .join(&exe_name),
            );
            candidates.push(
                PathBuf::from(&local_app)
                    .join("Programs")
                    .join("MiKTeX")
                    .join("miktex")
                    .join("bin")
                    .join(&exe_name),
            );
        }
        candidates.push(PathBuf::from(r"C:\Program Files\MiKTeX\miktex\bin\x64").join(&exe_name));
        candidates.push(PathBuf::from(r"C:\Program Files\MiKTeX 2.9\miktex\bin\x64").join(&exe_name));
        for year in (2020..=2028).rev() {
            candidates.push(
                PathBuf::from(format!(r"C:\texlive\{}\bin\windows", year)).join(&exe_name),
            );
            candidates.push(
                PathBuf::from(format!(r"C:\texlive\{}\bin\win32", year)).join(&exe_name),
            );
        }
    }

    #[cfg(target_os = "macos")]
    {
        candidates.push(PathBuf::from("/Library/TeX/texbin").join(&exe_name));
        candidates.push(PathBuf::from("/opt/homebrew/bin").join(&exe_name));
        candidates.push(PathBuf::from("/usr/local/bin").join(&exe_name));
    }

    #[cfg(target_os = "linux")]
    {
        candidates.push(PathBuf::from("/usr/bin").join(&exe_name));
        candidates.push(PathBuf::from("/usr/local/bin").join(&exe_name));
        for year in (2020..=2028).rev() {
            candidates.push(
                PathBuf::from(format!("/usr/local/texlive/{}/bin/x86_64-linux", year))
                    .join(&exe_name),
            );
        }
    }

    candidates.into_iter().find(|p| p.is_file())
}

fn create_hidden_command(program: &Path) -> Command {
    let cmd = Command::new(program);
    #[cfg(windows)]
    {
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        let mut cmd = cmd;
        cmd.creation_flags(CREATE_NO_WINDOW);
        return cmd;
    }
    #[cfg(not(windows))]
    cmd
}

fn check_tex_environment_sync() -> TexEnvironment {
    let xelatex = find_executable("xelatex");
    let synctex = find_executable("synctex");

    let mut version_line = None;
    let mut distribution = "unknown".to_string();

    if let Some(ref xe) = xelatex {
        let mut cmd = create_hidden_command(xe);
        if let Ok(out) = cmd.arg("--version").output() {
            let text = String::from_utf8_lossy(&out.stdout);
            if let Some(first) = text.lines().next() {
                let first_trimmed = first.trim().to_string();
                let lower = first_trimmed.to_lowercase();
                if lower.contains("miktex") {
                    distribution = "miktex".to_string();
                } else if lower.contains("tex live") || lower.contains("texlive") {
                    distribution = "texlive".to_string();
                }
                version_line = Some(first_trimmed);
            }
        }
    }

    let synctex_mode = if synctex.is_some() {
        "cli".to_string()
    } else {
        "builtin".to_string()
    };

    let ok = xelatex.is_some();
    let message = if ok {
        match distribution.as_str() {
            "miktex" => "MiKTeX XeLaTeX detected (built-in SyncTeX ready)".to_string(),
            "texlive" => "TeX Live XeLaTeX detected".to_string(),
            _ => "XeLaTeX detected".to_string(),
        }
    } else {
        "xelatex was not found. Install TeX Live or MiKTeX to compile PDFs.".to_string()
    };

    TexEnvironment {
        ok,
        xelatex_path: xelatex.map(|p| p.to_string_lossy().to_string()),
        xelatex_version: version_line,
        synctex_cli_path: synctex.map(|p| p.to_string_lossy().to_string()),
        synctex_mode,
        distribution,
        message,
    }
}

#[tauri::command]
pub async fn check_tex_environment() -> Result<TexEnvironment, String> {
    tauri::async_runtime::spawn_blocking(check_tex_environment_sync)
        .await
        .map_err(|e| format!("Environment check task panicked: {}", e))
}

pub fn needs_rerun(output: &str) -> bool {
    let markers = [
        "Rerun to get cross-references right",
        "Rerun to get",
        "Label(s) may have changed",
        "Citation(s) may have changed",
        "Rerun to get outlines right",
        "There were undefined references",
        "Rerun LaTeX",
        "Bookmark changes",
        "Table widths have changed. Rerun LaTeX",
    ];
    markers.iter().any(|m| output.contains(m))
}

fn append_miktex_sty_hint(msg: &mut String) {
    if msg.contains(".sty") && msg.contains("not found") {
        msg.push_str(" — On MiKTeX, enable automatic package installation or install this package via MiKTeX Console.");
    }
}

pub fn parse_xelatex_diagnostics(output: &str, base_dir: &Path) -> Vec<Diagnostic> {
    let mut diags: Vec<Diagnostic> = Vec::new();
    let lines: Vec<&str> = output.lines().collect();

    let mut i = 0;
    while i < lines.len() {
        let line = lines[i].trim();

        if let Some(caps) = RE_FILE_LINE_ERR.captures(line) {
            let raw_file = caps.name("file").map(|m| m.as_str().trim()).unwrap_or("");
            // Skip false positives like timestamps or URLs (e.g. "http://...")
            if !raw_file.contains("://") && (raw_file.ends_with(".tex") || raw_file.ends_with(".sty") || raw_file.ends_with(".cls")) {
                let line_num = caps.name("line").and_then(|m| m.as_str().parse::<u32>().ok());
                let mut msg = caps.name("msg").map(|m| m.as_str().trim()).unwrap_or("").to_string();

                // Attach next line detail if it starts with "l.<num>" or gives undefined macro name
                if i + 1 < lines.len() {
                    let next = lines[i + 1].trim();
                    if next.starts_with("l.") || next.starts_with("!") {
                        msg = format!("{} ({})", msg, next);
                    }
                }

                append_miktex_sty_hint(&mut msg);

                let resolved_file = normalize_diag_path(raw_file, base_dir);
                diags.push(Diagnostic {
                    severity: "error".to_string(),
                    file: Some(resolved_file),
                    line: line_num,
                    message: msg,
                });
                i += 1;
                continue;
            }
        }

        // Catch classic "! LaTeX Error:" or "! Emergency stop." lines not prefixed by file:line
        if let Some(rest) = line.strip_prefix("! ") {
            let already_recent = diags
                .last()
                .map(|d| d.message.contains(rest))
                .unwrap_or(false);
            if !already_recent {
                let mut line_num = None;
                for lookahead in 1..=3 {
                    if i + lookahead < lines.len() {
                        let peek = lines[i + lookahead].trim();
                        if let Some(after_l) = peek.strip_prefix("l.") {
                            let num_str: String = after_l
                                .chars()
                                .take_while(|c| c.is_ascii_digit())
                                .collect();
                            line_num = num_str.parse::<u32>().ok();
                            break;
                        }
                    }
                }
                let mut message = rest.to_string();
                append_miktex_sty_hint(&mut message);
                diags.push(Diagnostic {
                    severity: "error".to_string(),
                    file: None,
                    line: line_num,
                    message,
                });
            }
        } else if let Some(caps) = RE_LATEX_WARN_LINE.captures(line) {
            let msg = caps.name("msg").map(|m| m.as_str().trim()).unwrap_or("");
            if !msg.is_empty()
                && !msg.starts_with("Label(s) may have changed")
                && !msg.contains("overfull")
            {
                let line_num = caps.name("line").and_then(|m| m.as_str().parse::<u32>().ok());
                diags.push(Diagnostic {
                    severity: "warning".to_string(),
                    file: None,
                    line: line_num,
                    message: msg.to_string(),
                });
            }
        }

        i += 1;
    }

    // Deduplicate identical errors
    let mut unique: Vec<Diagnostic> = Vec::new();
    for d in diags {
        if !unique.contains(&d) {
            unique.push(d);
        }
    }
    unique
}

fn normalize_diag_path(raw: &str, base_dir: &Path) -> String {
    let cleaned = raw.trim_start_matches("./").trim_start_matches(".\\");
    let p = Path::new(cleaned);
    let full = if p.is_absolute() {
        p.to_path_buf()
    } else {
        base_dir.join(p)
    };
    normalize_canonical_path(&full)
}

fn kill_active_child() {
    let pid = {
        let mut guard = ACTIVE_CHILD_PID.lock().unwrap_or_else(|e| e.into_inner());
        guard.take()
    };
    if let Some(pid) = pid {
        #[cfg(unix)]
        {
            let _ = Command::new("kill").args(["-9", &pid.to_string()]).output();
        }
        #[cfg(windows)]
        {
            let _ = create_hidden_command(Path::new("taskkill"))
                .args(["/PID", &pid.to_string(), "/T", "/F"])
                .output();
        }
    }
}

fn run_xelatex_pass(xelatex: &Path, work_dir: &Path, file_name: &str) -> Result<(bool, String), String> {
    let mut cmd = create_hidden_command(xelatex);
    cmd.current_dir(work_dir)
        .env("max_print_line", "10000")
        .args([
            "-synctex=1",
            "-interaction=nonstopmode",
            "-file-line-error",
            file_name,
        ])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    let child = cmd
        .spawn()
        .map_err(|e| format!("Failed to start xelatex: {}", e))?;

    let child_pid = child.id();
    {
        let mut guard = ACTIVE_CHILD_PID.lock().unwrap_or_else(|e| e.into_inner());
        *guard = Some(child_pid);
    }

    let output_res = child.wait_with_output();

    {
        let mut guard = ACTIVE_CHILD_PID.lock().unwrap_or_else(|e| e.into_inner());
        if *guard == Some(child_pid) {
            *guard = None;
        }
    }

    let output = output_res.map_err(|e| format!("Failed waiting for xelatex: {}", e))?;

    let mut combined = String::from_utf8_lossy(&output.stdout).to_string();
    let stderr = String::from_utf8_lossy(&output.stderr);
    if !stderr.trim().is_empty() {
        combined.push('\n');
        combined.push_str(&stderr);
    }

    Ok((output.status.success(), combined))
}

#[tauri::command]
pub async fn compile_tex(root_tex_path: String, force_two_pass: bool) -> Result<CompileResult, String> {
    tauri::async_runtime::spawn_blocking(move || compile_tex_sync(root_tex_path, force_two_pass))
        .await
        .map_err(|e| format!("Compile task panicked: {}", e))?
}

fn compile_tex_sync(root_tex_path: String, force_two_pass: bool) -> Result<CompileResult, String> {
    let my_seq = BUILD_SEQ.fetch_add(1, Ordering::SeqCst) + 1;
    kill_active_child();
    let _build_guard = BUILD_LOCK.lock().unwrap_or_else(|e| e.into_inner());

    let start = Instant::now();
    if BUILD_SEQ.load(Ordering::SeqCst) != my_seq {
        return Ok(CompileResult {
            success: false,
            cancelled: true,
            pdf_path: None,
            passes: 0,
            elapsed_ms: start.elapsed().as_millis() as u64,
            diagnostics: vec![],
            raw_log: String::new(),
        });
    }

    let xelatex = find_executable("xelatex")
        .ok_or_else(|| "xelatex not found on PATH or standard TeX Live / MiKTeX paths".to_string())?;

    let tex_path = Path::new(&root_tex_path);
    let work_dir = tex_path
        .parent()
        .ok_or_else(|| "Invalid tex file path".to_string())?;
    let file_name = tex_path
        .file_name()
        .and_then(|s| s.to_str())
        .ok_or_else(|| "Invalid tex file name".to_string())?;

    let (ok1, out1) = run_xelatex_pass(&xelatex, work_dir, file_name)?;
    if BUILD_SEQ.load(Ordering::SeqCst) != my_seq {
        return Ok(CompileResult {
            success: false,
            cancelled: true,
            pdf_path: None,
            passes: 1,
            elapsed_ms: start.elapsed().as_millis() as u64,
            diagnostics: vec![],
            raw_log: String::new(),
        });
    }

    let mut passes = 1u8;
    let mut final_ok = ok1;
    let mut final_output = out1;

    let has_errors_pass1 = parse_xelatex_diagnostics(&final_output, work_dir)
        .iter()
        .any(|d| d.severity == "error");

    if ok1 && !has_errors_pass1 && (force_two_pass || needs_rerun(&final_output)) {
        let (ok2, out2) = run_xelatex_pass(&xelatex, work_dir, file_name)?;
        if BUILD_SEQ.load(Ordering::SeqCst) != my_seq {
            return Ok(CompileResult {
                success: false,
                cancelled: true,
                pdf_path: None,
                passes: 2,
                elapsed_ms: start.elapsed().as_millis() as u64,
                diagnostics: vec![],
                raw_log: String::new(),
            });
        }
        passes = 2;
        final_ok = ok2;
        final_output = out2;
    }

    let pdf_candidate = tex_path.with_extension("pdf");
    let pdf_exists = pdf_candidate.is_file();
    let diagnostics = parse_xelatex_diagnostics(&final_output, work_dir);
    let has_errors = diagnostics.iter().any(|d| d.severity == "error");

    Ok(CompileResult {
        success: final_ok && pdf_exists && !has_errors,
        cancelled: false,
        pdf_path: if pdf_exists {
            Some(normalize_canonical_path(&pdf_candidate))
        } else {
            None
        },
        passes,
        elapsed_ms: start.elapsed().as_millis() as u64,
        diagnostics,
        raw_log: final_output,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detects_rerun_markers() {
        assert!(needs_rerun("LaTeX Warning: Label(s) may have changed. Rerun to get cross-references right."));
        assert!(needs_rerun("LaTeX Warning: There were undefined references."));
        assert!(needs_rerun("Package natbib Warning: Citation(s) may have changed."));
        assert!(needs_rerun("Package hyperref Warning: Rerun to get page numbers right."));
        assert!(!needs_rerun("Output written on report.pdf (4 pages)."));
    }

    #[test]
    fn parses_file_line_errors_and_warnings() {
        let sample = "\
(./report.tex
./report.tex:42: Undefined control sequence.
l.42 \\badmacro
             {hello}
LaTeX Warning: Reference `sec:missing' on page 2 undefined on input line 58.
./chapters/ch1.tex:12: Missing $ inserted.
)";
        let diags = parse_xelatex_diagnostics(sample, Path::new("/tmp"));
        assert!(diags.iter().any(|d| d.severity == "error" && d.line == Some(42) && d.message.contains("Undefined control sequence")));
        assert!(diags.iter().any(|d| d.severity == "error" && d.line == Some(12) && d.file.as_deref().unwrap_or("").ends_with("ch1.tex")));
        assert!(diags.iter().any(|d| d.severity == "warning" && d.line == Some(58)));
    }

    #[test]
    fn attaches_miktex_hint_for_missing_sty_in_file_line_error_mode() {
        let sample = "\
(./report.tex
./report.tex:7: LaTeX Error: File `xepersian.sty' not found.
l.7 \\usepackage{xepersian}
)";
        let diags = parse_xelatex_diagnostics(sample, Path::new("/tmp"));
        assert_eq!(diags.len(), 1);
        assert_eq!(diags[0].severity, "error");
        assert_eq!(diags[0].line, Some(7));
        assert!(
            diags[0].message.contains("MiKTeX"),
            "Expected MiKTeX hint in -file-line-error diagnostic, got: {}",
            diags[0].message
        );
    }
}
