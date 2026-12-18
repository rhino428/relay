import { describe, expect, test } from "bun:test";
import { THEME_OPTIONS, isThemeId, normalizeTheme } from "./theme";

describe("themes", () => {
  test("offers distinct selectable themes and falls back safely", () => {
    expect(THEME_OPTIONS.map((theme) => theme.id)).toEqual([
      "sky",
      "midnight",
      "forest",
      "sunset",
      "ocean",
      "rose",
      "grape",
      "sand",
    ]);
    expect(new Set(THEME_OPTIONS.map((theme) => theme.label)).size).toBe(
      THEME_OPTIONS.length,
    );
    for (const option of THEME_OPTIONS) {
      expect(isThemeId(option.id)).toBe(true);
      expect(option.label.length).toBeGreaterThan(1);
      expect(option.swatch).toContain("linear-gradient");
    }
    expect(isThemeId("neon")).toBe(false);
    expect(normalizeTheme("midnight")).toBe("midnight");
    expect(normalizeTheme("not-a-theme")).toBe("sky");
    expect(normalizeTheme(null)).toBe("sky");
  });
});
