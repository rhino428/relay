import {
  AppWindow,
  ArrowRight,
  CircleAlert,
  Eye,
  EyeOff,
  KeyRound,
  LoaderCircle,
  LockKeyhole,
  Monitor,
  ShieldCheck,
  WifiOff,
} from "lucide-react";
import { useState } from "react";
import type { FormEvent } from "react";
import type { RelayMode } from "../lib/relay";
import type { ConnectionStatus, ThemeId } from "../types";
import { Brand } from "./Brand";
import { ModeTabs } from "./ModeTabs";
import { ThemeTab } from "./ThemePicker";

type AccessGateProps = {
  initialKey: string;
  status: ConnectionStatus;
  notice: string | null;
  mode: RelayMode;
  theme: ThemeId;
  onModeChange: (mode: RelayMode) => void;
  onThemeChange: (theme: ThemeId) => void;
  onSubmit: (key: string) => void;
  onClearNotice: () => void;
};

export function AccessGate({
  initialKey,
  status,
  notice,
  mode,
  theme,
  onModeChange,
  onThemeChange,
  onSubmit,
  onClearNotice,
}: AccessGateProps) {
  const [value, setValue] = useState(initialKey);
  const [showKey, setShowKey] = useState(false);

  const connecting = status === "connecting";
  const offline = status === "offline";
  const rejected = status === "rejected";
  const canSubmit = value.trim().length > 0 && !connecting;

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!canSubmit) return;
    onSubmit(value);
  };

  let buttonLabel = "Open Relay";
  if (connecting) buttonLabel = "Linking to relay";
  else if (offline || rejected) buttonLabel = "Retry connection";

  return (
    <div className="gate">
      <div className="gate__ambient" aria-hidden="true" />
      <div className="gate__ambient gate__ambient--cool" aria-hidden="true" />

      <header className="gate__header">
        <Brand />
        <span className="gate__meta">WEBRTC · PRIVATE BY DESIGN</span>
      </header>

      <main className="gate__main">
        <section className="gate__hero">
          <p className="eyebrow">
            <span className="eyebrow__line" />
            Remote desktop, self-hosted
          </p>
          <h1 className="gate__title">
            Your PC,
            <em>within reach.</em>
          </h1>
          <p className="gate__lede">
            Leave the tower at home. Open a private, low-latency window into
            your computer from any browser. Your screen, your mouse, your
            keyboard — streamed live.
          </p>

          <div className="diagram" aria-hidden="true">
            <div className="diagram__node">
              <span className="diagram__icon">
                <Monitor size={17} />
              </span>
              <span className="diagram__copy">
                <strong>Home PC</strong>
                <small>Pairing code host</small>
              </span>
            </div>
            <div className="diagram__wire">
              <span>encrypted stream</span>
              <i />
            </div>
            <div className="diagram__node">
              <span className="diagram__icon">
                <AppWindow size={17} />
              </span>
              <span className="diagram__copy">
                <strong>This browser</strong>
                <small>Live control</small>
              </span>
            </div>
          </div>
        </section>

        <section className="gate__panel">
          <form className="access-card" onSubmit={handleSubmit}>
            <ModeTabs
              mode={mode}
              onChange={onModeChange}
              className="access-card__modes"
            />
            <div className="access-card__top">
              <span className="mono-label">Personal access code</span>
              <span className="access-card__lock">
                <LockKeyhole size={16} />
              </span>
            </div>
            <h2>Connect with your code</h2>
            <p className="access-card__intro">
              Enter your own access code from the Relay owner. Nobody can open
              a PC without a valid code. You only need to do this once on this
              browser.
            </p>

            <label className="field-label" htmlFor="access-key">
              Access code
            </label>
            <div className={`key-field${notice ? " has-error" : ""}`}>
              <KeyRound size={17} className="key-field__icon" />
              <input
                id="access-key"
                name="access-key"
                type={showKey ? "text" : "password"}
                value={value}
                onChange={(event) => {
                  setValue(event.target.value);
                  if (notice) onClearNotice();
                }}
                placeholder="Enter your access code"
                autoComplete="off"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                maxLength={128}
                autoFocus
              />
              <button
                type="button"
                className="key-field__toggle"
                onClick={() => setShowKey((current) => !current)}
                aria-label={showKey ? "Hide access code" : "Show access code"}
                title={showKey ? "Hide code" : "Show code"}
              >
                {showKey ? <EyeOff size={17} /> : <Eye size={17} />}
              </button>
            </div>

            {notice ? (
              <p className="form-message form-message--error" role="alert">
                <CircleAlert size={15} />
                <span>{notice}</span>
              </p>
            ) : null}

            {connecting ? (
              <p className="form-message" role="status">
                <LoaderCircle size={14} className="spin" />
                <span>Linking to your relay server…</span>
              </p>
            ) : null}

            {offline ? (
              <p className="form-message form-message--warn" role="status">
                <WifiOff size={15} />
                <span>
                  Cannot reach the relay service yet. Check your internet
                  connection. Retrying automatically.
                </span>
              </p>
            ) : null}

            {rejected ? (
              <p className="form-message form-message--error" role="alert">
                <CircleAlert size={15} />
                <span>
                  The relay server is online, but it closed the link. Check your
                  access code, then try again.
                </span>
              </p>
            ) : null}

            <button
              type="submit"
              className="btn btn--primary btn--wide access-card__submit"
              disabled={!canSubmit}
            >
              {connecting ? (
                <>
                  <LoaderCircle size={17} className="spin" />
                  {buttonLabel}
                </>
              ) : (
                <>
                  {buttonLabel}
                  <ArrowRight size={17} />
                </>
              )}
            </button>

            <div className="access-card__theme">
              <span className="mono-label">Theme</span>
              <ThemeTab
                theme={theme}
                onChange={onThemeChange}
                align="right"
                placement="up"
              />
            </div>

            <p className="access-card__foot">
              <ShieldCheck size={15} />
              <span>
                Your code stays in this browser. Media is encrypted between this
                browser and your PC.
              </span>
            </p>
          </form>
        </section>
      </main>

      <footer className="gate__footer">
        <span>RELAY v0.1</span>
        <span className="gate__footer-mid">YOUR MACHINE · YOUR RULES</span>
        <span>MOUSE · KEYBOARD · CONTROLLERS</span>
      </footer>
    </div>
  );
}
