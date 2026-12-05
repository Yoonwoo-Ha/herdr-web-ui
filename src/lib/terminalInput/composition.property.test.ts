import { expect, test } from "bun:test";
import { fc } from "../../../shared/property.test-helpers.ts";
import { CompositionHelper } from "./composition.ts";
import { dispatch, fixture } from "./testDom.test.ts";

const MAC = { platform: "MacIntel", userAgent: "Mozilla/5.0 (Macintosh) AppleWebKit/537.36 Chrome/158.0.0.0 Safari/537.36" };
const word = fc.string({ unit: fc.constantFrom("a", "b", "c", "e", "w"), minLength: 1, maxLength: 10 });

test("a punctuation key sends the characters delivered by the input method, in order and once each (#5124)", () => {
  const punctuation = fc.constantFrom(
    { key: '"', keyCode: 222, shiftKey: true, text: "”" },
    { key: ",", keyCode: 188, shiftKey: false, text: "，" },
    { key: ".", keyCode: 190, shiftKey: false, text: "。" },
  );
  fc.assert(fc.property(fc.array(punctuation, { minLength: 1, maxLength: 8 }), (keys) => {
    const { term, sent } = fixture({ platform: MAC });
    try {
      const { textarea } = term;
      for (const { text, ...key } of keys) {
        if (!dispatch(textarea, "keydown", key).defaultPrevented
          && !dispatch(textarea, "keypress", { ...key, charCode: text.charCodeAt(0) }).defaultPrevented) {
          dispatch(textarea, "beforeinput", { inputType: "insertText", data: text });
          textarea.value += text;
          textarea.selectionStart = textarea.selectionEnd = textarea.value.length;
          dispatch(textarea, "input", { inputType: "insertText", data: text });
        }
        dispatch(textarea, "keyup", key);
      }
      expect(sent).toEqual(keys.map(({ text }) => text));
    } finally { term.dispose(); }
  }));
});

test("a caret moved inside an insertion emits one left arrow per crossed code point and no duplicate moves (#5133)", () => {
  const tail = fc.array(fc.constantFrom("）", "」", "😀"), { minLength: 1, maxLength: 5 });
  fc.assert(fc.property(word, tail, fc.boolean(), (head, closing, application) => {
    const { term, modes, sent } = fixture({ platform: MAC });
    try {
      modes.applicationCursorKeys = application;
      const { textarea } = term;
      const data = head + closing.join("");
      dispatch(textarea, "beforeinput", { inputType: "insertText", data });
      textarea.value = data;
      textarea.selectionStart = textarea.selectionEnd = data.length;
      dispatch(textarea, "input", { inputType: "insertText", data });
      textarea.selectionStart = textarea.selectionEnd = head.length;
      dispatch(textarea, "selectionchange");
      dispatch(textarea, "selectionchange");
      const left = application ? "\x1bOD" : "\x1b[D";
      expect(sent).toEqual([data, ...closing.map(() => left)]);
    } finally { term.dispose(); }
  }));
});

test("an Android suggestion replacing an already-sent word does not send a fragment of the replacement (#5111)", () => {
  fc.assert(fc.property(word, word, (alreadySent, extra) => {
    const { term, host, platform, sent, view, echo } = fixture();
    try {
      const textarea = host.screen.ownerDocument.createElement("textarea");
      const helper = new CompositionHelper(textarea, view, echo, host, platform, (data) => sent.push(data), () => false);
      textarea.addEventListener("beforeinput", (event) => helper.beforeinput(event));
      textarea.value = alreadySent;
      textarea.selectionStart = 0;
      textarea.selectionEnd = alreadySent.length;
      helper.compositionstart(true);
      const data = `z${alreadySent}${extra}`;
      dispatch(textarea, "beforeinput", { inputType: "insertCompositionText", isComposing: true, data });
      textarea.value = data;
      textarea.selectionStart = textarea.selectionEnd = data.length;
      helper.commitNow();
      expect(sent).toEqual([]);
    } finally { term.dispose(); }
  }));
});
