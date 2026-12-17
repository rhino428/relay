import {
  ArrowRight,
  CheckCircle2,
  CircleAlert,
  KeyRound,
  Link2,
  LoaderCircle,
} from "lucide-react";
import { useState, type FormEvent } from "react";
import { pairWithCode } from "../lib/api";
import type { RelayMode } from "../lib/relay";
import type { Device, UserInfo } from "../types";

type PairingPanelProps = {
  accessKey: string;
  user: UserInfo | null;
  mode: RelayMode;
  onConnect: (device: Device) => void;
};

export function PairingPanel({
  accessKey,
  user,
  mode,
  onConnect,
}: PairingPanelProps) {
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [paired, setPaired] = useState<Device | null>(null);

  const isChromebook = mode === "chromebook";
  const canSubmit =
    Boolean(user) && !isChromebook && !busy && code.trim().length >= 4;

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!canSubmit) return;
    setBusy(true);
    setError(null);
    setPaired(null);
    try {
      const result = await pairWithCode(accessKey, code.trim());
      setPaired(result.device);
      setCode("");
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Could not pair that PC.",
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="panel pairing-panel" aria-labelledby="pairing-title">
      <div className="panel__head">
        <div>
          <p className="mono-label">Host pairing</p>
          <h2 id="pairing-title">Pair a home PC</h2>
        </div>
        <span className="panel__icon">
          <Link2 size={18} />
        </span>
      </div>
      <p className="panel__lede">
        Open Relay Agent on the host PC. It shows a pairing code in its window.
        Type that code here. Relay saves the PC for your access code, so you
        only need to pair once.
      </p>

      {!user ? (
        <p className="panel-note">
          <KeyRound size={15} />
          <span>
            You are signed in as the relay owner. Sign in with a personal
            access code to pair a PC.
          </span>
        </p>
      ) : null}

      {isChromebook ? (
        <p className="panel-note panel-note--warn">
          <CircleAlert size={15} />
          <span>
            Pairing needs Normal mode. Switch to Normal, then enter the code.
          </span>
        </p>
      ) : null}

      <form className="panel-form" onSubmit={handleSubmit}>
        <label className="field-label" htmlFor="pairing-code">
          Pairing code from the host PC
        </label>
        <div className={`panel-input-row${error ? " has-error" : ""}`}>
          <input
            id="pairing-code"
            name="pairing-code"
            className="panel-input panel-input--code"
            value={code}
            onChange={(event) => {
              setCode(event.target.value.toUpperCase());
              if (error) setError(null);
            }}
            placeholder="XXXX-XXXX"
            autoComplete="off"
            autoCapitalize="characters"
            spellCheck={false}
            maxLength={16}
            disabled={!user || isChromebook}
          />
          <button
            type="submit"
            className="btn btn--primary btn--sm"
            disabled={!canSubmit}
          >
            {busy ? (
              <LoaderCircle size={15} className="spin" />
            ) : (
              <Link2 size={15} />
            )}
            {busy ? "Pairing" : "Pair PC"}
          </button>
        </div>
      </form>

      {error ? (
        <p className="form-message form-message--error" role="alert">
          <CircleAlert size={15} />
          <span>{error}</span>
        </p>
      ) : null}

      {paired ? (
        <div className="pair-success" role="status">
          <CheckCircle2 size={18} />
          <div>
            <strong>Paired with {paired.name}</strong>
            <span>
              {paired.online
                ? "This PC is online and saved to your access code. Press Connect to control it."
                : "The PC is saved to your access code. It will appear online when Relay Agent is running."}
            </span>
          </div>
          {paired.online ? (
            <button
              type="button"
              className="btn btn--primary btn--sm"
              onClick={() => onConnect(paired)}
            >
              Connect
              <ArrowRight size={15} />
            </button>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
