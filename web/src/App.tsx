import { useCallback, useEffect, useState } from "react";
import { AccessGate } from "./components/AccessGate";
import { Dashboard } from "./components/Dashboard";
import { Session } from "./components/Session";
import { useRelaySocket } from "./hooks/useRelaySocket";
import { defaultRelayMode } from "./lib/relay";
import type { RelayMode } from "./lib/relay";
import type { Device } from "./types";

const STORAGE_KEY = "relay.accessKey";
const MODE_STORAGE_KEY = "relay.mode";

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

function readInitialMode(): RelayMode {
  try {
    const requested = new URLSearchParams(window.location.search).get("mode");
    if (requested === "normal" || requested === "chromebook") return requested;
    const stored = window.localStorage.getItem(MODE_STORAGE_KEY);
    if (stored === "normal" || stored === "chromebook") return stored;
  } catch {
    // Storage or URL parsing can be unavailable.
  }
  return defaultRelayMode();
}

function storeMode(mode: RelayMode): void {
  try {
    window.localStorage.setItem(MODE_STORAGE_KEY, mode);
  } catch {
    // Storage can be unavailable in private windows.
  }
}

export default function App() {
  const [key, setKey] = useState<string | null>(() => readStoredKey() || null);
  const [mode, setMode] = useState<RelayMode>(() => readInitialMode());
  const [notice, setNotice] = useState<string | null>(null);
  const [activeDevice, setActiveDevice] = useState<Device | null>(null);

  const { status, devices, iceServers, subscribe, sendSignal, reconnect } =
    useRelaySocket(key, mode);

  useEffect(() => {
    storeMode(mode);
    try {
      const url = new URL(window.location.href);
      if (url.searchParams.get("mode") !== mode) {
        url.searchParams.set("mode", mode);
        window.history.replaceState(
          null,
          "",
          `${url.pathname}${url.search}${url.hash}`,
        );
      }
    } catch {
      // Keep the in-app mode if the URL cannot be updated.
    }
    document.title =
      mode === "chromebook" ? "Relay — Chromebook" : "Relay — Normal";
  }, [mode]);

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

  const handleModeChange = useCallback((next: RelayMode) => {
    setActiveDevice(null);
    setNotice(null);
    setMode(next);
  }, []);

  if (!key || status !== "connected") {
    return (
      <AccessGate
        key={key || "signed-out"}
        initialKey={key ?? ""}
        status={status}
        notice={notice}
        mode={mode}
        onModeChange={handleModeChange}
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
      mode={mode}
      onModeChange={handleModeChange}
      onConnect={(device) => setActiveDevice(device)}
      onLock={handleLock}
    />
  );
}
