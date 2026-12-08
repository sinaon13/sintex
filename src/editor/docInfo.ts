import { findBalancedBrace } from "./bidi";

export interface DocInfoField {
  key: string;
  label: string;
  value: string;
  valueFrom: number;
  valueTo: number;
  rtl: boolean;
}

const KNOWN_FIELDS: Array<{ key: string; label: string; rtl: boolean }> = [
  { key: "CourseName", label: "نام درس", rtl: true },
  { key: "ProjectTitle", label: "عنوان گزارش / تمرین", rtl: true },
  { key: "ShortProjectTitle", label: "عنوان کوتاه (سربرگ)", rtl: true },
  { key: "AssignmentType", label: "نوع سند", rtl: true },
  { key: "ReportAuthor", label: "دانشجو", rtl: true },
  { key: "StudentID", label: "شماره دانشجویی", rtl: false },
  { key: "InstructorName", label: "استاد درس", rtl: true },
  { key: "AcademicTerm", label: "نیم‌سال تحصیلی", rtl: true },
  { key: "UniversityName", label: "دانشگاه", rtl: true },
  { key: "DepartmentName", label: "دانشکده", rtl: true },
  { key: "ReportDate", label: "تاریخ", rtl: true },
];

/**
 * Extract template `\newcommand{\Key}{Value}` fields from the preamble of a LaTeX document.
 */
export function extractDocInfo(docText: string): DocInfoField[] {
  const beginDocIdx = docText.indexOf("\\begin{document}");
  const preamble = beginDocIdx === -1 ? docText : docText.slice(0, beginDocIdx);
  const fields: DocInfoField[] = [];

  for (const spec of KNOWN_FIELDS) {
    const re = new RegExp(
      `\\\\(?:new|renew)command\\{\\\\${spec.key}\\}\\{`,
      "m"
    );
    const match = re.exec(preamble);
    if (!match) continue;

    const openBrace = match.index + match[0].length - 1;
    const closeBrace = findBalancedBrace(preamble, openBrace);
    if (closeBrace === -1) continue;

    fields.push({
      key: spec.key,
      label: spec.label,
      value: preamble.slice(openBrace + 1, closeBrace),
      valueFrom: openBrace + 1,
      valueTo: closeBrace,
      rtl: spec.rtl,
    });
  }

  return fields;
}

/**
 * Extract `\graphicspath{{dir1/}{dir2/}}` directories from the preamble so
 * inline Rich-mode image previews resolve paths the same way XeLaTeX does.
 */
export function extractGraphicsPaths(docText: string): string[] {
  const m = docText.match(/\\graphicspath\{((?:\{[^{}]*\})+)\}/);
  if (!m) return [];
  return [...m[1].matchAll(/\{([^{}]+)\}/g)].map((x) => x[1].trim());
}
