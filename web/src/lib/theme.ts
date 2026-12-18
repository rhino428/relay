import type { ThemeId } from "../types";

export type ThemeOption = {
  id: ThemeId;
  label: string;
  hint: string;
  swatch: string;
};

export const THEME_OPTIONS: ThemeOption[] = [
  {
    id: "sky",
    label: "Sky",
    hint: "Bright blue and white",
    swatch: "linear-gradient(135deg, #f4f9ff 0 48%, #1f7aff 48% 100%)",
  },
  {
    id: "midnight",
    label: "Midnight",
    hint: "Deep navy with cyan highlights",
    swatch: "linear-gradient(135deg, #0b1220 0 48%, #38bdf8 48% 100%)",
  },
  {
    id: "forest",
    label: "Forest",
    hint: "Soft green and cream",
    swatch: "linear-gradient(135deg, #f3faf3 0 48%, #1f8a5b 48% 100%)",
  },
  {
    id: "sunset",
    label: "Sunset",
    hint: "Warm plum and coral",
    swatch: "linear-gradient(135deg, #1a1020 0 48%, #ff7a59 48% 100%)",
  },
  {
    id: "ocean",
    label: "Ocean",
    hint: "Deep sea teal with bright aqua",
    swatch: "linear-gradient(135deg, #041c24 0 48%, #2dd4bf 48% 100%)",
  },
  {
    id: "rose",
    label: "Rose",
    hint: "Soft blush with bold pink",
    swatch: "linear-gradient(135deg, #fff4f7 0 48%, #e11d63 48% 100%)",
  },
  {
    id: "grape",
    label: "Grape",
    hint: "Deep violet with lavender glow",
    swatch: "linear-gradient(135deg, #140b24 0 48%, #c084fc 48% 100%)",
  },
  {
    id: "sand",
    label: "Sand",
    hint: "Warm cream with golden brown",
    swatch: "linear-gradient(135deg, #faf4e8 0 48%, #b45309 48% 100%)",
  },
];

const GLOBAL_KEY = "relay.theme";
const userKey = (code: string) => `relay.theme.${code.trim().toLowerCase()}`;

export function isThemeId(value: unknown): value is ThemeId {
  return THEME_OPTIONS.some((option) => option.id === value);
}

export function normalizeTheme(value: unknown): ThemeId {
  return isThemeId(value) ? value : "sky";
}

export function applyTheme(theme: ThemeId): void {
  if (typeof document === "undefined") return;
  document.documentElement.dataset.theme = theme;
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) {
    const colors: Record<ThemeId, string> = {
      sky: "#f3f8ff",
      midnight: "#080d17",
      forest: "#f1f8f0",
      sunset: "#160d1c",
      ocean: "#051d26",
      rose: "#fff4f7",
      grape: "#140b24",
      sand: "#faf4e8",
    };
    meta.setAttribute("content", colors[theme]);
  }
}

export function readStoredTheme(code?: string | null): ThemeId {
  try {
    if (code) {
      const perUser = window.localStorage.getItem(userKey(code));
      if (isThemeId(perUser)) return perUser;
    }
    const stored = window.localStorage.getItem(GLOBAL_KEY);
    if (isThemeId(stored)) return stored;
  } catch {
    // Storage can be blocked in private windows.
  }
  return "sky";
}

export function saveTheme(theme: ThemeId, code?: string | null): void {
  try {
    window.localStorage.setItem(GLOBAL_KEY, theme);
    if (code) window.localStorage.setItem(userKey(code), theme);
  } catch {
    // Storage can be blocked in private windows.
  }
}
