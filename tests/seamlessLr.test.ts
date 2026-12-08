import { EditorState, TransactionSpec } from "@codemirror/state";
import { describe, expect, it } from "vitest";
import { lineBidiStateField } from "../src/editor/bidi";
import {
  autoLrFacet,
  handleLrBackspace,
  handleLrDelete,
  seamlessLrTransactionFilter,
} from "../src/editor/seamlessLr";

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

  it("does NOT auto-delete empty \\lr{} inserted via toolbar EN button (userEvent: input)", () => {
    const init = "متن ";
    const st = makeState(init, init.length);
    const tr = st.update({
      changes: { from: init.length, to: init.length, insert: "\\lr{}" },
      selection: { anchor: init.length + 4 },
      userEvent: "input",
    });
    expect(tr.state.doc.toString()).toBe("متن \\lr{}");
    expect(tr.state.selection.main.head).toBe(init.length + 4);
  });

  it("inserts Persian typed at start of \\lr{...} BEFORE \\lr{", () => {
    const doc = "در \\lr{Packet} است";
    // innerFrom of \lr{Packet} is index 7 (right before 'P')
    let st = makeState(doc, 7);
    st = typeChars(st, "س");
    expect(st.doc.toString()).toBe("در س\\lr{Packet} است");
    expect(st.selection.main.head).toBe(4);
  });

  it("merges Latin typed right after \\lr{foo} inside existing span instead of fragmenting", () => {
    const doc = "متن \\lr{foo} ادامه";
    // span.to is index 12 (right after '}')
    let st = makeState(doc, 12);
    st = typeChars(st, "bar");
    expect(st.doc.toString()).toBe("متن \\lr{foobar} ادامه");
  });

  it("replaces whitespace-only \\lr{  } completely when exiting on Persian", () => {
    const doc = "متن \\lr{  }";
    // cursor at innerTo (index 10, right before '}')
    let st = makeState(doc, 10);
    st = typeChars(st, "سلام");
    expect(st.doc.toString()).toBe("متن   سلام");
  });

  it("handles Backspace & Delete cleanly at \\lr{} boundaries with zero orphaned braces", () => {
    const runKey = (
      state: EditorState,
      handler: typeof handleLrBackspace
    ): { handled: boolean; state: EditorState } => {
      let cur = state;
      const handled = handler({
        get state() {
          return cur;
        },
        dispatch(...specs: readonly TransactionSpec[]) {
          cur = cur.update(...specs).state;
        },
      });
      return { handled, state: cur };
    };

    // 1. Backspace right after hidden `}` deletes last char inside \lr{ab}
    let res = runKey(makeState("متن \\lr{ab} پایان", 11), handleLrBackspace);
    expect(res.handled).toBe(true);
    expect(res.state.doc.toString()).toBe("متن \\lr{a} پایان");

    // 2. Backspace right after hidden `}` on 1-char \lr{a} removes entire \lr{a}
    res = runKey(makeState("متن \\lr{a} پایان", 10), handleLrBackspace);
    expect(res.handled).toBe(true);
    expect(res.state.doc.toString()).toBe("متن  پایان");

    // 3. Backspace right after hidden `\lr{` deletes char immediately before \lr{
    res = runKey(makeState("متن \\lr{ab} پایان", 8), handleLrBackspace);
    expect(res.handled).toBe(true);
    expect(res.state.doc.toString()).toBe("متن\\lr{ab} پایان");

    // 4. Backspace at start of line 2 right after `\lr{` joins lines cleanly without orphaned `}`
    res = runKey(makeState("سلام\n\\lr{ab}", 9), handleLrBackspace);
    expect(res.handled).toBe(true);
    expect(res.state.doc.toString()).toBe("سلام\\lr{ab}");

    // 5. Delete right before hidden `\lr{` deletes first char inside \lr{ab}
    res = runKey(makeState("متن \\lr{ab} پایان", 4), handleLrDelete);
    expect(res.handled).toBe(true);
    expect(res.state.doc.toString()).toBe("متن \\lr{b} پایان");

    // 6. Delete right before hidden `\lr{` on 1-char \lr{a} removes entire \lr{a}
    res = runKey(makeState("متن \\lr{a} پایان", 4), handleLrDelete);
    expect(res.handled).toBe(true);
    expect(res.state.doc.toString()).toBe("متن  پایان");

    // 7. Delete right before hidden `}` deletes char immediately after `}`
    res = runKey(makeState("متن \\lr{ab} پایان", 10), handleLrDelete);
    expect(res.handled).toBe(true);
    expect(res.state.doc.toString()).toBe("متن \\lr{ab}پایان");

    // 8. Delete at end of line 1 right before `}` joins next line cleanly without orphaned `\lr{`
    res = runKey(makeState("\\lr{ab}\nسلام", 6), handleLrDelete);
    expect(res.handled).toBe(true);
    expect(res.state.doc.toString()).toBe("\\lr{ab}سلام");
  });
});
