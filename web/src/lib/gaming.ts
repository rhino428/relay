export type LayoutBox = {
  x: number;
  y: number;
  w: number;
  h: number;
};

export type GamepadControlId =
  | "leftStick"
  | "rightStick"
  | "dpad"
  | "A"
  | "B"
  | "X"
  | "Y"
  | "LB"
  | "RB"
  | "LT"
  | "RT"
  | "back"
  | "start";

export type KeyBinding = LayoutBox & {
  id: string;
  key: string;
};

export type GameProfile = {
  id: string;
  name: string;
  gamepad: Record<GamepadControlId, LayoutBox>;
  mouse: LayoutBox;
  keys: KeyBinding[];
  updatedAt: number;
};

export type KeyOption = {
  key: string;
  label: string;
  vk: number;
};

export const GAMEPAD_CONSTRAINTS: Record<
  GamepadControlId,
  { label: string; minW: number; minH: number }
> = {
  leftStick: { label: "Move stick", minW: 0.08, minH: 0.18 },
  rightStick: { label: "Look stick", minW: 0.08, minH: 0.18 },
  dpad: { label: "D-pad", minW: 0.08, minH: 0.18 },
  A: { label: "A button", minW: 0.045, minH: 0.09 },
  B: { label: "B button", minW: 0.045, minH: 0.09 },
  X: { label: "X button", minW: 0.045, minH: 0.09 },
  Y: { label: "Y button", minW: 0.045, minH: 0.09 },
  LB: { label: "Left bumper", minW: 0.06, minH: 0.06 },
  RB: { label: "Right bumper", minW: 0.06, minH: 0.06 },
  LT: { label: "Left trigger", minW: 0.07, minH: 0.09 },
  RT: { label: "Right trigger", minW: 0.07, minH: 0.09 },
  back: { label: "View button", minW: 0.045, minH: 0.06 },
  start: { label: "Menu button", minW: 0.045, minH: 0.06 },
};

export const GAMEPAD_CONTROL_IDS = Object.keys(
  GAMEPAD_CONSTRAINTS,
) as GamepadControlId[];

export const DEFAULT_MOUSE_LAYOUT: LayoutBox = {
  x: 0.74,
  y: 0.45,
  w: 0.22,
  h: 0.36,
};

export const DEFAULT_GAMEPAD_LAYOUT: Record<GamepadControlId, LayoutBox> = {
  leftStick: { x: 0.15, y: 0.66, w: 0.16, h: 0.32 },
  dpad: { x: 0.33, y: 0.76, w: 0.13, h: 0.24 },
  rightStick: { x: 0.74, y: 0.68, w: 0.15, h: 0.32 },
  A: { x: 0.91, y: 0.85, w: 0.062, h: 0.135 },
  B: { x: 0.96, y: 0.7, w: 0.062, h: 0.135 },
  X: { x: 0.86, y: 0.7, w: 0.062, h: 0.135 },
  Y: { x: 0.91, y: 0.55, w: 0.062, h: 0.135 },
  LB: { x: 0.29, y: 0.25, w: 0.1, h: 0.09 },
  RB: { x: 0.71, y: 0.25, w: 0.1, h: 0.09 },
  LT: { x: 0.1, y: 0.25, w: 0.12, h: 0.14 },
  RT: { x: 0.9, y: 0.25, w: 0.12, h: 0.14 },
  back: { x: 0.43, y: 0.25, w: 0.07, h: 0.085 },
  start: { x: 0.57, y: 0.25, w: 0.07, h: 0.085 },
};

