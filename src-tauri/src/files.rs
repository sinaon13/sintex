use base64::{engine::general_purpose::STANDARD as BASE64, Engine as _};
use serde::Serialize;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

static TMP_COUNTER: AtomicU64 = AtomicU64::new(0);

/// Canonicalizes `p` (falling back to `p.to_path_buf()` if it does not exist yet),
/// converts to a UTF-8 string, and strips Windows verbatim path prefixes
/// (`\\?\UNC\` -> `\\` and `\\?\` -> ``) so paths stay compatible with
/// `samePath()`, `xelatex`, and `synctex`.
pub fn normalize_canonical_path(p: &Path) -> String {
    let canon = fs::canonicalize(p).unwrap_or_else(|_| p.to_path_buf());
    let s = canon.to_string_lossy();
    if let Some(rest) = s.strip_prefix(r"\\?\UNC\") {
        format!(r"\\{}", rest)
    } else if let Some(rest) = s.strip_prefix(r"\\?\") {
        rest.to_string()
    } else {
        s.into_owned()
    }
}

const TEMPLATE_HUMAN: &str = include_str!("../resources/templates/report_template_human.tex");
const TEMPLATE_FORMAL: &str = include_str!("../resources/templates/report_template.tex");
const TEMPLATE_BLANK: &str = include_str!("../resources/templates/blank.tex");
const SHARIF_LOGO: &[u8] = include_bytes!("../resources/templates/sharif_logo.png");

#[derive(Debug, Serialize, Clone)]
pub struct ProjectFile {
    pub path: String,
    pub rel_path: String,
    pub name: String,
    pub kind: String, // "tex" | "image"
    pub has_documentclass: bool,
}

#[derive(Debug, Serialize)]
pub struct ProjectListing {
    pub root_dir: String,
    pub suggested_root: Option<String>,
    pub files: Vec<ProjectFile>,
}

#[tauri::command]
pub fn read_text_file(path: String) -> Result<String, String> {
    fs::read_to_string(&path).map_err(|e| format!("Failed to read {}: {}", path, e))
}

#[tauri::command]
pub fn write_text_file(path: String, content: String) -> Result<(), String> {
    let target = Path::new(&path);
    if let Some(parent) = target.parent() {
        fs::create_dir_all(parent)
            .map_err(|e| format!("Failed to create parent directory: {}", e))?;
    }
    let seq = TMP_COUNTER.fetch_add(1, Ordering::Relaxed);
    let pid = std::process::id();
    let base_name = target
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("file");
    let tmp_name = format!(".{}.{}.{}.sintex.tmp", base_name, pid, seq);
    let tmp_path = target.with_file_name(tmp_name);
    if fs::write(&tmp_path, content.as_bytes()).is_ok() && fs::rename(&tmp_path, target).is_ok() {
        return Ok(());
    }
    let _ = fs::remove_file(&tmp_path);
    fs::write(target, content.as_bytes())
        .map_err(|e| format!("Failed to write {}: {}", path, e))
}

#[tauri::command]
pub fn read_binary_base64(path: String) -> Result<String, String> {
    let bytes = fs::read(&path).map_err(|e| format!("Failed to read binary {}: {}", path, e))?;
    Ok(BASE64.encode(bytes))
}

#[tauri::command]
pub fn resolve_asset_path(
    tex_file_path: String,
    asset_rel: String,
    extra_dirs: Vec<String>,
) -> Result<Option<String>, String> {
    let base_dir = Path::new(&tex_file_path)
        .parent()
        .ok_or_else(|| "Invalid tex file path".to_string())?;

    let trimmed = asset_rel.trim();
    if trimmed.is_empty() {
        return Ok(None);
    }

    let mut search_dirs: Vec<PathBuf> = vec![base_dir.to_path_buf()];
    for d in extra_dirs {
        let cleaned = d.trim().trim_matches('{').trim_matches('}');
        if !cleaned.is_empty() {
            search_dirs.push(base_dir.join(cleaned));
        }
    }
    for common in ["images", "figures", "report-assets", "diagrams", "assets"] {
        search_dirs.push(base_dir.join(common));
    }

    let extensions = ["", ".png", ".jpg", ".jpeg", ".webp", ".svg"];
    for dir in search_dirs {
        for ext in extensions {
            let candidate = if ext.is_empty() {
                dir.join(trimmed)
            } else {
                dir.join(format!("{}{}", trimmed, ext))
            };
            if candidate.is_file() {
                return Ok(Some(normalize_canonical_path(&candidate)));
            }
        }
    }
    Ok(None)
}

