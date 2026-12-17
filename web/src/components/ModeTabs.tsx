import type { RelayMode } from "../lib/relay";

type ModeTabsProps = {
  mode: RelayMode;
  onChange: (mode: RelayMode) => void;
  className?: string;
};

const MODES: { id: RelayMode; label: string; hint: string }[] = [
  {
    id: "normal",
    label: "Normal",
    hint: "Normal mode: fastest link and lowest ping. Best at home or on open Wi-Fi.",
  },
  {
    id: "chromebook",
    label: "Chromebook",
    hint: "Chromebook mode: free relay for school Wi-Fi and strict networks.",
  },
];

export function ModeTabs({ mode, onChange, className = "" }: ModeTabsProps) {
  return (
    <div
      className={`mode-tabs${className ? ` ${className}` : ""}`}
      role="tablist"
      aria-label="Connection mode"
    >
      {MODES.map((item) => (
        <button
          key={item.id}
          type="button"
          role="tab"
          aria-selected={mode === item.id}
          className={`mode-tab${mode === item.id ? " is-active" : ""}`}
          title={item.hint}
          onClick={() => {
            if (mode !== item.id) onChange(item.id);
          }}
        >
          {item.label}
        </button>
      ))}
    </div>
  );
}
