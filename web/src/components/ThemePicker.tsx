import { Check } from "lucide-react";
import { THEME_OPTIONS, type ThemeOption } from "../lib/theme";
import type { ThemeId } from "../types";

type ThemePickerProps = {
  theme: ThemeId;
  onChange: (theme: ThemeId) => void;
  compact?: boolean;
  className?: string;
};

export function ThemePicker({
  theme,
  onChange,
  compact = false,
  className = "",
}: ThemePickerProps) {
  return (
    <div
      className={`theme-picker${compact ? " theme-picker--compact" : ""}${className ? ` ${className}` : ""}`}
      role="group"
      aria-label="Site theme"
    >
      {THEME_OPTIONS.map((option: ThemeOption) => {
        const active = option.id === theme;
        return (
          <button
            key={option.id}
            type="button"
            className={`theme-option${active ? " is-active" : ""}`}
            aria-pressed={active}
            title={`${option.label} theme: ${option.hint}`}
            onClick={() => {
              if (!active) onChange(option.id);
            }}
          >
            <span
              className="theme-option__swatch"
              style={{ background: option.swatch }}
              aria-hidden="true"
            />
            <span className="theme-option__label">{option.label}</span>
            {!compact && active ? (
              <Check size={13} className="theme-option__check" aria-hidden="true" />
            ) : null}
          </button>
        );
      })}
    </div>
  );
}
