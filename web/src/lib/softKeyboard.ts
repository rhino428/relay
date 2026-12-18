// Phone keyboards do not reliably send Backspace or key events. They edit a
// focused text input instead. Keep two spaces at the start of the hidden input
// as a sentinel, then compare every edit with the last value. That gives one
// Backspace for each deleted character and still works with autocorrect, IME
// text, dictation, and held Backspace on Android and iOS.

export const TEXT_INPUT_SENTINEL = "  ";
const MAX_TEXT_LENGTH = 256;
const ENTER_ECHO_MS = 80;

type SoftKeyboardInput = HTMLInputElement | HTMLTextAreaElement;

export function resetTextInput(input: SoftKeyboardInput | null): void {
  if (!input) return;
  input.value = TEXT_INPUT_SENTINEL;
  try {
    const end = input.value.length;
    input.setSelectionRange(end, end);
  } catch {
    // Some input states do not allow changing the selection.
  }
}

export function withoutTextInputSentinel(value: string): string {
  return value.startsWith(TEXT_INPUT_SENTINEL)
    ? value.slice(TEXT_INPUT_SENTINEL.length)
    : value;
}

type SegmenterLike = {
  segment(input: string): Iterable<{ index: number }>;
};

type SegmenterConstructor = new (
  locale?: string,
  options?: { granularity: "grapheme" },
) => SegmenterLike;

function graphemeBoundaries(text: string): Set<number> {
  const bounds = new Set<number>([text.length]);
  const Segmenter = (Intl as unknown as { Segmenter?: SegmenterConstructor })
    .Segmenter;
  if (typeof Segmenter === "function") {
    const segmenter = new Segmenter(undefined, { granularity: "grapheme" });
    for (const part of segmenter.segment(text)) bounds.add(part.index);
    return bounds;
  }
  let index = 0;
  for (const char of text) {
    bounds.add(index);
    index += char.length;
  }
  return bounds;
}

export function diffTextInput(
  baseline: string,
  value: string,
): { deleted: number; inserted: string } {
  let prefix = 0;
  const limit = Math.min(baseline.length, value.length);
  while (
    prefix < limit &&
    baseline.charCodeAt(prefix) === value.charCodeAt(prefix)
  ) {
    prefix += 1;
  }
  const oldBounds = graphemeBoundaries(baseline);
  const newBounds = graphemeBoundaries(value);
  while (prefix > 0 && !(oldBounds.has(prefix) && newBounds.has(prefix))) {
    prefix -= 1;
  }
  const deleted =
    Array.from(oldBounds).filter((position) => position >= prefix).length - 1;
  return { deleted, inserted: value.slice(prefix) };
}

type SoftKeyboardOptions = {
  isLive: () => boolean;
  sendKeyTap: (vk: number) => void;
  sendRemoteText: (text: string) => void;
};

export function attachSoftKeyboard(
  input: SoftKeyboardInput,
  { isLive, sendKeyTap, sendRemoteText }: SoftKeyboardOptions,
): () => void {
  let baseline = TEXT_INPUT_SENTINEL;
  let lastEnterAt = -Infinity;

  const reseed = () => {
    resetTextInput(input);
    baseline = TEXT_INPUT_SENTINEL;
  };

  const maybeReseed = (value: string) => {
    if (
      !value.startsWith(TEXT_INPUT_SENTINEL) ||
      value.includes("\n") ||
      (value.length > MAX_TEXT_LENGTH && /\s$/.test(value))
    ) {
      reseed();
    }
  };

  const commit = () => {
    const value = input.value;
    if (!isLive()) {
      reseed();
      return;
    }
    const baselineTyped = baseline.startsWith(TEXT_INPUT_SENTINEL)
      ? baseline.slice(TEXT_INPUT_SENTINEL.length)
      : baseline;
    // The sentinel is local only. If a delete reaches the sentinel, count only
    // deleted typed text; deleting from an empty field still sends one key.
    if (
      value !== TEXT_INPUT_SENTINEL &&
      TEXT_INPUT_SENTINEL.startsWith(value)
    ) {
      const { deleted } = diffTextInput(baselineTyped, "");
      if (deleted > 0) {
        for (let count = 0; count < deleted; count += 1) sendKeyTap(8);
      } else {
        sendKeyTap(8);
      }
      reseed();
      return;
    }
    const valueTyped = value.startsWith(TEXT_INPUT_SENTINEL)
      ? value.slice(TEXT_INPUT_SENTINEL.length)
      : value;
    const { deleted, inserted } = diffTextInput(baselineTyped, valueTyped);
    baseline = value;
    for (let count = 0; count < deleted; count += 1) sendKeyTap(8);
    if (inserted) sendRemoteText(inserted);
    maybeReseed(value);
  };

  const handleInput = (event: Event) => {
    if ((event as InputEvent).isComposing) return;
    commit();
  };

  const handleCompositionEnd = () => {
    commit();
  };

  const handleBeforeInput = (event: Event) => {
    if (!isLive()) return;
    const inputEvent = event as InputEvent;
    if (inputEvent.isComposing) return;
    const inputType = inputEvent.inputType;
    const isLineBreak =
      inputType === "insertLineBreak" || inputType === "insertParagraph";
    if (isLineBreak) {
      if (inputEvent.cancelable) event.preventDefault();
      const now = performance.now();
      if (now - lastEnterAt > ENTER_ECHO_MS) {
        lastEnterAt = now;
        sendKeyTap(13);
      }
      reseed();
      return;
    }
    if (
      inputType === "insertFromPaste" ||
      inputType === "insertFromDrop"
    ) {
      if (inputEvent.cancelable) {
        event.preventDefault();
        if (inputEvent.data) sendRemoteText(inputEvent.data);
        reseed();
      }
      return;
    }
    const isDeleteForward =
      inputType === "deleteContentForward" ||
      inputType === "deleteWordForward" ||
      inputType === "deleteSoftLineForward";
    if (isDeleteForward && inputEvent.cancelable) {
      event.preventDefault();
      sendKeyTap(46);
      reseed();
    }
  };

  const handleKeyDown = (event: Event) => {
    const keyboardEvent = event as KeyboardEvent;
    if (
      !isLive() ||
      keyboardEvent.isComposing ||
      keyboardEvent.key !== "Enter"
    ) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    lastEnterAt = performance.now();
    sendKeyTap(13);
    reseed();
  };

  const handleFocus = () => {
    lastEnterAt = -Infinity;
    reseed();
  };

  const handleBlur = () => {
    reseed();
  };

  reseed();
  input.addEventListener("beforeinput", handleBeforeInput);
  input.addEventListener("input", handleInput);
  input.addEventListener("compositionend", handleCompositionEnd);
  input.addEventListener("keydown", handleKeyDown);
  input.addEventListener("focus", handleFocus);
  input.addEventListener("blur", handleBlur);
  return () => {
    input.removeEventListener("beforeinput", handleBeforeInput);
    input.removeEventListener("input", handleInput);
    input.removeEventListener("compositionend", handleCompositionEnd);
    input.removeEventListener("keydown", handleKeyDown);
    input.removeEventListener("focus", handleFocus);
    input.removeEventListener("blur", handleBlur);
  };
}
