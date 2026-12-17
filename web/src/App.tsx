import { useCallback, useEffect, useState } from "react";
import { AccessGate } from "./components/AccessGate";
import { Dashboard } from "./components/Dashboard";
import { Session } from "./components/Session";
import { useRelaySocket } from "./hooks/useRelaySocket";
import type { Device } from "./types";

const STORAGE_KEY = "relay.accessKey";

function readStoredKey(): string {
  try {
    return window.localStorage.getItem(STORAGE_KEY) ?? "";
  } catch {
    return "";
  }
}

function storeKey(value: string | null): void {
  try {
    if (value) window.localStorage.setItem(STORAGE_KEY, value);
    else window.localStorage.removeItem(STORAGE_KEY);
  } catch {
    // Storage can be unavailable in private windows. The session still works.
  }
}

export default function App() {
  const [key, setKey] = useState<string | null>(() => readStoredKey() || null);
  const [notice, setNotice] = useState<string | null>(null);
  const [activeDevice, setActiveDevice] = useState<Device | null>(null);

  const { status, devices, iceServers, subscribe, sendSignal, reconnect } =
    useRelaySocket(key);

  useEffect(() => {
    if (status !== "unauthorized") return;
    storeKey(null);
    setKey(null);
    setActiveDevice(null);
    setNotice(
      "That key was not accepted. Check the key in your relay server window and try again.",
    );
  }, [status]);

  const handleSubmit = useCallback(
    (candidate: string) => {
      const next = candidate.trim();
      if (!next) return;
      setNotice(null);
      storeKey(next);
      if (next === key) {
        reconnect();
      } else {
        setKey(next);
      }
    },
    [key, reconnect],
  );

  const handleLock = useCallback(() => {
    storeKey(null);
    setActiveDevice(null);
    setNotice(null);
    setKey(null);
  }, []);

  if (!key || status !== "connected") {
    return (
      <AccessGate
        key={key || "signed-out"}
        initialKey={key ?? ""}
        status={status}
        notice={notice}
        onSubmit={handleSubmit}
        onClearNotice={() => setNotice(null)}
      />
    );
  }

  if (activeDevice) {
    return (
      <Session
        device={activeDevice}
        iceServers={iceServers}
        relayStatus={status}
        sendSignal={sendSignal}
        subscribe={subscribe}
        onExit={() => setActiveDevice(null)}
      />
    );
  }

  return (
    <Dashboard
      devices={devices}
      onConnect={(device) => setActiveDevice(device)}
      onLock={handleLock}
    />
  );
}