export const KEY_OPTIONS: KeyOption[] = [
  { key: "W", label: "W", vk: 87 },
  { key: "A", label: "A", vk: 65 },
  { key: "S", label: "S", vk: 83 },
  { key: "D", label: "D", vk: 68 },
  { key: "E", label: "E", vk: 69 },
  { key: "Q", label: "Q", vk: 81 },
  { key: "R", label: "R", vk: 82 },
  { key: "F", label: "F", vk: 70 },
  { key: "G", label: "G", vk: 71 },
  { key: "C", label: "C", vk: 67 },
  { key: "V", label: "V", vk: 86 },
  { key: "B", label: "B", vk: 66 },
  { key: "Z", label: "Z", vk: 90 },
  { key: "X", label: "X", vk: 88 },
  { key: "1", label: "1", vk: 49 },
  { key: "2", label: "2", vk: 50 },
  { key: "3", label: "3", vk: 51 },
  { key: "4", label: "4", vk: 52 },
  { key: "5", label: "5", vk: 53 },
  { key: "Space", label: "Space", vk: 32 },
  { key: "Shift", label: "Shift", vk: 16 },
  { key: "Ctrl", label: "Ctrl", vk: 17 },
  { key: "Alt", label: "Alt", vk: 18 },
  { key: "Tab", label: "Tab", vk: 9 },
  { key: "Enter", label: "Enter", vk: 13 },
  { key: "Esc", label: "Esc", vk: 27 },
  { key: "Backspace", label: "Back", vk: 8 },
  { key: "ArrowUp", label: "↑", vk: 38 },
  { key: "ArrowDown", label: "↓", vk: 40 },
  { key: "ArrowLeft", label: "←", vk: 37 },
  { key: "ArrowRight", label: "→", vk: 39 },
];

export function keyOption(key: string): KeyOption {
  return (
    KEY_OPTIONS.find((option) => option.key === key) ?? {
      key,
      label: key,
      vk: 0,
    }
  );
}

export function makeKeyBinding(
  key: string,
  box: LayoutBox,
  id?: string,
): KeyBinding {
  return {
    id: id ?? `key-${Math.random().toString(36).slice(2, 9)}`,
    key,
    ...box,
  };
}

export function defaultKeys(): KeyBinding[] {
  return [
    makeKeyBinding("W", { x: 0.12, y: 0.58, w: 0.075, h: 0.12 }, "key-w"),
    makeKeyBinding("A", { x: 0.06, y: 0.76, w: 0.075, h: 0.12 }, "key-a"),
    makeKeyBinding("S", { x: 0.12, y: 0.76, w: 0.075, h: 0.12 }, "key-s"),
    makeKeyBinding("D", { x: 0.18, y: 0.76, w: 0.075, h: 0.12 }, "key-d"),
    makeKeyBinding("Shift", { x: 0.09, y: 0.91, w: 0.12, h: 0.1 }, "key-shift"),
    makeKeyBinding("Ctrl", { x: 0.22, y: 0.91, w: 0.1, h: 0.1 }, "key-ctrl"),
    makeKeyBinding("Space", { x: 0.5, y: 0.9, w: 0.25, h: 0.11 }, "key-space"),
    makeKeyBinding("E", { x: 0.31, y: 0.64, w: 0.075, h: 0.12 }, "key-e"),
    makeKeyBinding("R", { x: 0.38, y: 0.76, w: 0.075, h: 0.12 }, "key-r"),
  ];
}

export function createDefaultProfile(name = "Standard"): GameProfile {
  return {
    id: `profile-${Math.random().toString(36).slice(2, 9)}`,
    name,
    gamepad: cloneGamepad(DEFAULT_GAMEPAD_LAYOUT),
    mouse: { ...DEFAULT_MOUSE_LAYOUT },
    keys: defaultKeys(),
    updatedAt: Date.now(),
  };
}

export function cloneGamepad(
  layout: Record<GamepadControlId, LayoutBox>,
): Record<GamepadControlId, LayoutBox> {
  const copy = {} as Record<GamepadControlId, LayoutBox>;
  for (const id of GAMEPAD_CONTROL_IDS) {
    const box = layout[id] ?? DEFAULT_GAMEPAD_LAYOUT[id];
    copy[id] = { ...box };
  }
  return copy;
}

export function cloneProfile(profile: GameProfile, name: string): GameProfile {
  return {
    id: `profile-${Math.random().toString(36).slice(2, 9)}`,
    name,
    gamepad: cloneGamepad(profile.gamepad),
    mouse: { ...profile.mouse },
    keys: profile.keys.map((item) => ({ ...item })),
    updatedAt: Date.now(),
  };
}

