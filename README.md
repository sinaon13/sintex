# SinTeX

Lightweight bilingual Persian/English XeLaTeX desktop editor (Tauri v2 + CodeMirror 6 + PDF.js + KaTeX).

## Features
- **LaTeX-aware Bidi:** Automatic RTL for Persian prose (including `\item`, `\section*`, `\textbf`), LTR for preambles/math/`latin`/`lstlisting`, and isolated inline `\lr{...}` / `$...$`.
- **Rich / Code toggle (`Ctrl+E`):** Single lossless `.tex` buffer with folded preamble, styled headings/lists, KaTeX math, inline image previews, and seamless auto-wrapped `\lr{...}` typing.
- **Document Info card:** Edit preamble metadata (`\CourseName`, `\ProjectTitle`, `\ReportAuthor`, `\StudentID`, etc.) without unfolding the preamble.
- **XeLaTeX + SyncTeX (`Ctrl+S` / `Ctrl+Click`):** Smart 2-pass compilation, clickable error bar, and bidirectional SyncTeX supporting both **TeX Live** (`synctex` CLI) and **MiKTeX** (built-in `.synctex.gz` parser).
- **Persian helpers:** `Shift+Space` inserts ZWNJ (`\u200c`), bundled Human/Formal/Blank templates, Light/Dark themes, and swappable split pane.

## Requirements
A local `xelatex` installation (**TeX Live** or **MiKTeX**).

## Build & Run

```fish
npm install
npm run tauri dev
npm run tauri build
```

Run tests:

```fish
npm test
cargo test --manifest-path src-tauri/Cargo.toml
```
