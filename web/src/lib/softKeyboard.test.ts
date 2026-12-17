import { describe, expect, test } from "bun:test";
import {
  TEXT_INPUT_SENTINEL,
  attachSoftKeyboard,
  resetTextInput,
} from "./softKeyboard";

class FakeInputEvent {
  type: string;
  inputType = "";
  data: string | null = null;
  isComposing = false;
  prevented = false;

  constructor(type: string, init: Partial<FakeInputEvent> = {}) {
    this.type = type;
    Object.assign(this, init);
  }

  preventDefault() {
    this.prevented = true;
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
  test("backspace works while the hidden input holds the sentinel", () => {
    const { fake, keys, texts } = setup();
    const event = fake.dispatch("beforeinput", {
      inputType: "deleteContentBackward",
    });
    expect(event.prevented).toBe(true);
    expect(keys).toEqual([8]);
    expect(texts).toEqual([]);
    expect(fake.value).toBe(TEXT_INPUT_SENTINEL);
    expect(fake.selectionStart).toBe(1);
    expect(fake.selectionEnd).toBe(1);
  });

  test("typing and normal spaces are sent without the sentinel", () => {
    const { fake, texts } = setup();
    fake.dispatch("beforeinput", { inputType: "insertText", data: "a" });
    fake.dispatch("beforeinput", { inputType: "insertText", data: " " });
    fake.dispatch("beforeinput", { inputType: "insertText", data: "b" });
    expect(texts).toEqual(["a", " ", "b"]);
    expect(fake.value).toBe(TEXT_INPUT_SENTINEL);
  });

  test("fallback input deletion sends one backspace", () => {
    const { fake, keys } = setup();
    fake.value = "";
    fake.dispatch("input", { inputType: "deleteContentBackward" });
    expect(keys).toEqual([8]);
    expect(fake.value).toBe(TEXT_INPUT_SENTINEL);

    // Browsers may fire input after a handled beforeinput; do not delete twice.
    fake.value = "";
    fake.dispatch("input", { inputType: "deleteContentBackward" });
    expect(keys).toEqual([8]);
  });

  test("fallback typing and paste are sent without the sentinel", () => {
    const { fake, keys, texts } = setup();
    fake.value = `${TEXT_INPUT_SENTINEL}hi`;
    fake.dispatch("input");
    fake.value = `${TEXT_INPUT_SENTINEL}line 1\nline 2`;
    fake.dispatch("input", { inputType: "insertFromPaste" });
    expect(texts).toEqual(["hi", "line 1\nline 2"]);
    expect(keys).toEqual([]);
    expect(fake.value).toBe(TEXT_INPUT_SENTINEL);
  });

  test("an empty non-delete input event does not send backspace", () => {
    const { fake, keys, texts } = setup();
    fake.value = "";
    fake.dispatch("input", { inputType: "insertReplacementText" });
    expect(keys).toEqual([]);
    expect(texts).toEqual([]);
    expect(fake.value).toBe(TEXT_INPUT_SENTINEL);
  });

  test("forward delete, enter, and word delete map to the right keys", () => {
    const { fake, keys } = setup();
    fake.dispatch("beforeinput", { inputType: "deleteContentForward" });
    fake.dispatch("beforeinput", { inputType: "insertLineBreak" });
    fake.dispatch("beforeinput", { inputType: "deleteWordBackward" });
    expect(keys).toEqual([46, 13, 8]);
    expect(fake.value).toBe(TEXT_INPUT_SENTINEL);
  });

  test("composition text is sent once without the sentinel", () => {
    const { fake, texts } = setup();
    fake.value = `${TEXT_INPUT_SENTINEL}é`;
    fake.dispatch("input", { isComposing: true });
    expect(texts).toEqual([]);
    expect(fake.value).toBe(`${TEXT_INPUT_SENTINEL}é`);
    fake.dispatch("compositionend");
    expect(texts).toEqual(["é"]);
    expect(fake.value).toBe(TEXT_INPUT_SENTINEL);
  });

  test("nothing is sent before the session is live", () => {
    const { fake, keys, texts, setLive, detach } = setup();
    setLive(false);
    fake.dispatch("beforeinput", { inputType: "deleteContentBackward" });
    fake.value = "";
    fake.dispatch("input");
    expect(keys).toEqual([]);
    expect(texts).toEqual([]);
    expect(fake.value).toBe(TEXT_INPUT_SENTINEL);

    setLive(true);
    detach();
    fake.dispatch("beforeinput", { inputType: "deleteContentBackward" });
    expect(keys).toEqual([]);
  });
});
