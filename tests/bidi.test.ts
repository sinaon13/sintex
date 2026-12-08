import { describe, expect, it } from "vitest";
import { analyzeDocumentLines, findBalancedBrace, findLtrIslands, hasPersianProse } from "../src/editor/bidi";

describe("LaTeX-aware Bidi analysis", () => {
  it("matches balanced braces with nesting and escapes", () => {
    expect(findBalancedBrace("\\lr{Packet {Tracer} \\} ok}", 3)).toBe(25);
    expect(findBalancedBrace("{unclosed", 0)).toBe(-1);
  });

  it("detects Persian prose even when line starts with LaTeX commands", () => {
    expect(hasPersianProse("\\item نادرست است. دو قاعده \\lr{Planning Poker} اینجا شکسته شده اند:")).toBe(true);
    expect(hasPersianProse("\\section*{سوال ۱}")).toBe(true);
    expect(hasPersianProse("\\subsection*{بخش (الف): تحلیل همگرایی (\\lr{GD})}")).toBe(true);
    expect(hasPersianProse("\\lr{Fa0/1} و \\lr{Fa0/2} با تنظیمات پیش‌فرض کار می‌کنند.")).toBe(true);
    expect(hasPersianProse("\\lr{Only English} $x + y = 1$")).toBe(false);
  });

  it("classifies preamble, math, latin, lstlisting as LTR and Persian prose as RTL", () => {
    const doc = [
      "\\documentclass{article}",
      "\\usepackage{xepersian}",
      "\\begin{document}",
      "\\section*{سوال ۱}",
      "بر اساس تعریف نرم ($\\|\\mathbf{u}\\|^2$) داریم:",
      "\\begin{align*}",
      "L(\\mathbf{w}) &= \\frac{1}{2n}\\|y - Xw\\|^2",
      "\\end{align*}",
      "",
      "\\begin{latin}",
      "English paragraph inside latin environment.",
      "\\end{latin}",
      "\\begin{itemize}",
      "  \\item توضیح فارسی درباره \\lr{Packet Tracer}",
      "\\end{itemize}",
      "\\end{document}",
    ].join("\n");

    const infos = analyzeDocumentLines(doc);
    expect(infos[0]).toMatchObject({ zone: "preamble", dir: "ltr" });
    expect(infos[2]).toMatchObject({ zone: "preamble", dir: "ltr" });
    expect(infos[3]).toMatchObject({ zone: "prose", dir: "rtl" });
    expect(infos[4]).toMatchObject({ zone: "prose", dir: "rtl" });
    expect(infos[5]).toMatchObject({ zone: "ltr-env", dir: "ltr", envName: "align*" });
    expect(infos[6]).toMatchObject({ zone: "ltr-env", dir: "ltr", envName: "align*" });
    // Blank line after RTL prose inherits RTL so Enter keeps cursor on right
    expect(infos[8]).toMatchObject({ zone: "prose", dir: "rtl" });
    expect(infos[10]).toMatchObject({ zone: "ltr-env", dir: "ltr", envName: "latin" });
    expect(infos[13]).toMatchObject({ zone: "prose", dir: "rtl" });
  });

  it("isolates \\lr{}, inline math, \\Cli{}, and commands on RTL lines", () => {
    const line = "\\item در \\lr{Packet Tracer} با دستور \\Cli{ping 192.168.1.20} و $x > 0$ بررسی کردیم.";
    const islands = findLtrIslands(line);
    const slices = islands.map((x) => ({ kind: x.kind, text: line.slice(x.from, x.to) }));
    expect(slices).toEqual([
      { kind: "cmd", text: "\\item" },
      { kind: "lr", text: "\\lr{Packet Tracer}" },
      { kind: "code", text: "\\Cli{ping 192.168.1.20}" },
      { kind: "math", text: "$x > 0$" },
    ]);
  });

  it("does not parse $$ display math delimiters as inline math islands", () => {
    const line = "عبارت $$x + y = 1$$ و بعد $z > 0$ است.";
    const islands = findLtrIslands(line);
    const slices = islands.map((x) => ({ kind: x.kind, text: line.slice(x.from, x.to) }));
    expect(slices).toEqual([{ kind: "math", text: "$z > 0$" }]);
  });

  it("detects Persian table rows as RTL inside tabularx while keeping latin tables LTR", () => {
    const doc = [
      "\\documentclass{article}",
      "\\usepackage{xepersian}",
      "\\begin{document}",
      "\\begin{tabularx}{\\textwidth}{|c|c|X|}",
      "\\toprule[1pt]",
      "\\textcolor{ThemeNavy}{ستون اول} & \\textcolor{ThemeNavy}{ستون دوم} & \\textcolor{ThemeNavy}{توضیح} \\\\",
      "مورد ۱ & مقدار ۱ & توضیح کوتاه \\\\",
      "\\end{tabularx}",
      "\\begin{latin}",
      "\\begin{tabular}{|c|c|}",
      "ستون ۱ & Col 2 \\\\",
      "\\end{tabular}",
      "\\end{latin}",
      "\\end{document}",
    ].join("\n");

    const infos = analyzeDocumentLines(doc);
    // tabularx header/Persian rows should be RTL
    expect(infos[3]).toMatchObject({ zone: "ltr-env", dir: "ltr", envName: "tabularx" });
    expect(infos[5]).toMatchObject({ zone: "ltr-env", dir: "rtl", envName: "tabularx" });
    expect(infos[6]).toMatchObject({ zone: "ltr-env", dir: "rtl", envName: "tabularx" });
    // inside \begin{latin}, table stays strictly LTR even with Persian characters
    expect(infos[10]).toMatchObject({ zone: "ltr-env", dir: "ltr", envName: "tabular" });
  });

  it("strips inline % comments (respecting \\%) before scanning environments and math delimiters", () => {
    const doc = [
      "\\begin{document}",
      "متن فارسی عادی % \\begin{latin} یا \\[",
      "این خط باید همچنان فارسی باشد.",
      "درصد ۵۰\\% مقدار و نه کامنت",
      "\\end{document}",
    ].join("\n");

    const infos = analyzeDocumentLines(doc);
    expect(infos[1]).toMatchObject({ zone: "prose", dir: "rtl" });
    expect(infos[2]).toMatchObject({ zone: "prose", dir: "rtl" });
    expect(infos[3]).toMatchObject({ zone: "prose", dir: "rtl" });
  });
});
