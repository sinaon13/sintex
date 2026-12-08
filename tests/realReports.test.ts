import { existsSync, readFileSync } from "node:fs";
import { EditorState } from "@codemirror/state";
import { describe, expect, it } from "vitest";
import { analyzeDocumentLines, bidiExtension, lineBidiStateField } from "../src/editor/bidi";
import { extractDocInfo } from "../src/editor/docInfo";
import { richPreviewExtension } from "../src/editor/richPreview";
import { autoLrFacet, seamlessLrExtension } from "../src/editor/seamlessLr";

const REAL_REPORTS = [
  "/home/sinaon/sharif/7/ml/HW1/Theoretical/report.tex",
  "/home/sinaon/sharif/7/network lab/lab_4/report.tex",
  "/home/sinaon/sharif/7/sd/HW3/report.tex",
  "/home/sinaon/sharif/7/cs/HW2/theoretical/report.tex",
];

describe("Real Sharif XePersian reports stress test", () => {
  for (const reportPath of REAL_REPORTS) {
    it(`builds CodeMirror Rich & Code states cleanly for ${reportPath.split("/").slice(-3).join("/")}`, () => {
      if (!existsSync(reportPath)) return;
      const text = readFileSync(reportPath, "utf8");

      const infos = analyzeDocumentLines(text);
      expect(infos.length).toBe(text.split("\n").length);

      // Preamble must be LTR, body must have RTL Persian lines
      expect(infos[0].dir).toBe("ltr");
      expect(infos.some((l) => l.zone === "prose" && l.dir === "rtl")).toBe(true);

      // Build full Rich mode EditorState — verifies zero overlapping/unsorted decoration errors
      const richState = EditorState.create({
        doc: text,
        extensions: [
          lineBidiStateField,
          autoLrFacet.of(true),
          bidiExtension(true),
          seamlessLrExtension(),
          richPreviewExtension({
            getTexFilePath: () => reportPath,
            onOpenDocInfo: () => {},
            onSwitchToCode: () => {},
          }),
        ],
      });
      expect(richState.doc.lines).toBeGreaterThan(50);

      // Simulate cursor moving onto various body lines (math, headings, \lr{})
      const bodyStart = text.indexOf("\\begin{document}");
      if (bodyStart !== -1) {
        const probePositions = [
          bodyStart + 30,
          Math.min(text.length - 1, bodyStart + 500),
          Math.min(text.length - 1, bodyStart + 2000),
        ];
        for (const pos of probePositions) {
          const next = richState.update({ selection: { anchor: pos } }).state;
          expect(next.selection.main.head).toBe(pos);
        }
      }

      // Build Code mode EditorState too
      const codeState = EditorState.create({
        doc: text,
        extensions: [lineBidiStateField, bidiExtension(false)],
      });
      expect(codeState.doc.lines).toBe(richState.doc.lines);

      // Metadata extraction should never throw
      const fields = extractDocInfo(text);
      expect(Array.isArray(fields)).toBe(true);
    });
  }
});
