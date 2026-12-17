import { describe, expect, test } from "bun:test";
import {
  EMPTY_GAMEPAD_STATE,
  BUTTON_MAP,
  diffGamepad,
  readGamepad,
  shapeStick,
  type GamepadInput,
} from "./gamepad";

function makePad(overrides: Partial<GamepadInput> = {}): GamepadInput {
  const buttons = Array.from({ length: 17 }, () => ({ pressed: false, value: 0 }));
  return { id: "Test Pad", buttons, axes: [0, 0, 0, 0], ...overrides };
}

describe("physical gamepad mapping", () => {
  test("maps standard face, shoulder, trigger, menu and d-pad buttons", () => {
    const buttons = Array.from({ length: 17 }, () => ({ pressed: false, value: 0 }));
    for (const index of BUTTON_MAP_BROWSER_INDICES()) {
      buttons[index] = { pressed: true, value: 1 };
    }
    // Analog triggers count once they pass half travel.
    buttons[6] = { pressed: false, value: 0.8 };
    buttons[7] = { pressed: false, value: 0.2 };
    const state = readGamepad(makePad({ buttons }));
    expect(state.connected).toBe(true);
    for (const target of Object.values(BUTTON_MAP)) {
      if (target === 7) expect(state.buttons[target]).toBe(false);
      else expect(state.buttons[target]).toBe(true);
    }
  });

  test("applies a dead zone to sticks and clamps diagonal length", () => {
    expect(shapeStick(0.1, -0.1)).toEqual({ x: 0, y: 0 });
    expect(shapeStick(1, 0)).toEqual({ x: 1, y: 0 });
    const diagonal = shapeStick(1, 1);
    expect(Math.hypot(diagonal.x, diagonal.y)).toBeLessThanOrEqual(1.01);
    const pad = makePad({ axes: [0.05, 0.05, 1, -1] });
    const state = readGamepad(pad);
    expect(state.left).toEqual({ x: 0, y: 0 });
    expect(state.right.x).toBeGreaterThan(0.6);
    expect(state.right.y).toBeLessThan(-0.6);
  });

  test("sends only changes and releases held input when the controller leaves", () => {
    const buttons = makePad().buttons.map((item) => ({ ...item }));
    buttons[0] = { pressed: true, value: 1 };
    const pressed = readGamepad(
      makePad({ buttons, axes: [0.8, -0.4, 0, 0] }),
    );
    const first = diffGamepad(EMPTY_GAMEPAD_STATE, pressed);
    expect(first.messages).toContainEqual({ t: "gp", k: "b", i: 0, v: 1 });
    expect(first.messages).toContainEqual({
      t: "gp",
      k: "a",
      i: 0,
      x: 0.8,
      y: -0.4,
    });

    const steady = diffGamepad(first.state, readGamepad(
      makePad({ buttons, axes: [0.8, -0.4, 0, 0] }),
    ));
    expect(steady.messages).toEqual([]);

    const unreleased = diffGamepad(steady.state, readGamepad(makePad()));
    expect(unreleased.messages).toContainEqual({ t: "gp", k: "b", i: 0, v: 0 });
    expect(unreleased.messages).toContainEqual({
      t: "gp",
      k: "a",
      i: 0,
      x: 0,
      y: 0,
    });

    const gone = diffGamepad(first.state, readGamepad(null));
    expect(gone.messages).toEqual([{ t: "gp", k: "release" }]);
    expect(gone.state.connected).toBe(false);

    const stillGone = diffGamepad(gone.state, readGamepad(null));
    expect(stillGone.messages).toEqual([]);
  });
});

function BUTTON_MAP_BROWSER_INDICES(): number[] {
  return Object.keys(BUTTON_MAP).map(Number);
}
