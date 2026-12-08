import { invoke } from "@tauri-apps/api/core";
import { open, save } from "@tauri-apps/plugin-dialog";

export interface ProjectFile {
  path: string;
  rel_path: string;
  name: string;
  kind: "tex" | "image";
  has_documentclass: boolean;
}

export interface ProjectListing {
  root_dir: string;
  suggested_root: string | null;
  files: ProjectFile[];
}

export interface TexEnvironment {
  ok: boolean;
  xelatex_path: string | null;
  xelatex_version: string | null;
  synctex_cli_path: string | null;
  synctex_mode: "cli" | "builtin";
  distribution: "texlive" | "miktex" | "unknown";
  message: string;
}

export interface Diagnostic {
  severity: "error" | "warning";
  file: string | null;
  line: number | null;
  message: string;
}

export interface CompileResult {
  success: boolean;
  cancelled: boolean;
  pdf_path: string | null;
  passes: number;
  elapsed_ms: number;
  diagnostics: Diagnostic[];
  raw_log: string;
}

export interface SyncBox {
  page: number;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ForwardSyncResult {
  found: boolean;
  page: number;
  boxes: SyncBox[];
  source: string;
}

export interface ReverseSyncResult {
  found: boolean;
  file: string;
  line: number;
  column: number;
  source: string;
}

export function isTauri(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

export async function readTextFile(path: string): Promise<string> {
  return invoke<string>("read_text_file", { path });
}

export async function writeTextFile(path: string, content: string): Promise<void> {
  return invoke<void>("write_text_file", { path, content });
}

export async function readBinaryBase64(path: string): Promise<string> {
  return invoke<string>("read_binary_base64", { path });
}

export async function resolveAssetPath(
  texFilePath: string,
  assetRel: string,
  extraDirs: string[] = []
): Promise<string | null> {
  if (!isTauri()) return null;
  return invoke<string | null>("resolve_asset_path", {
    texFilePath,
    assetRel,
    extraDirs,
  });
}

export async function listProjectFiles(texOrDirPath: string): Promise<ProjectListing> {
  return invoke<ProjectListing>("list_project_files", { texOrDirPath });
}

export async function createFromTemplate(
  templateId: "human" | "formal" | "blank",
  targetPath: string
): Promise<string> {
  return invoke<string>("create_from_template", { templateId, targetPath });
}

export async function copyImageToProject(
  srcPath: string,
  texFilePath: string
): Promise<string> {
  return invoke<string>("copy_image_to_project", { srcPath, texFilePath });
}

export async function checkTexEnvironment(): Promise<TexEnvironment> {
  if (!isTauri()) {
    return {
      ok: false,
      xelatex_path: null,
      xelatex_version: null,
      synctex_cli_path: null,
      synctex_mode: "builtin",
      distribution: "unknown",
      message: "Running in browser preview mode (no local XeLaTeX backend).",
    };
  }
  return invoke<TexEnvironment>("check_tex_environment");
}

export async function compileTex(
  rootTexPath: string,
  forceTwoPass = false
): Promise<CompileResult> {
  return invoke<CompileResult>("compile_tex", { rootTexPath, forceTwoPass });
}

export async function synctexForward(
  texFile: string,
  line: number,
  column: number,
  pdfPath: string
): Promise<ForwardSyncResult> {
  return invoke<ForwardSyncResult>("synctex_forward", {
    texFile,
    line,
    column,
    pdfPath,
  });
}

export async function synctexReverse(
  pdfPath: string,
  page: number,
  x: number,
  y: number
): Promise<ReverseSyncResult> {
  return invoke<ReverseSyncResult>("synctex_reverse", {
    pdfPath,
    page,
    x,
    y,
  });
}

export async function pickOpenTexFile(): Promise<string | null> {
  if (!isTauri()) return null;
  const selected = await open({
    multiple: false,
    title: "Open LaTeX Document",
    filters: [{ name: "LaTeX Files", extensions: ["tex"] }],
  });
  return typeof selected === "string" ? selected : null;
}

export async function pickSaveTexFile(defaultName = "report.tex"): Promise<string | null> {
  if (!isTauri()) return null;
  const selected = await save({
    title: "Save LaTeX Document",
    defaultPath: defaultName,
    filters: [{ name: "LaTeX Files", extensions: ["tex"] }],
  });
  return selected ?? null;
}

export async function pickImageFile(): Promise<string | null> {
  if (!isTauri()) return null;
  const selected = await open({
    multiple: false,
    title: "Insert Image",
    filters: [{ name: "Images", extensions: ["png", "jpg", "jpeg", "svg", "webp"] }],
  });
  return typeof selected === "string" ? selected : null;
}
