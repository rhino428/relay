// Phone keyboards often do not send a backspace event when the hidden input is
// empty. Keep one invisible non-breaking space in it so there is always a
// character to delete, then send the real key or text to the PC.

export const TEXT_INPUT_SENTINEL = "\u00a0";

export function resetTextInput(input: HTMLInputElement | null): void {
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
  return value.split(TEXT_INPUT_SENTINEL).join("");
}

type SoftKeyboardOptions = {
  isLive: () => boolean;
  sendKeyTap: (vk: number) => void;
  sendRemoteText: (text: string) => void;
};

export function attachSoftKeyboard(
  input: HTMLInputElement,
  { isLive, sendKeyTap, sendRemoteText }: SoftKeyboardOptions,
): () => void {
  let lastHandledDeleteAt = -Infinity;

  const rememberDelete = () => {
    lastHandledDeleteAt = performance.now();
  };

  const handleBeforeInput = (event: Event) => {
    if (!isLive()) return;
    const inputEvent = event as InputEvent;
    const inputType = inputEvent.inputType;
    const isInsert =
      inputType === "insertText" ||
      inputType === "insertReplacementText" ||
      inputType === "insertFromPaste" ||
      inputType === "insertFromDrop";
    const isLineBreak =
      inputType === "insertLineBreak" || inputType === "insertParagraph";
    const isDeleteForward =
      inputType === "deleteContentForward" ||
      inputType === "deleteWordForward" ||
      inputType === "deleteSoftLineForward";
    const isDeleteBackward =
      inputType === "deleteContentBackward" ||
      inputType === "deleteWordBackward" ||
      inputType === "deleteSoftLineBackward" ||
      inputType === "deleteHardLineBackward";

    if (isInsert) {
      event.preventDefault();
      if (inputEvent.data) sendRemoteText(inputEvent.data);
      resetTextInput(input);
    } else if (isLineBreak) {
      event.preventDefault();
      sendKeyTap(13);
      resetTextInput(input);
    } else if (isDeleteForward) {
      event.preventDefault();
      rememberDelete();
      sendKeyTap(46);
      resetTextInput(input);
    } else if (isDeleteBackward) {
      event.preventDefault();
      rememberDelete();
      sendKeyTap(8);
      resetTextInput(input);
    } else if (
      inputType === "historyUndo" ||
      inputType === "historyRedo" ||
      inputType === "deleteByCut" ||
      inputType === "deleteByDrag"
    ) {
      event.preventDefault();
      resetTextInput(input);
    }
  };

  const handleInput = (event: Event) => {
    const inputEvent = event as InputEvent;
    if (inputEvent.isComposing) return;
    const rawValue = input.value;
    resetTextInput(input);
    if (!isLive()) return;
    if (rawValue === "") {
      const inputType = inputEvent.inputType || "";
      const isDeleteForward =
        inputType === "deleteContentForward" ||
        inputType === "deleteWordForward" ||
        inputType === "deleteSoftLineForward";
      const isDeleteBackward =
        inputType === "deleteContentBackward" ||
        inputType === "deleteWordBackward" ||
        inputType === "deleteSoftLineBackward" ||
        inputType === "deleteHardLineBackward";
      // Some older browsers delete without a cancelable beforeinput and send
      // an input event with no inputType.
      const isUnknownDelete = !inputType;
      const recentlyHandled =
        performance.now() - lastHandledDeleteAt <= 60;
      if (isDeleteForward && !recentlyHandled) {
        rememberDelete();
        sendKeyTap(46);
      } else if (
        (isDeleteBackward || isUnknownDelete) &&
        !recentlyHandled
      ) {
        rememberDelete();
        sendKeyTap(8);
      }
      return;
    }
    if (rawValue === TEXT_INPUT_SENTINEL) return;
    const value = withoutTextInputSentinel(rawValue);
    if (value) sendRemoteText(value);
  };

  const handleCompositionEnd = () => {
    const value = withoutTextInputSentinel(input.value);
    resetTextInput(input);
    if (isLive() && value) sendRemoteText(value);
  };

  input.addEventListener("beforeinput", handleBeforeInput);
  input.addEventListener("input", handleInput);
  input.addEventListener("compositionend", handleCompositionEnd);
  return () => {
    input.removeEventListener("beforeinput", handleBeforeInput);
    input.removeEventListener("input", handleInput);
    input.removeEventListener("compositionend", handleCompositionEnd);
  };
}