const PROFILES_KEY = "relay.gaming.profiles.v1";
const ACTIVE_KEY = "relay.gaming.activeProfile.v1";

function finite(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function normalizeBox(input: unknown, fallback: LayoutBox): LayoutBox {
  if (!input || typeof input !== "object") return { ...fallback };
  const value = input as Partial<LayoutBox>;
  return {
    x: finite(value.x, fallback.x),
    y: finite(value.y, fallback.y),
    w: finite(value.w, fallback.w),
    h: finite(value.h, fallback.h),
  };
}

function normalizeProfile(input: unknown): GameProfile | null {
  if (!input || typeof input !== "object") return null;
  const raw = input as Partial<GameProfile>;
  if (typeof raw.id !== "string" || typeof raw.name !== "string") return null;
  const gamepadInput = (raw.gamepad ?? {}) as Partial<
    Record<GamepadControlId, LayoutBox>
  >;
  const gamepad = {} as Record<GamepadControlId, LayoutBox>;
  for (const id of GAMEPAD_CONTROL_IDS) {
    gamepad[id] = normalizeBox(gamepadInput[id], DEFAULT_GAMEPAD_LAYOUT[id]);
  }
  const keys: KeyBinding[] = [];
  if (Array.isArray(raw.keys)) {
    for (const item of raw.keys) {
      if (!item || typeof item !== "object") continue;
      const keyItem = item as Partial<KeyBinding>;
      if (typeof keyItem.key !== "string") continue;
      const fallback = { x: 0.5, y: 0.5, w: 0.08, h: 0.12 };
      keys.push({
        ...normalizeBox(keyItem, fallback),
        id:
          typeof keyItem.id === "string"
            ? keyItem.id
            : `key-${Math.random().toString(36).slice(2, 9)}`,
        key: keyItem.key,
      });
    }
  }
  return {
    id: raw.id,
    name: raw.name.trim() || "Profile",
    gamepad,
    mouse: normalizeBox(raw.mouse, DEFAULT_MOUSE_LAYOUT),
    keys,
    updatedAt: finite(raw.updatedAt, Date.now()),
  };
}

export function loadProfiles(): GameProfile[] {
  try {
    const stored = window.localStorage.getItem(PROFILES_KEY);
    if (stored) {
      const parsed = JSON.parse(stored) as unknown;
      if (Array.isArray(parsed)) {
        const profiles = parsed
          .map(normalizeProfile)
          .filter((item): item is GameProfile => item !== null);
        if (profiles.length > 0) return profiles;
      }
    }
  } catch {
    // Storage can be blocked. Keep the built-in profile.
  }
  return [createDefaultProfile()];
}

export function saveProfiles(profiles: GameProfile[]): void {
  try {
    window.localStorage.setItem(PROFILES_KEY, JSON.stringify(profiles));
  } catch {
    // Storage can be blocked. The profile still works for this session.
  }
}

export function loadActiveProfileId(profiles: GameProfile[]): string {
  try {
    const stored = window.localStorage.getItem(ACTIVE_KEY);
    if (stored && profiles.some((profile) => profile.id === stored)) {
      return stored;
    }
  } catch {
    // Ignore storage errors.
  }
  return profiles[0]?.id ?? "";
}

export function storeActiveProfileId(id: string): void {
  try {
    window.localStorage.setItem(ACTIVE_KEY, id);
  } catch {
    // Ignore storage errors.
  }
}

export function clampBox(
  box: LayoutBox,
  minW = 0.04,
  minH = 0.055,
): LayoutBox {
  const w = Math.min(0.75, Math.max(minW, box.w));
  const h = Math.min(0.65, Math.max(minH, box.h));
  return {
    x: Math.min(1 - w / 2, Math.max(w / 2, box.x)),
    y: Math.min(1 - h / 2, Math.max(h / 2, box.y)),
    w,
    h,
  };
}