fn scan_dir(
    root: &Path,
    current: &Path,
    depth: usize,
    out: &mut Vec<ProjectFile>,
) {
    if depth > 2 {
        return;
    }
    let Ok(entries) = fs::read_dir(current) else {
        return;
    };
    let mut paths: Vec<PathBuf> = entries.filter_map(|e| e.ok().map(|e| e.path())).collect();
    paths.sort();

    for p in paths {
        let Some(name) = p.file_name().and_then(|s| s.to_str()) else {
            continue;
        };
        if name.starts_with('.')
            || name == "node_modules"
            || name == "target"
            || name == "__pycache__"
        {
            continue;
        }
        if p.is_dir() {
            scan_dir(root, &p, depth + 1, out);
            continue;
        }
        let ext = p
            .extension()
            .and_then(|s| s.to_str())
            .unwrap_or("")
            .to_lowercase();
        let rel = p
            .strip_prefix(root)
            .unwrap_or(&p)
            .to_string_lossy()
            .replace('\\', "/");

        if ext == "tex" {
            let head = fs::read_to_string(&p)
                .ok()
                .map(|s| s.chars().take(4096).collect::<String>())
                .unwrap_or_default();
            let has_documentclass = head.contains("\\documentclass");
            out.push(ProjectFile {
                path: normalize_canonical_path(&p),
                rel_path: rel,
                name: name.to_string(),
                kind: "tex".to_string(),
                has_documentclass,
            });
        } else if matches!(ext.as_str(), "png" | "jpg" | "jpeg" | "svg" | "webp") {
            out.push(ProjectFile {
                path: normalize_canonical_path(&p),
                rel_path: rel,
                name: name.to_string(),
                kind: "image".to_string(),
                has_documentclass: false,
            });
        }
    }
}

#[tauri::command]
pub fn list_project_files(tex_or_dir_path: String) -> Result<ProjectListing, String> {
    let path = Path::new(&tex_or_dir_path);
    let root_dir = if path.is_dir() {
        path.to_path_buf()
    } else {
        path.parent()
            .ok_or_else(|| "Invalid path".to_string())?
            .to_path_buf()
    };

    let root_dir_str = normalize_canonical_path(&root_dir);
    let canon_root = PathBuf::from(&root_dir_str);

    let mut files = Vec::new();
    scan_dir(&canon_root, &canon_root, 0, &mut files);

    // Prefer a top-level .tex file with \documentclass, else any .tex with \documentclass
    let suggested_root = files
        .iter()
        .find(|f| f.kind == "tex" && f.has_documentclass && !f.rel_path.contains('/'))
        .or_else(|| files.iter().find(|f| f.kind == "tex" && f.has_documentclass))
        .map(|f| f.path.clone());

    Ok(ProjectListing {
        root_dir: root_dir_str,
        suggested_root,
        files,
    })
}

#[tauri::command]
pub fn create_from_template(template_id: String, target_path: String) -> Result<String, String> {
    let content = match template_id.as_str() {
        "human" => TEMPLATE_HUMAN,
        "formal" => TEMPLATE_FORMAL,
        "blank" => TEMPLATE_BLANK,
        other => return Err(format!("Unknown template: {}", other)),
    };

    let target = Path::new(&target_path);
    if let Some(parent) = target.parent() {
        fs::create_dir_all(parent)
            .map_err(|e| format!("Failed to create target directory: {}", e))?;
        if matches!(template_id.as_str(), "human" | "formal") {
            let logo_dest = parent.join("sharif_logo.png");
            if !logo_dest.exists() {
                let _ = fs::write(&logo_dest, SHARIF_LOGO);
            }
        }
    }

    fs::write(target, content.as_bytes())
        .map_err(|e| format!("Failed to write template file: {}", e))?;

    Ok(content.to_string())
}

fn files_identical(a: &Path, b: &Path) -> bool {
    let (Ok(ma), Ok(mb)) = (fs::metadata(a), fs::metadata(b)) else {
        return false;
    };
    if ma.len() != mb.len() {
        return false;
    }
    match (fs::read(a), fs::read(b)) {
        (Ok(ba), Ok(bb)) => ba == bb,
        _ => false,
    }
}

