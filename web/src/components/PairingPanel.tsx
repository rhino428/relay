import {
  ArrowRight,
  CheckCircle2,
  CircleAlert,
  Link2,
  LoaderCircle,
} from "lucide-react";
import { useState, type FormEvent } from "react";
import { ApiError, pairWithCode } from "../lib/api";
import type { RelayMode } from "../lib/relay";
import type { Device, UserInfo } from "../types";

type PairingPanelProps = {
  accessKey: string;
  user: UserInfo | null;
  isOwner: boolean;
  mode: RelayMode;
  devices: Device[];
  onPaired: (device: Device) => void;
  onPairLocal?: (code: string) => Promise<Device>;
  onConnect: (device: Device) => void;
};

export function PairingPanel({
  accessKey,
  user,
  isOwner,
  mode,
  devices,
  onPaired,
  onPairLocal,
  onConnect,
}: PairingPanelProps) {
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [paired, setPaired] = useState<Device | null>(null);

  const isChromebook = mode === "chromebook";
  // School networks can block the relay server. In Chromebook mode, pairing
  // goes directly over the ntfy servers in that case, so keep the input open.
  const canPair = Boolean(user) || isOwner || isChromebook;
  const canSubmit = canPair && !busy && code.trim().length >= 4;

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!canSubmit) return;
    const trimmed = code.trim();
    setBusy(true);
    setError(null);
    setPaired(null);
    let usedLocal = false;
    try {
      let device: Device;
      const apiReady = Boolean(user) || isOwner;
      const pairLocal = async (): Promise<Device> => {
        if (!onPairLocal) {
          throw new Error("Pairing is not ready. Reload the page and try again.");
        }
        usedLocal = true;
        return await onPairLocal(trimmed);
      };
      if (isChromebook && !apiReady) {
        device = await pairLocal();
      } else {
        try {
          const result = await pairWithCode(accessKey, trimmed);
          device = result.device;
        } catch (err) {
          const canUseLocal =
            !(err instanceof ApiError) ||
            err.status >= 500 ||
            err.status === 429;
          if (isChromebook && onPairLocal && canUseLocal) {
            device = await pairLocal();
          } else {
            throw err;
          }
        }
      }
      setPaired(device);
      if (!usedLocal) onPaired(device);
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
        only need to pair once. On a school Chromebook, this still works when
        the relay server is blocked.
      </p>

      {!canPair ? (
        <p className="panel-note panel-note--warn">
          <CircleAlert size={15} />
          <span>
            Pairing needs the relay server. Sign in again when the server is
            reachable.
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
            disabled={!canPair}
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

      {paired ? (() => {
        const livePaired =
          devices.find((item) => item.id === paired.id) ??
          (isChromebook ? { ...paired, online: false } : paired);
        return (
        <div className="pair-success" role="status">
          <CheckCircle2 size={18} />
          <div>
            <strong>Paired with {livePaired.name}</strong>
            <span>
              {livePaired.online
                ? "This PC is online and saved to your access code. Press Connect to control it."
                : "The PC is saved to your access code. It will appear online when Relay Agent is running."}
            </span>
          </div>
          {livePaired.online ? (
            <button
              type="button"
              className="btn btn--primary btn--sm"
              onClick={() => onConnect(livePaired)}
            >
              Connect
              <ArrowRight size={15} />
            </button>
          ) : null}
        </div>
        );
      })() : null}
    </section>
  );
}
