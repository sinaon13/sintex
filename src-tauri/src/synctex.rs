use crate::compiler::find_executable;
use flate2::read::GzDecoder;
use serde::Serialize;
use std::collections::HashMap;
use std::fs::{self, File};
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::process::Command;

#[cfg(windows)]
use std::os::windows::process::CommandExt;

#[derive(Debug, Serialize, Clone)]
pub struct SyncBox {
    pub page: u32,
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

#[derive(Debug, Serialize, Clone)]
pub struct ForwardSyncResult {
    pub found: bool,
    pub page: u32,
    pub boxes: Vec<SyncBox>,
    pub source: String, // "cli" | "builtin"
}

#[derive(Debug, Serialize, Clone)]
pub struct ReverseSyncResult {
    pub found: bool,
    pub file: String,
    pub line: u32,
    pub column: u32,
    pub source: String, // "cli" | "builtin"
}

fn hidden_cmd(program: &Path) -> Command {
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

/// Parse `synctex view` CLI output into SyncBox entries.
pub fn parse_cli_view_output(output: &str) -> Vec<SyncBox> {
    let mut boxes = Vec::new();
    let mut cur_page: Option<u32> = None;
    let mut cur_x: Option<f64> = None;
    let mut cur_y: Option<f64> = None;
    let mut cur_h: Option<f64> = None;
    let mut cur_v: Option<f64> = None;
    let mut cur_w: Option<f64> = None;
    let mut cur_height: Option<f64> = None;

    let flush = |boxes: &mut Vec<SyncBox>,
                 page: &mut Option<u32>,
                 x: &mut Option<f64>,
                 y: &mut Option<f64>,
                 h: &mut Option<f64>,
                 v: &mut Option<f64>,
                 w: &mut Option<f64>,
                 ht: &mut Option<f64>| {
        if let Some(p) = *page {
            let bx = h.or(*x).unwrap_or(0.0);
            let bh = ht.unwrap_or(14.0).max(10.0);
            // SyncTeX `v` is the baseline from top-left; box top is `v - H`
            let by = match (*v, *y) {
                (Some(vv), _) => (vv - bh).max(0.0),
                (None, Some(yy)) => (yy - bh * 0.8).max(0.0),
                _ => 0.0,
            };
            let bw = w.unwrap_or(120.0).max(24.0);
            boxes.push(SyncBox {
                page: p,
                x: bx,
                y: by,
                width: bw,
                height: bh,
            });
        }
        *page = None;
        *x = None;
        *y = None;
        *h = None;
        *v = None;
        *w = None;
        *ht = None;
    };

    for raw in output.lines() {
        let line = raw.trim();
        if let Some(val) = line.strip_prefix("Page:") {
            flush(
                &mut boxes,
                &mut cur_page,
                &mut cur_x,
                &mut cur_y,
                &mut cur_h,
                &mut cur_v,
                &mut cur_w,
                &mut cur_height,
            );
            cur_page = val.trim().parse::<u32>().ok();
        } else if let Some(val) = line.strip_prefix("x:") {
            cur_x = val.trim().parse::<f64>().ok();
        } else if let Some(val) = line.strip_prefix("y:") {
            cur_y = val.trim().parse::<f64>().ok();
        } else if let Some(val) = line.strip_prefix("h:") {
            cur_h = val.trim().parse::<f64>().ok();
        } else if let Some(val) = line.strip_prefix("v:") {
            cur_v = val.trim().parse::<f64>().ok();
        } else if let Some(val) = line.strip_prefix("W:") {
            cur_w = val.trim().parse::<f64>().ok();
        } else if let Some(val) = line.strip_prefix("H:") {
            cur_height = val.trim().parse::<f64>().ok();
        } else if line == "SyncTeX result end" {
            flush(
                &mut boxes,
                &mut cur_page,
                &mut cur_x,
                &mut cur_y,
                &mut cur_h,
                &mut cur_v,
                &mut cur_w,
                &mut cur_height,
            );
        }
    }

    flush(
        &mut boxes,
        &mut cur_page,
        &mut cur_x,
        &mut cur_y,
        &mut cur_h,
        &mut cur_v,
        &mut cur_w,
        &mut cur_height,
    );

    boxes
}

/// Parse `synctex edit` CLI output into (file, line, column).
pub fn parse_cli_edit_output(output: &str, base_dir: &Path) -> Option<(String, u32, u32)> {
    let mut input: Option<String> = None;
    let mut line: Option<u32> = None;
    let mut col: u32 = 0;

    for raw in output.lines() {
        let l = raw.trim();
        if let Some(val) = l.strip_prefix("Input:") {
            if input.is_none() {
                input = Some(val.trim().to_string());
            }
        } else if let Some(val) = l.strip_prefix("Line:") {
            if line.is_none() {
                line = val.trim().parse::<u32>().ok();
            }
        } else if let Some(val) = l.strip_prefix("Column:") {
            if let Ok(c) = val.trim().parse::<i32>() {
                col = c.max(0) as u32;
            }
        }
    }

    let raw_file = input?;
    let line_num = line?;
    let resolved = resolve_synctex_input_path(&raw_file, base_dir);
    Some((resolved, line_num, col))
}

fn resolve_synctex_input_path(raw: &str, base_dir: &Path) -> String {
    let cleaned = raw.replace("/./", "/").replace("\\.\\", "\\");
    let p = Path::new(&cleaned);
    let full = if p.is_absolute() {
        p.to_path_buf()
    } else {
        base_dir.join(p)
    };
    fs::canonicalize(&full)
        .unwrap_or(full)
        .to_string_lossy()
        .to_string()
}

// ============================================================================
// Pure-Rust .synctex.gz fallback parser (enables full SyncTeX on MiKTeX/Windows
// even when no standalone `synctex.exe` CLI binary is installed)
// ============================================================================

#[derive(Debug, Clone)]
struct SynctexRecord {
    page: u32,
    tag: u32,
    line: u32,
    x: f64,
    y: f64, // top of box in bp
    w: f64,
    h: f64,
}

#[derive(Debug)]
struct SynctexData {
    inputs: HashMap<u32, String>,
    records: Vec<SynctexRecord>,
}

fn parse_synctex_reader<R: BufRead>(reader: R, base_dir: &Path) -> SynctexData {
    let mut inputs: HashMap<u32, String> = HashMap::new();
    let mut records: Vec<SynctexRecord> = Vec::new();
    let mut unit: f64 = 1.0;
    let mut magnification: f64 = 1000.0;
    let mut x_offset: f64 = 0.0;
    let mut y_offset: f64 = 0.0;
    let mut current_page: u32 = 0;

    // 1 PDF big point (bp) = 65781.76 TeX scaled points (sp)
    let scale = |unit: f64, mag: f64| -> f64 { (unit * mag / 1000.0) / 65781.76 };

    for line_res in reader.lines() {
        let Ok(line) = line_res else {
            continue;
        };
        if let Some(rest) = line.strip_prefix("Input:") {
            if let Some((tag_s, path_s)) = rest.split_once(':') {
                if let Ok(tag) = tag_s.trim().parse::<u32>() {
                    inputs.insert(tag, resolve_synctex_input_path(path_s.trim(), base_dir));
                }
            }
        } else if let Some(rest) = line.strip_prefix("Unit:") {
            if let Ok(v) = rest.trim().parse::<f64>() {
                unit = v;
            }
        } else if let Some(rest) = line.strip_prefix("Magnification:") {
            if let Ok(v) = rest.trim().parse::<f64>() {
                magnification = v;
            }
        } else if let Some(rest) = line.strip_prefix("X Offset:") {
            if let Ok(v) = rest.trim().parse::<f64>() {
                x_offset = v;
            }
        } else if let Some(rest) = line.strip_prefix("Y Offset:") {
            if let Ok(v) = rest.trim().parse::<f64>() {
                y_offset = v;
            }
        } else if let Some(rest) = line.strip_prefix('{') {
            if let Ok(p) = rest.trim().parse::<u32>() {
                current_page = p;
            }
        } else if line.starts_with('}') {
            current_page = 0;
        } else if current_page > 0 {
            let bytes = line.as_bytes();
            if bytes.is_empty() {
                continue;
            }
            let kind = bytes[0] as char;
            if matches!(kind, '(' | '[' | 'h' | 'v' | 'x' | 'k' | 'g' | '$') {
                let body = &line[1..];
                // Format: <tag>,<line>[,<col>]:<h>,<v>[:<W>,<H>,<D>]
                let mut parts = body.split(':');
                let Some(link) = parts.next() else { continue };
                let Some(pos) = parts.next() else { continue };
                let dims = parts.next();

                let mut link_it = link.split(',');
                let Some(tag) = link_it.next().and_then(|s| s.parse::<u32>().ok()) else {
                    continue;
                };
                let Some(line_no) = link_it.next().and_then(|s| s.parse::<u32>().ok()) else {
                    continue;
                };
                if line_no == 0 {
                    continue;
                }

                let mut pos_it = pos.split(',');
                let Some(h_raw) = pos_it.next().and_then(|s| s.parse::<f64>().ok()) else {
                    continue;
                };
                let Some(v_raw) = pos_it.next().and_then(|s| s.parse::<f64>().ok()) else {
                    continue;
                };

                let factor = scale(unit, magnification);
                let x_bp = (h_raw + x_offset) * factor;
                let v_bp = (v_raw + y_offset) * factor;

                let (w_bp, h_bp) = if let Some(d) = dims {
                    let mut dit = d.split(',');
                    let w = dit
                        .next()
                        .and_then(|s| s.parse::<f64>().ok())
                        .map(|v| (v * factor).abs())
                        .unwrap_or(24.0);
                    let h = dit
                        .next()
                        .and_then(|s| s.parse::<f64>().ok())
                        .map(|v| (v * factor).abs())
                        .unwrap_or(12.0);
                    (w.max(16.0), h.max(10.0))
                } else {
                    (24.0, 12.0)
                };

                records.push(SynctexRecord {
                    page: current_page,
                    tag,
                    line: line_no,
                    x: x_bp,
                    y: (v_bp - h_bp).max(0.0),
                    w: w_bp,
                    h: h_bp,
                });
            }
        }
    }

    SynctexData { inputs, records }
}

fn load_synctex_file(pdf_path: &Path) -> Result<SynctexData, String> {
    let base_dir = pdf_path
        .parent()
        .ok_or_else(|| "Invalid PDF path".to_string())?;
    let gz_path = pdf_path.with_extension("synctex.gz");
    let plain_path = pdf_path.with_extension("synctex");

    if gz_path.is_file() {
        let file = File::open(&gz_path)
            .map_err(|e| format!("Failed to open {}: {}", gz_path.display(), e))?;
        let decoder = GzDecoder::new(file);
        return Ok(parse_synctex_reader(BufReader::new(decoder), base_dir));
    }
    if plain_path.is_file() {
        let file = File::open(&plain_path)
            .map_err(|e| format!("Failed to open {}: {}", plain_path.display(), e))?;
        return Ok(parse_synctex_reader(BufReader::new(file), base_dir));
    }

    Err("No .synctex.gz file found. Compile the document first with Ctrl+S.".to_string())
}

fn paths_match(a: &str, b: &str) -> bool {
    let na = a.replace('\\', "/").to_lowercase();
    let nb = b.replace('\\', "/").to_lowercase();
    if na == nb {
        return true;
    }
    Path::new(&na).file_name() == Path::new(&nb).file_name()
}

fn builtin_forward(pdf_path: &Path, tex_file: &str, target_line: u32) -> Result<ForwardSyncResult, String> {
    let data = load_synctex_file(pdf_path)?;
    let canon_tex = fs::canonicalize(tex_file)
        .unwrap_or_else(|_| PathBuf::from(tex_file))
        .to_string_lossy()
        .to_string();

    let matching_tags: Vec<u32> = data
        .inputs
        .iter()
        .filter(|(_, p)| paths_match(p, &canon_tex))
        .map(|(tag, _)| *tag)
        .collect();

    if matching_tags.is_empty() {
        return Ok(ForwardSyncResult {
            found: false,
            page: 1,
            boxes: vec![],
            source: "builtin".to_string(),
        });
    }

    // Find closest line in matching tags (exact line first, else nearest within ±5 lines)
    let mut best_dist = u32::MAX;
    for r in &data.records {
        if matching_tags.contains(&r.tag) {
            let d = r.line.abs_diff(target_line);
            if d < best_dist {
                best_dist = d;
            }
        }
    }

    if best_dist > 15 {
        return Ok(ForwardSyncResult {
            found: false,
            page: 1,
            boxes: vec![],
            source: "builtin".to_string(),
        });
    }

    let matched: Vec<&SynctexRecord> = data
        .records
        .iter()
        .filter(|r| matching_tags.contains(&r.tag) && r.line.abs_diff(target_line) == best_dist)
        .collect();

    let page = matched.first().map(|r| r.page).unwrap_or(1);
    let page_boxes: Vec<SyncBox> = matched
        .into_iter()
        .filter(|r| r.page == page)
        .take(8)
        .map(|r| SyncBox {
            page: r.page,
            x: r.x,
            y: r.y,
            width: r.w,
            height: r.h,
        })
        .collect();

    Ok(ForwardSyncResult {
        found: !page_boxes.is_empty(),
        page,
        boxes: page_boxes,
        source: "builtin".to_string(),
    })
}

fn builtin_reverse(pdf_path: &Path, page: u32, x: f64, y: f64) -> Result<ReverseSyncResult, String> {
    let data = load_synctex_file(pdf_path)?;
    let mut best: Option<(&SynctexRecord, f64)> = None;

    for r in &data.records {
        if r.page != page {
            continue;
        }
        let Some(input_path) = data.inputs.get(&r.tag) else {
            continue;
        };
        if !input_path.to_lowercase().ends_with(".tex") {
            continue;
        }

        // Distance from (x, y) to box [r.x, r.x+r.w] x [r.y, r.y+r.h]
        let dx = if x < r.x {
            r.x - x
        } else if x > r.x + r.w {
            x - (r.x + r.w)
        } else {
            0.0
        };
        let dy = if y < r.y {
            r.y - y
        } else if y > r.y + r.h {
            y - (r.y + r.h)
        } else {
            0.0
        };
        // Prefer smaller boxes when distance is tied (inside-box hits)
        let dist = dx * dx + dy * dy * 4.0 + (r.w * r.h) * 1e-6;
        if best.map(|(_, bd)| dist < bd).unwrap_or(true) {
            best = Some((r, dist));
        }
    }

    if let Some((rec, _)) = best {
        if let Some(file) = data.inputs.get(&rec.tag) {
            return Ok(ReverseSyncResult {
                found: true,
                file: file.clone(),
                line: rec.line,
                column: 0,
                source: "builtin".to_string(),
            });
        }
    }

    Ok(ReverseSyncResult {
        found: false,
        file: String::new(),
        line: 1,
        column: 0,
        source: "builtin".to_string(),
    })
}

#[tauri::command]
pub fn synctex_forward(
    tex_file: String,
    line: u32,
    column: u32,
    pdf_path: String,
) -> Result<ForwardSyncResult, String> {
    let pdf = Path::new(&pdf_path);
    let work_dir = pdf
        .parent()
        .ok_or_else(|| "Invalid PDF path".to_string())?;

    if let Some(cli) = find_executable("synctex") {
        let tex_path = Path::new(&tex_file);
        let rel_tex = tex_path
            .strip_prefix(work_dir)
            .map(|p| p.to_string_lossy().to_string())
            .unwrap_or_else(|_| tex_file.clone());
        let pdf_name = pdf
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or(&pdf_path);

        let arg_i = format!("{}:{}:{}", line, column, rel_tex);
        let mut cmd = hidden_cmd(&cli);
        if let Ok(out) = cmd
            .current_dir(work_dir)
            .args(["view", "-i", &arg_i, "-o", pdf_name])
            .output()
        {
            let text = String::from_utf8_lossy(&out.stdout);
            let boxes = parse_cli_view_output(&text);
            if !boxes.is_empty() {
                let page = boxes[0].page;
                return Ok(ForwardSyncResult {
                    found: true,
                    page,
                    boxes,
                    source: "cli".to_string(),
                });
            }
        }
    }

    // Fallback to pure-Rust .synctex.gz engine (works on MiKTeX without synctex.exe)
    builtin_forward(pdf, &tex_file, line)
}

#[tauri::command]
pub fn synctex_reverse(
    pdf_path: String,
    page: u32,
    x: f64,
    y: f64,
) -> Result<ReverseSyncResult, String> {
    let pdf = Path::new(&pdf_path);
    let work_dir = pdf
        .parent()
        .ok_or_else(|| "Invalid PDF path".to_string())?;

    if let Some(cli) = find_executable("synctex") {
        let pdf_name = pdf
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or(&pdf_path);
        let arg_o = format!("{}:{:.2}:{:.2}:{}", page, x, y, pdf_name);
        let mut cmd = hidden_cmd(&cli);
        if let Ok(out) = cmd
            .current_dir(work_dir)
            .args(["edit", "-o", &arg_o])
            .output()
        {
            let text = String::from_utf8_lossy(&out.stdout);
            if let Some((file, line, column)) = parse_cli_edit_output(&text, work_dir) {
                return Ok(ReverseSyncResult {
                    found: true,
                    file,
                    line,
                    column,
                    source: "cli".to_string(),
                });
            }
        }
    }

    // Fallback to pure-Rust .synctex.gz engine (works on MiKTeX without synctex.exe)
    builtin_reverse(pdf, page, x, y)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;

    #[test]
    fn parses_cli_view_output_boxes() {
        let sample = "\
SyncTeX result begin
Output:report.pdf
Page:2
x:142.50
y:220.00
h:72.00
v:224.00
W:450.00
H:14.00
before:
offset:0
middle:
after:
SyncTeX result end
";
        let boxes = parse_cli_view_output(sample);
        assert_eq!(boxes.len(), 1);
        assert_eq!(boxes[0].page, 2);
        assert!((boxes[0].x - 72.0).abs() < 0.01);
        assert!((boxes[0].y - 210.0).abs() < 0.01);
        assert!((boxes[0].width - 450.0).abs() < 0.01);
        assert!((boxes[0].height - 14.0).abs() < 0.01);
    }

    #[test]
    fn parses_cli_edit_output_location() {
        let sample = "\
SyncTeX result begin
Output:report.pdf
Input:./report.tex
Line:87
Column:4
Offset:0
Context:
SyncTeX result end
";
        let res = parse_cli_edit_output(sample, Path::new("/tmp/proj")).unwrap();
        assert!(res.0.ends_with("report.tex"));
        assert_eq!(res.1, 87);
        assert_eq!(res.2, 4);
    }

    #[test]
    fn builtin_synctex_parser_roundtrips_coordinates() {
        // 1 bp = 65781.76 sp -> 100 bp ~ 6578176 sp
        let raw = "\
SyncTeX Version:1
Input:1:./report.tex
Output:pdf
Magnification:1000
Unit:1
X Offset:0
Y Offset:0
Content:
{1
(1,45:6578176,13156352:19734528,789381,0
}1
";
        let data = parse_synctex_reader(Cursor::new(raw), Path::new("/tmp"));
        assert_eq!(data.records.len(), 1);
        let r = &data.records[0];
        assert_eq!(r.page, 1);
        assert_eq!(r.line, 45);
        assert!((r.x - 100.0).abs() < 0.5);
        assert!((r.w - 300.0).abs() < 0.5);
        assert!((r.h - 12.0).abs() < 0.5);
        assert!((r.y - 188.0).abs() < 0.5);
    }

    #[test]
    fn e2e_xelatex_template_compile_and_both_synctex_engines() {
        let Some(xe) = find_executable("xelatex") else {
            return; // skip if TeX not installed
        };
        let tmp_dir = std::env::temp_dir().join("sintex_e2e_test");
        let _ = fs::remove_dir_all(&tmp_dir);
        fs::create_dir_all(&tmp_dir).unwrap();
        let tex_path = tmp_dir.join("report.tex");

        // Create from bundled human template + logo
        let content = crate::files::create_from_template(
            "human".to_string(),
            tex_path.to_string_lossy().to_string(),
        )
        .expect("create_from_template failed");
        assert!(tmp_dir.join("sharif_logo.png").is_file());

        // Find the Persian body line ("متن پاسخ در اینجا قرار می‌گیرد.")
        let target_line = content
            .lines()
            .enumerate()
            .find(|(_, l)| l.contains("متن پاسخ"))
            .map(|(i, _)| (i + 1) as u32)
            .expect("body line not found");

        // Compile via real xelatex -synctex=1 (2 passes for LastPage)
        for _ in 0..2 {
            let status = Command::new(&xe)
                .current_dir(&tmp_dir)
                .args(["-synctex=1", "-interaction=nonstopmode", "-file-line-error", "report.tex"])
                .output()
                .expect("xelatex run failed");
            assert!(status.status.success(), "xelatex failed: {}", String::from_utf8_lossy(&status.stdout));
        }

        let pdf_path = tmp_dir.join("report.pdf");
        assert!(pdf_path.is_file());
        assert!(tmp_dir.join("report.synctex.gz").is_file());

        // 1. Test CLI forward + reverse (TeX Live path)
        let fwd_cli = synctex_forward(
            tex_path.to_string_lossy().to_string(),
            target_line,
            0,
            pdf_path.to_string_lossy().to_string(),
        )
        .expect("synctex_forward failed");
        assert!(fwd_cli.found, "CLI forward sync did not find target line {}", target_line);
        assert_eq!(fwd_cli.page, 2, "Expected body text on page 2 after title page");
        let box0 = &fwd_cli.boxes[0];

        let rev_cli = synctex_reverse(
            pdf_path.to_string_lossy().to_string(),
            box0.page,
            box0.x + box0.width * 0.5,
            box0.y + box0.height * 0.5,
        )
        .expect("synctex_reverse failed");
        assert!(rev_cli.found);
        assert!(rev_cli.file.ends_with("report.tex"));
        assert!(
            rev_cli.line.abs_diff(target_line) <= 2,
            "CLI reverse sync landed on {} instead of ~{}",
            rev_cli.line,
            target_line
        );

        // 2. Test pure-Rust built-in .synctex.gz engine (MiKTeX fallback path!)
        let fwd_builtin = builtin_forward(
            &pdf_path,
            &tex_path.to_string_lossy(),
            target_line,
        )
        .expect("builtin_forward failed");
        assert!(fwd_builtin.found, "Builtin forward sync did not find line {}", target_line);
        assert_eq!(fwd_builtin.page, 2);
        let bbox0 = &fwd_builtin.boxes[0];

        let rev_builtin = builtin_reverse(
            &pdf_path,
            bbox0.page,
            bbox0.x + bbox0.width * 0.5,
            bbox0.y + bbox0.height * 0.5,
        )
        .expect("builtin_reverse failed");
        assert!(rev_builtin.found);
        assert!(rev_builtin.file.ends_with("report.tex"));
        assert!(
            rev_builtin.line.abs_diff(target_line) <= 2,
            "Builtin reverse sync landed on {} instead of ~{}",
            rev_builtin.line,
            target_line
        );

        let _ = fs::remove_dir_all(&tmp_dir);
    }
}
