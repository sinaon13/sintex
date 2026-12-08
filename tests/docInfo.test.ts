import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { extractDocInfo, extractGraphicsPaths } from "../src/editor/docInfo";

describe("Document Info preamble extraction", () => {
  it("extracts metadata fields from report_template_human.tex", () => {
    const tplPath = resolve("src-tauri/resources/templates/report_template_human.tex");
    const content = readFileSync(tplPath, "utf8");
    const fields = extractDocInfo(content);

    const byKey = Object.fromEntries(fields.map((f) => [f.key, f]));
    expect(byKey.CourseName?.value).toBe("شبیه‌سازی کامپیوتری");
    expect(byKey.ReportAuthor?.value).toBe("سینا اصولی‌نژاد");
    expect(byKey.StudentID?.value).toBe("۴۰۲۱۷۰۸۸۴");

    // Verify exact offsets slice back to the value
    for (const f of fields) {
      expect(content.slice(f.valueFrom, f.valueTo)).toBe(f.value);
    }
  });

  it("extracts graphicspath directories cleanly", () => {
    const tplPath = resolve("src-tauri/resources/templates/report_template.tex");
    const content = readFileSync(tplPath, "utf8");
    expect(extractGraphicsPaths(content)).toEqual(["figures/", "images/"]);
  });

  it("ignores commented-out \\newcommand and \\graphicspath lines and allows whitespace in graphicspath", () => {
    const doc = [
      "% \\newcommand{\\CourseName}{درس قدیمی}",
      "\\newcommand{\\CourseName}{یادگیری ماشین}",
      "% \\graphicspath{{old/}}",
      "\\graphicspath{ {figures/}  {assets/img/} }",
      "\\begin{document}",
      "متن",
      "\\end{document}",
    ].join("\n");

    const fields = extractDocInfo(doc);
    const course = fields.find((f) => f.key === "CourseName");
    expect(course?.value).toBe("یادگیری ماشین");
    expect(doc.slice(course!.valueFrom, course!.valueTo)).toBe("یادگیری ماشین");

    expect(extractGraphicsPaths(doc)).toEqual(["figures/", "assets/img/"]);
  });
});
