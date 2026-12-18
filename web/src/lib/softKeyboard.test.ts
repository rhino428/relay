import { describe, expect, test } from "bun:test";
import {
  TEXT_INPUT_SENTINEL,
  attachSoftKeyboard,
  diffTextInput,
  resetTextInput,
} from "./softKeyboard";

class FakeInputEvent {
  type: string;
  inputType = "";
  data: string | null = null;
  isComposing = false;
  key = "";
  cancelable = true;
  prevented = false;
  propagationStopped = false;

  constructor(type: string, init: Partial<FakeInputEvent> = {}) {
    this.type = type;
    Object.assign(this, init);
  }

  preventDefault() {
    this.prevented = true;
  }

  stopPropagation() {
    this.propagationStopped = true;
  }
}

class FakeInput {
  value = "";
  selectionStart = 0;
  selectionEnd = 0;
  listeners = new Map<
    string,
    Set<(event: FakeInputEvent) => void>
  >();

  setSelectionRange(start: number, end: number) {
    this.selectionStart = start;
    this.selectionEnd = end;
  }

  addEventListener(type: string, listener: (event: FakeInputEvent) => void) {
    const set = this.listeners.get(type) ?? new Set();
    set.add(listener);
    this.listeners.set(type, set);
  }

  removeEventListener(
    type: string,
    listener: (event: FakeInputEvent) => void,
  ) {
    this.listeners.get(type)?.delete(listener);
  }

  dispatch(type: string, init: Partial<FakeInputEvent> = {}) {
    const event = new FakeInputEvent(type, init);
    for (const listener of Array.from(this.listeners.get(type) ?? [])) {
      listener(event);
    }
    return event;
  }
}

function setup() {
  const fake = new FakeInput();
  const input = fake as unknown as HTMLInputElement;
  const keys: number[] = [];
  const texts: string[] = [];
  let live = true;
  const detach = attachSoftKeyboard(input, {
    isLive: () => live,
    sendKeyTap: (vk) => keys.push(vk),
    sendRemoteText: (text) => texts.push(text),
  });
  resetTextInput(input);
  return {
    fake,
    keys,
    texts,
    detach,
    setLive(value: boolean) {
      live = value;
    },
  };
}

