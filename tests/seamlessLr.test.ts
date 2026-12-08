import { EditorState } from "@codemirror/state";
import { describe, expect, it } from "vitest";
import { lineBidiStateField } from "../src/editor/bidi";
import { autoLrFacet, seamlessLrTransactionFilter } from "../src/editor/seamlessLr";

function makeState(doc: string, cursorPos: number, autoLr = true): EditorState {
  return EditorState.create({
    doc,
    selection: { anchor: cursorPos },
    extensions: [lineBidiStateField, autoLrFacet.of(autoLr), seamlessLrTransactionFilter],
  });
}

function typeChars(state: EditorState, chars: string): EditorState {
  let cur = state;
  for (const ch of chars) {
    const pos = cur.selection.main.head;
    const tr = cur.update({
      changes: { from: pos, to: pos, insert: ch },
      selection: { anchor: pos + ch.length },
      userEvent: "input.type",
    });
    cur = tr.state;
  }
  return cur;
}

describe("Seamless \\lr{} bilingual typing", () => {
  it("auto-wraps typed English inside Persian prose and exits cleanly on Persian", () => {
    const init = "در ";
    let st = makeState(init, init.length);
    st = typeChars(st, "Packet Tracer ");
    expect(st.doc.toString()).toBe("در \\lr{Packet Tracer }");

    // Switching back to Persian moves trailing space outside `}` cleanly
    st = typeChars(st, "را");
    expect(st.doc.toString()).toBe("در \\lr{Packet Tracer} را");
  });

  it("keeps parentheses outside \\lr{} matching persian-latex-report rules", () => {
    const init = "صف ";
    let st = makeState(init, init.length);
    st = typeChars(st, "(FIFO)");
    expect(st.doc.toString()).toBe("صف (\\lr{FIFO})");
  });

  it("removes empty \\lr{} when deleting the last inner character", () => {
    const doc = "متن \\lr{a} ادامه";
    // Cursor right after 'a' (index 9)
    const st = makeState(doc, 9);
    const tr = st.update({
      changes: { from: 8, to: 9, insert: "" },
      selection: { anchor: 8 },
      userEvent: "delete.backward",
    });
    expect(tr.state.doc.toString()).toBe("متن  ادامه");
  });

  it("does NOT wrap inside inline math, LaTeX commands, or latin environments", () => {
    // Inline math
    let st = makeState("مقدار $$ است", 7);
    st = typeChars(st, "x");
    expect(st.doc.toString()).toBe("مقدار $x$ است");

    // Typing a LaTeX command
    let st2 = makeState("متن \\", 5);
    st2 = typeChars(st2, "ref");
    expect(st2.doc.toString()).toBe("متن \\ref");

    // Inside latin environment
    const latinDoc = "\\begin{document}\n\\begin{latin}\n\n\\end{latin}\n\\end{document}";
    const insertAt = latinDoc.indexOf("\n\n") + 1;
    let st3 = makeState(latinDoc, insertAt);
    st3 = typeChars(st3, "Hello");
    expect(st3.doc.toString()).toContain("\\begin{latin}\nHello\n\\end{latin}");
  });
});
