export type GamepadMessage =
  | { t: "gp"; k: "b"; i: number; v: 0 | 1 }
  | { t: "gp"; k: "a"; i: 0 | 2; x: number; y: number }
  | { t: "gp"; k: "release" };

export type GamepadState = {
  connected: boolean;
  id: string;
  buttons: Record<number, boolean>;
  left: { x: number; y: number };
  right: { x: number; y: number };
};

export type GamepadInput = {
  id?: string;
  buttons: ReadonlyArray<{ pressed: boolean; value?: number }>;
  axes: readonly number[];
};

export const EMPTY_GAMEPAD_STATE: GamepadState = {
  connected: false,
  id: "",
  buttons: {},
  left: { x: 0, y: 0 },
  right: { x: 0, y: 0 },
};

// Standard browser gamepad mapping matches the Xbox layout used by the agent.
export const BUTTON_MAP: Record<number, number> = {
  0: 0, // A
  1: 1, // B
  2: 2, // X
  3: 3, // Y
  4: 4, // LB
  5: 5, // RB
  6: 6, // LT
  7: 7, // RT
  8: 8, // View
  9: 9, // Menu
  12: 12, // D-pad up
  13: 13, // D-pad down
  14: 14, // D-pad left
  15: 15, // D-pad right
};

const AXIS_DEADZONE = 0.16;
const STICK_EPSILON = 0.025;

function clampAxis(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(-1, Math.min(1, value));
}

export function shapeStick(xInput: number, yInput: number): { x: number; y: number } {
  let x = clampAxis(xInput);
  let y = clampAxis(yInput);
  const length = Math.hypot(x, y);
  if (length < AXIS_DEADZONE) return { x: 0, y: 0 };
  if (length > 1) {
    x /= length;
    y /= length;
  }
  return { x: Number(x.toFixed(2)), y: Number(y.toFixed(2)) };
}

export function readGamepad(pad: GamepadInput | null | undefined): GamepadState {
  if (!pad) return EMPTY_GAMEPAD_STATE;
  const buttons: Record<number, boolean> = {};
  for (const [browserIndex, targetIndex] of Object.entries(BUTTON_MAP)) {
    const button = pad.buttons[Number(browserIndex)];
    if (!button) {
      buttons[targetIndex] = false;
      continue;
    }
    const isTrigger = targetIndex === 6 || targetIndex === 7;
    buttons[targetIndex] = isTrigger
      ? Boolean(button.pressed) || (button.value ?? 0) > 0.5
      : Boolean(button.pressed);
  }
  const axes = pad.axes ?? [];
  return {
    connected: true,
    id: pad.id ?? "gamepad",
    buttons,
    left: shapeStick(axes[0] ?? 0, axes[1] ?? 0),
    right: shapeStick(axes[2] ?? 0, axes[3] ?? 0),
  };
}

export function diffGamepad(
  previous: GamepadState,
  next: GamepadState,
): { state: GamepadState; messages: GamepadMessage[] } {
  const messages: GamepadMessage[] = [];

  if (!next.connected) {
    if (previous.connected) messages.push({ t: "gp", k: "release" });
    return { state: EMPTY_GAMEPAD_STATE, messages };
  }

  if (!previous.connected) {
    messages.push({ t: "gp", k: "release" });
  }

  for (const targetIndex of Object.values(BUTTON_MAP)) {
    const pressed = Boolean(next.buttons[targetIndex]);
    const wasPressed = Boolean(previous.buttons[targetIndex]);
    if (pressed !== wasPressed) {
      messages.push({ t: "gp", k: "b", i: targetIndex, v: pressed ? 1 : 0 });
    }
  }

  for (const side of ["left", "right"] as const) {
    const from = previous[side];
    const to = next[side];
    if (
      Math.abs(from.x - to.x) >= STICK_EPSILON ||
      Math.abs(from.y - to.y) >= STICK_EPSILON
    ) {
      messages.push({
        t: "gp",
        k: "a",
        i: side === "left" ? 0 : 2,
        x: to.x,
        y: to.y,
      });
    }
  }

  return { state: next, messages };
}
