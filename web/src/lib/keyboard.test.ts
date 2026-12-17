import { describe, expect, test } from "bun:test";
import {
  isEditableTarget,
  isRemoteKeyboardTarget,
  virtualKey,
} from "./keyboard";

describe("browser keyboard mapping", () => {
  test("letters, digits, and punctuation map to Windows virtual keys", () => {
    expect(virtualKey({ code: "KeyA", key: "a" })).toBe(65);
    expect(virtualKey({ code: "KeyZ", key: "z" })).toBe(90);
    expect(virtualKey({ code: "Digit0", key: "0" })).toBe(48);
    expect(virtualKey({ code: "Digit9", key: "9" })).toBe(57);
    expect(virtualKey({ code: "Space", key: " " })).toBe(32);
    expect(virtualKey({ code: "Slash", key: "/" })).toBe(191);
    expect(virtualKey({ code: "Backquote", key: "`" })).toBe(192);
  });

  test("arrows, controls, function keys, and numpad map correctly", () => {
    expect(virtualKey({ code: "ArrowLeft", key: "ArrowLeft" })).toBe(37);
    expect(virtualKey({ code: "ArrowUp", key: "ArrowUp" })).toBe(38);
    expect(virtualKey({ code: "ArrowRight", key: "ArrowRight" })).toBe(39);
    expect(virtualKey({ code: "ArrowDown", key: "ArrowDown" })).toBe(40);
    expect(virtualKey({ code: "Delete", key: "Delete" })).toBe(46);
    expect(virtualKey({ code: "Enter", key: "Enter" })).toBe(13);
    expect(virtualKey({ code: "NumpadEnter", key: "Enter" })).toBe(13);
    expect(virtualKey({ code: "ShiftLeft", key: "Shift" })).toBe(16);
    expect(virtualKey({ code: "ControlRight", key: "Control" })).toBe(17);
    expect(virtualKey({ code: "F5", key: "F5" })).toBe(116);
    expect(virtualKey({ code: "Numpad7", key: "7" })).toBe(103);
  });

  test("key and keyCode are fallbacks when code is missing", () => {
    expect(virtualKey({ key: "a" })).toBe(65);
    expect(virtualKey({ key: "?" })).toBe(0);
    expect(virtualKey({ key: "Enter" })).toBe(13);
    expect(virtualKey({ key: "?", keyCode: 191 })).toBe(191);
  });

  test("text fields are left alone, but the remote screen still gets keys", () => {
    const target = (value: object) => value as unknown as EventTarget;
    const hiddenInput = { tagName: "INPUT" } as unknown as HTMLInputElement;
    const layoutName = target({ tagName: "INPUT" });
    const profileSelect = target({ tagName: "SELECT" });
    const editor = target({ tagName: "DIV", isContentEditable: true });
    const stage = target({ tagName: "BUTTON" });

    expect(isEditableTarget(layoutName, hiddenInput)).toBe(true);
    expect(isEditableTarget(profileSelect, hiddenInput)).toBe(true);
    expect(isEditableTarget(editor, hiddenInput)).toBe(true);
    expect(isEditableTarget(hiddenInput, hiddenInput)).toBe(false);
    expect(isEditableTarget(stage, hiddenInput)).toBe(false);
    expect(isRemoteKeyboardTarget(stage, hiddenInput)).toBe(true);
    expect(isRemoteKeyboardTarget(layoutName, hiddenInput)).toBe(false);
  });
});
