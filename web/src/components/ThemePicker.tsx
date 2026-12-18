import { Check, Palette } from "lucide-react";
import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import { createPortal } from "react-dom";
import { THEME_OPTIONS, type ThemeOption } from "../lib/theme";
import type { ThemeId } from "../types";

type ThemePickerProps = {
  theme: ThemeId;
  onChange: (theme: ThemeId) => void;
  className?: string;
};

export function ThemePicker({
  theme,
  onChange,
  className = "",
}: ThemePickerProps) {
  return (
    <div
      className={`theme-picker${className ? ` ${className}` : ""}`}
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
            {active ? (
              <Check size={13} className="theme-option__check" aria-hidden="true" />
            ) : null}
          </button>
        );
      })}
    </div>
  );
}

type ThemeTabProps = {
  theme: ThemeId;
  onChange: (theme: ThemeId) => void;
  align?: "left" | "right";
  placement?: "up" | "down";
  className?: string;
};

const PANEL_MARGIN = 14;
const PANEL_GAP = 10;
const PANEL_WIDTH = 340;

/**
 * One compact Themes tab. It opens a small panel with a button for every
 * theme, so the theme choices do not take space on the page until opened.
 */
export function ThemeTab({
  theme,
  onChange,
  align = "left",
  placement = "down",
  className = "",
}: ThemeTabProps) {
  const [open, setOpen] = useState(false);
  const [panelStyle, setPanelStyle] = useState<CSSProperties | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const panelId = useId();
  const active = THEME_OPTIONS.find((option) => option.id === theme);

  const updatePanelPosition = useCallback(() => {
    const button = buttonRef.current;
    if (!button) return;
    const rect = button.getBoundingClientRect();
    const width = Math.min(PANEL_WIDTH, window.innerWidth - PANEL_MARGIN * 2);
    const rawLeft = align === "right" ? rect.right - width : rect.left;
    const left = Math.min(
      Math.max(rawLeft, PANEL_MARGIN),
      Math.max(PANEL_MARGIN, window.innerWidth - width - PANEL_MARGIN),
    );
    const spaceBelow = window.innerHeight - rect.bottom - PANEL_GAP - PANEL_MARGIN;
    const spaceAbove = rect.top - PANEL_GAP - PANEL_MARGIN;
    const placeUp =
      placement === "up"
        ? spaceAbove >= 180 || spaceAbove >= spaceBelow
        : spaceBelow < 180 && spaceAbove > spaceBelow;
    const style: CSSProperties = { left, width };
    if (placeUp) {
      const bottom = Math.max(PANEL_MARGIN, window.innerHeight - rect.top + PANEL_GAP);
      style.bottom = bottom;
      style.maxHeight = Math.max(180, window.innerHeight - bottom - PANEL_MARGIN);
    } else {
      const top = Math.min(rect.bottom + PANEL_GAP, window.innerHeight - PANEL_MARGIN);
      style.top = top;
      style.maxHeight = Math.max(180, window.innerHeight - top - PANEL_MARGIN);
    }
    setPanelStyle(style);
  }, [align, placement]);

  useEffect(() => {
    if (!open) return;
    updatePanelPosition();
    const handlePointer = (event: MouseEvent) => {
      const target = event.target as Node;
      if (
        rootRef.current?.contains(target) ||
        panelRef.current?.contains(target)
      ) {
        return;
      }
      setOpen(false);
    };
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    const handleViewportChange = () => updatePanelPosition();
    document.addEventListener("mousedown", handlePointer);
    document.addEventListener("keydown", handleKey);
    window.addEventListener("resize", handleViewportChange);
    window.addEventListener("scroll", handleViewportChange, true);
    return () => {
      document.removeEventListener("mousedown", handlePointer);
      document.removeEventListener("keydown", handleKey);
      window.removeEventListener("resize", handleViewportChange);
      window.removeEventListener("scroll", handleViewportChange, true);
    };
  }, [open, updatePanelPosition]);

  const togglePanel = () => {
    if (open) {
      setOpen(false);
      return;
    }
    updatePanelPosition();
    setOpen(true);
  };

  return (
    <div
      className={`theme-tab${className ? ` ${className}` : ""}`}
      ref={rootRef}
    >
      <button
        ref={buttonRef}
        type="button"
        className={`theme-tab__button${open ? " is-open" : ""}`}
        aria-expanded={open}
        aria-haspopup="true"
        aria-controls={panelId}
        title="Choose a theme"
        onClick={togglePanel}
      >
        <Palette size={15} aria-hidden="true" />
        <span>Themes</span>
        <span className="theme-tab__current">{active?.label ?? "Sky"}</span>
      </button>
      {open && panelStyle
        ? createPortal(
            <div
              ref={panelRef}
              id={panelId}
              className="theme-tab__panel"
              role="group"
              aria-label="Themes"
              style={panelStyle}
            >
              <div className="theme-tab__head">
                <span className="mono-label">Pick a theme</span>
                <button
                  type="button"
                  className="theme-tab__close"
                  aria-label="Close themes"
                  onClick={() => setOpen(false)}
                >
                  Close
                </button>
              </div>
              <ThemePicker
                theme={theme}
                onChange={(next) => {
                  onChange(next);
                  setOpen(false);
                }}
                className="theme-picker--panel"
              />
            </div>,
            document.body,
          )
        : null}
    </div>
  );
}