#[tauri::command]
pub fn copy_image_to_project(src_path: String, tex_file_path: String) -> Result<String, String> {
    let src = Path::new(&src_path);
    if !src.is_file() {
        return Err(format!("Image not found: {}", src_path));
    }
    let project_dir = Path::new(&tex_file_path)
        .parent()
        .ok_or_else(|| "Invalid tex file path".to_string())?;

    let canon_proj = PathBuf::from(normalize_canonical_path(project_dir));
    let canon_src = PathBuf::from(normalize_canonical_path(src));

    if let Ok(rel) = canon_src.strip_prefix(&canon_proj) {
        return Ok(rel.to_string_lossy().replace('\\', "/"));
    }

    let images_dir = project_dir.join("images");
    fs::create_dir_all(&images_dir)
        .map_err(|e| format!("Failed to create images directory: {}", e))?;

    let file_name = src
        .file_name()
        .and_then(|s| s.to_str())
        .ok_or_else(|| "Invalid image filename".to_string())?;
    let stem = src
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or(file_name);
    let ext = src.extension().and_then(|s| s.to_str()).unwrap_or("");

    let mut chosen_name = file_name.to_string();
    let mut dest = images_dir.join(&chosen_name);
    let mut suffix = 2u32;

    while dest.exists() {
        if files_identical(src, &dest) {
            return Ok(format!("images/{}", chosen_name));
        }
        chosen_name = if ext.is_empty() {
            format!("{}-{}", stem, suffix)
        } else {
            format!("{}-{}.{}", stem, suffix, ext)
        };
        dest = images_dir.join(&chosen_name);
        suffix += 1;
    }

    fs::copy(src, &dest).map_err(|e| format!("Failed to copy image: {}", e))?;

    Ok(format!("images/{}", chosen_name))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_windows_verbatim_and_unc_paths() {
        assert_eq!(
            normalize_canonical_path(Path::new(r"\\?\C:\Users\demo\report.tex")),
            r"C:\Users\demo\report.tex"
        );
        assert_eq!(
            normalize_canonical_path(Path::new(r"\\?\UNC\fileserver\share\report.tex")),
            r"\\fileserver\share\report.tex"
        );
        assert_eq!(
            normalize_canonical_path(Path::new("/nonexistent/path/report.tex")),
            "/nonexistent/path/report.tex"
        );
    }

    #[test]
    fn copy_image_deduplicates_conflicting_names() {
        let tmp_dir = std::env::temp_dir().join(format!("sintex_img_dedup_{}", std::process::id()));
        let _ = fs::remove_dir_all(&tmp_dir);
        let proj_dir = tmp_dir.join("proj");
        let ext_dir_a = tmp_dir.join("src_a");
        let ext_dir_b = tmp_dir.join("src_b");
        fs::create_dir_all(&proj_dir).unwrap();
        fs::create_dir_all(&ext_dir_a).unwrap();
        fs::create_dir_all(&ext_dir_b).unwrap();

        let tex_path = proj_dir.join("main.tex");
        fs::write(&tex_path, "\\documentclass{article}").unwrap();

        let img_a = ext_dir_a.join("plot.png");
        let img_b = ext_dir_b.join("plot.png");
        fs::write(&img_a, b"PNG_DATA_VERSION_1").unwrap();
        fs::write(&img_b, b"PNG_DATA_VERSION_2_DIFFERENT").unwrap();

        let rel1 = copy_image_to_project(
            img_a.to_string_lossy().to_string(),
            tex_path.to_string_lossy().to_string(),
        )
        .unwrap();
        assert_eq!(rel1, "images/plot.png");

        // Re-copying identical bytes reuses existing file
        let rel1_again = copy_image_to_project(
            img_a.to_string_lossy().to_string(),
            tex_path.to_string_lossy().to_string(),
        )
        .unwrap();
        assert_eq!(rel1_again, "images/plot.png");

        // Copying different bytes with same filename deduplicates to plot-2.png
        let rel2 = copy_image_to_project(
            img_b.to_string_lossy().to_string(),
            tex_path.to_string_lossy().to_string(),
        )
        .unwrap();
        assert_eq!(rel2, "images/plot-2.png");
        assert_eq!(fs::read(proj_dir.join("images/plot.png")).unwrap(), b"PNG_DATA_VERSION_1");
        assert_eq!(fs::read(proj_dir.join("images/plot-2.png")).unwrap(), b"PNG_DATA_VERSION_2_DIFFERENT");

        let _ = fs::remove_dir_all(&tmp_dir);
    }
}