describe("mobile soft keyboard", () => {
  test("starts with the sentinel and caret at the end", () => {
    const { fake } = setup();
    expect(fake.value).toBe(TEXT_INPUT_SENTINEL);
    expect(fake.selectionStart).toBe(TEXT_INPUT_SENTINEL.length);
    expect(fake.selectionEnd).toBe(TEXT_INPUT_SENTINEL.length);
  });

  test("typing sends only new text and keeps the field state", () => {
    const { fake, keys, texts } = setup();
    fake.value = TEXT_INPUT_SENTINEL + "a";
    fake.dispatch("input", { inputType: "insertText", data: "a" });
    fake.value += "b";
    fake.dispatch("input", { inputType: "insertText", data: "b" });
    fake.value += " ";
    fake.dispatch("input", { inputType: "insertText", data: " " });
    expect(texts).toEqual(["a", "b", " "]);
    expect(keys).toEqual([]);
    expect(fake.value).toBe(TEXT_INPUT_SENTINEL + "ab ");
  });

  test("Backspace at the sentinel sends one key every time, even when held", () => {
    const { fake, keys, texts } = setup();
    for (let count = 0; count < 4; count += 1) {
      fake.value = TEXT_INPUT_SENTINEL.slice(0, -1);
      fake.dispatch("input", { inputType: "deleteContentBackward" });
      expect(fake.value).toBe(TEXT_INPUT_SENTINEL);
    }
    expect(keys).toEqual([8, 8, 8, 8]);
    expect(texts).toEqual([]);
  });

  test("Backspace deletes typed text one character at a time", () => {
    const { fake, keys, texts } = setup();
    fake.value = TEXT_INPUT_SENTINEL + "hey";
    fake.dispatch("input", { inputType: "insertText", data: "hey" });
    fake.value = TEXT_INPUT_SENTINEL + "he";
    fake.dispatch("input", { inputType: "deleteContentBackward" });
    fake.value = TEXT_INPUT_SENTINEL + "h";
    fake.dispatch("input", { inputType: "deleteContentBackward" });
    expect(keys).toEqual([8, 8]);
    expect(texts).toEqual(["hey"]);
    expect(fake.value).toBe(TEXT_INPUT_SENTINEL + "h");
  });

  test("Backspace past typed text sends one key and refills the sentinel", () => {
    const { fake, keys, texts } = setup();
    fake.value = TEXT_INPUT_SENTINEL + "a";
    fake.dispatch("input", { inputType: "insertText", data: "a" });
    fake.value = TEXT_INPUT_SENTINEL;
    fake.dispatch("input", { inputType: "deleteContentBackward" });
    fake.value = TEXT_INPUT_SENTINEL.slice(0, -1);
    fake.dispatch("input", { inputType: "deleteContentBackward" });
    expect(keys).toEqual([8, 8]);
    expect(texts).toEqual(["a"]);
    expect(fake.value).toBe(TEXT_INPUT_SENTINEL);
  });

  test("Android Gboard delete is not cancelled and sends one key from input", () => {
    const { fake, keys } = setup();
    const before = fake.dispatch("beforeinput", {
      inputType: "deleteContentBackward",
    });
    expect(before.prevented).toBe(false);
    expect(keys).toEqual([]);
    fake.value = TEXT_INPUT_SENTINEL.slice(0, -1);
    fake.dispatch("input", { inputType: "deleteContentBackward" });
    expect(keys).toEqual([8]);
    expect(fake.value).toBe(TEXT_INPUT_SENTINEL);
  });

  test("word delete and autocorrect send the right number of keys", () => {
    const { fake, keys, texts } = setup();
    fake.value = TEXT_INPUT_SENTINEL + "teh";
    fake.dispatch("input", { inputType: "insertText", data: "teh" });
    fake.value = TEXT_INPUT_SENTINEL + "the ";
    fake.dispatch("input", {
      inputType: "insertReplacementText",
      data: "the ",
    });
    expect(keys).toEqual([8, 8]);
    expect(texts).toEqual(["teh", "he "]);

    fake.value = TEXT_INPUT_SENTINEL;
    fake.dispatch("input", { inputType: "deleteWordBackward" });
    expect(keys).toEqual([8, 8, 8, 8, 8, 8]);
    expect(texts).toEqual(["teh", "he "]);
  });

  test("word delete does not count the hidden sentinel as extra deletes", () => {
    const { fake, keys, texts } = setup();
    fake.value = TEXT_INPUT_SENTINEL + "hello";
    fake.dispatch("input", { inputType: "insertText", data: "hello" });
    fake.value = TEXT_INPUT_SENTINEL.slice(0, -1);
    fake.dispatch("input", { inputType: "deleteWordBackward" });
    expect(keys).toEqual([8, 8, 8, 8, 8]);
    expect(texts).toEqual(["hello"]);
    expect(fake.value).toBe(TEXT_INPUT_SENTINEL);
  });

  test("clearing the whole sentinel still sends one Backspace", () => {
    const { fake, keys } = setup();
    fake.value = "";
    fake.dispatch("input", { inputType: "deleteContentBackward" });
    expect(keys).toEqual([8]);
    expect(fake.value).toBe(TEXT_INPUT_SENTINEL);
  });

  test("one emoji is one Backspace", () => {
    const { fake, keys, texts } = setup();
    fake.value = TEXT_INPUT_SENTINEL + "😀";
    fake.dispatch("input", { inputType: "insertText", data: "😀" });
    fake.value = TEXT_INPUT_SENTINEL;
    fake.dispatch("input", { inputType: "deleteContentBackward" });
    expect(keys).toEqual([8]);
    expect(texts).toEqual(["😀"]);
  });

  test("Enter works from keydown or beforeinput without a double send", () => {
    const first = setup();
    const keyEvent = first.fake.dispatch("keydown", {
      key: "Enter",
      cancelable: true,
    });
    expect(keyEvent.prevented).toBe(true);
    expect(keyEvent.propagationStopped).toBe(true);
    expect(first.keys).toEqual([13]);
    first.fake.dispatch("beforeinput", { inputType: "insertLineBreak" });
    expect(first.keys).toEqual([13]);
    expect(first.fake.value).toBe(TEXT_INPUT_SENTINEL);

    const second = setup();
    const before = second.fake.dispatch("beforeinput", {
      inputType: "insertLineBreak",
    });
    expect(before.prevented).toBe(true);
    expect(second.keys).toEqual([13]);
    expect(second.fake.value).toBe(TEXT_INPUT_SENTINEL);
  });

  test("forward delete and paste are handled when beforeinput allows it", () => {
    const { fake, keys, texts } = setup();
    const forward = fake.dispatch("beforeinput", {
      inputType: "deleteContentForward",
    });
    expect(forward.prevented).toBe(true);
    expect(keys).toEqual([46]);

    const paste = fake.dispatch("beforeinput", {
      inputType: "insertFromPaste",
      data: "line 1\nline 2",
    });
    expect(paste.prevented).toBe(true);
    expect(texts).toEqual(["line 1\nline 2"]);
    expect(fake.value).toBe(TEXT_INPUT_SENTINEL);
  });

  test("composition text is sent once without the sentinel", () => {
    const { fake, texts, keys } = setup();
    fake.value = TEXT_INPUT_SENTINEL + "é";
    fake.dispatch("input", { inputType: "insertCompositionText", isComposing: true });
    expect(texts).toEqual([]);
    expect(fake.value).toBe(TEXT_INPUT_SENTINEL + "é");
    fake.dispatch("compositionend");
    expect(texts).toEqual(["é"]);
    expect(keys).toEqual([]);
    expect(fake.value).toBe(TEXT_INPUT_SENTINEL + "é");

    fake.value = TEXT_INPUT_SENTINEL + "éa";
    fake.dispatch("input", { inputType: "insertText", data: "a" });
    expect(texts).toEqual(["é", "a"]);
  });

  test("focus resets the value and baseline", () => {
    const { fake, keys, texts } = setup();
    fake.value = TEXT_INPUT_SENTINEL + "old";
    fake.dispatch("input", { inputType: "insertText", data: "old" });
    fake.dispatch("focus");
    expect(fake.value).toBe(TEXT_INPUT_SENTINEL);
    fake.value = TEXT_INPUT_SENTINEL.slice(0, -1);
    fake.dispatch("input", { inputType: "deleteContentBackward" });
    expect(keys).toEqual([8]);
    expect(texts).toEqual(["old"]);
    expect(fake.value).toBe(TEXT_INPUT_SENTINEL);
  });

  test("nothing is sent before the session is live", () => {
    const { fake, keys, texts, setLive, detach } = setup();
    setLive(false);
    fake.value = TEXT_INPUT_SENTINEL.slice(0, -1);
    fake.dispatch("input", { inputType: "deleteContentBackward" });
    fake.dispatch("keydown", { key: "Enter" });
    expect(keys).toEqual([]);
    expect(texts).toEqual([]);
    expect(fake.value).toBe(TEXT_INPUT_SENTINEL);

    setLive(true);
    detach();
    fake.value = TEXT_INPUT_SENTINEL.slice(0, -1);
    fake.dispatch("input", { inputType: "deleteContentBackward" });
    expect(keys).toEqual([]);
  });

  test("diff counts graphemes for plain text", () => {
    expect(diffTextInput("ab", "a")).toEqual({ deleted: 1, inserted: "" });
    expect(diffTextInput("  abc", "  ax")).toEqual({
      deleted: 2,
      inserted: "x",
    });
    expect(diffTextInput("", "hi")).toEqual({ deleted: 0, inserted: "hi" });
  });
});
