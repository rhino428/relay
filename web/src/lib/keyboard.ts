// Map browser keyboard events to Windows virtual-key codes. The host uses
// these codes so the PC keyboard layout handles shifted and accented keys.

export const SPECIAL_VK: Record<string, number> = {
  Backspace: 8,
  Tab: 9,
  Enter: 13,
  NumpadEnter: 13,
  ShiftLeft: 16,
  ShiftRight: 16,
  ControlLeft: 17,
  ControlRight: 17,
  AltLeft: 18,
  AltRight: 18,
  Pause: 19,
  CapsLock: 20,
  Escape: 27,
  Space: 32,
  PageUp: 33,
  PageDown: 34,
  End: 35,
  Home: 36,
  ArrowLeft: 37,
  ArrowUp: 38,
  ArrowRight: 39,
  ArrowDown: 40,
  PrintScreen: 44,
  Insert: 45,
  Delete: 46,
  MetaLeft: 91,
  MetaRight: 92,
  ContextMenu: 93,
  NumpadMultiply: 106,
  NumpadAdd: 107,
  NumpadSubtract: 109,
  NumpadDecimal: 110,
  NumpadDivide: 111,
  NumLock: 144,
  ScrollLock: 145,
  NumpadEqual: 187,
  Semicolon: 186,
  Equal: 187,
  Comma: 188,
  Minus: 189,
  Period: 190,
  Slash: 191,
  Backquote: 192,
  BracketLeft: 219,
  Backslash: 220,
  BracketRight: 221,
  Quote: 222,
  IntlBackslash: 226,
};

for (let digit = 0; digit <= 9; digit += 1) {
  SPECIAL_VK[`Numpad${digit}`] = 96 + digit;
}
for (let index = 1; index <= 12; index += 1) {
  SPECIAL_VK[`F${index}`] = 111 + index;
}

const KEY_VK: Record<string, number> = {
  " ": 32,
  Enter: 13,
  Tab: 9,
  Escape: 27,
  Backspace: 8,
  Delete: 46,
  ArrowLeft: 37,
  ArrowUp: 38,
  ArrowRight: 39,
  ArrowDown: 40,
  Home: 36,
  End: 35,
  PageUp: 33,
  PageDown: 34,
  Insert: 45,
  Shift: 16,
  Control: 17,
  Alt: 18,
  CapsLock: 20,
  Pause: 19,
  NumLock: 144,
  ScrollLock: 145,
  PrintScreen: 44,
  ContextMenu: 93,
  Meta: 91,
  ";": 186,
  "=": 187,
  ",": 188,
  "-": 189,
  ".": 190,
  "/": 191,
  "`": 192,
  "[": 219,
  "\\": 220,
  "]": 221,
  "'": 222,
};

export type KeyboardEventLike = {
  code?: string;
  key?: string;
  keyCode?: number;
};

export function virtualKey(event: KeyboardEventLike): number {
  const code = event.code ?? "";
  const special = SPECIAL_VK[code];
  if (special) return special;
  if (code.startsWith("Key") && code.length === 4) return code.charCodeAt(3);
  if (code.startsWith("Digit") && code.length === 6) return code.charCodeAt(5);
  if (code.startsWith("Numpad") && code.length === 7) {
    const digit = code.charCodeAt(6);
    if (digit >= 48 && digit <= 57) return 96 + (digit - 48);
  }

  const key = event.key ?? "";
  if (key.length === 1) {
    const upper = key.toUpperCase();
    const charCode = upper.charCodeAt(0);
    if (charCode >= 65 && charCode <= 90) return charCode;
    if (charCode >= 48 && charCode <= 57) return charCode;
    const fallback = KEY_VK[key] ?? KEY_VK[upper];
    if (fallback) return fallback;
  }
  const named = KEY_VK[key];
  if (named) return named;
  if (typeof event.keyCode === "number" && event.keyCode > 0) {
    return event.keyCode;
  }
  return 0;
}

export function isEditableTarget(
  target: EventTarget | null,
  hiddenInput?: HTMLInputElement | null,
): boolean {
  if (!target || target === hiddenInput) return false;
  const element = target as HTMLElement | null;
  const tag = element?.tagName?.toUpperCase?.();
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
  if (element?.isContentEditable) return true;
  return false;
}

export function isRemoteKeyboardTarget(
  target: EventTarget | null,
  hiddenInput?: HTMLInputElement | null,
): boolean {
  if (target === hiddenInput) return true;
  return !isEditableTarget(target, hiddenInput);
}
