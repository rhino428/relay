import { useCallback, useEffect, useRef, useState } from "react";
import { AccessGate } from "./components/AccessGate";
import { Dashboard } from "./components/Dashboard";
import { Session } from "./components/Session";
import { useRelaySocket } from "./hooks/useRelaySocket";
import { saveThemePreference } from "./lib/api";
import { isNtfyMode } from "./lib/relay";
import type { RelayMode } from "./lib/relay";
import {
  applyTheme,
  readStoredTheme,
  saveTheme,
} from "./lib/theme";
import type { Device, ThemeId } from "./types";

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
    // URL parsing or storage can be unavailable.
  }
  return "normal";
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
  const [theme, setTheme] = useState<ThemeId>(() =>
    readStoredTheme(readStoredKey() || null),
  );
  const [notice, setNotice] = useState<string | null>(null);
  const [activeDevice, setActiveDevice] = useState<Device | null>(null);
  const appliedUserThemeRef = useRef("");

  const {
    status,
    devices,
    iceServers,
    user,
    isOwner,
    clientId,
    subscribe,
    sendSignal,
    reconnect,
    refreshAccount,
    notePairedDevice,
    pairWithNtfyCode,
  } = useRelaySocket(key, mode);

  useEffect(() => {
    applyTheme(theme);
  }, [theme]);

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

  // Use the theme saved for this user when their account connects.
  useEffect(() => {
    if (!user?.theme || !key) return;
    const signature = `${user.id}:${user.theme}`;
    if (appliedUserThemeRef.current === signature) return;
    appliedUserThemeRef.current = signature;
    setTheme(user.theme);
    applyTheme(user.theme);
    saveTheme(user.theme, key);
  }, [key, user?.id, user?.theme]);

  useEffect(() => {
    if (status !== "unauthorized") return;
    storeKey(null);
    setKey(null);
    setActiveDevice(null);
    setNotice(
      "That access code was not accepted. Ask the owner for a valid personal access code and try again.",
    );
  }, [status]);

  const handleSubmit = useCallback(
    (candidate: string) => {
      const next = candidate.trim();
      if (!next) return;
      setNotice(null);
      storeKey(next);
      appliedUserThemeRef.current = "";
      const nextTheme = readStoredTheme(next);
      setTheme(nextTheme);
      applyTheme(nextTheme);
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
    appliedUserThemeRef.current = "";
  }, []);

  const handleModeChange = useCallback((next: RelayMode) => {
    setActiveDevice(null);
    setNotice(null);
    setMode(next);
  }, []);

  const handleThemeChange = useCallback(
    (next: ThemeId) => {
      setTheme(next);
      applyTheme(next);
      saveTheme(next, key);
      if (user && key) {
        void saveThemePreference(key, next)
          .then((result) => {
            appliedUserThemeRef.current = `${result.user.id}:${result.user.theme}`;
          })
          .catch(() => undefined);
      }
    },
    [key, user],
  );

  const handleOwnCodeChanged = useCallback(
    (nextCode: string) => {
      const next = nextCode.trim();
      if (!next) return;
      storeKey(next);
      saveTheme(theme, next);
      appliedUserThemeRef.current = "";
      setNotice(null);
      setKey(next);
    },
    [theme],
  );

  if (!key || status !== "connected") {
    return (
      <AccessGate
        key={key || "signed-out"}
        initialKey={key ?? ""}
        status={status}
        notice={notice}
        mode={mode}
        theme={theme}
        onModeChange={handleModeChange}
        onThemeChange={handleThemeChange}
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
        ntfyMode={isNtfyMode(mode)}
        sendSignal={sendSignal}
        subscribe={subscribe}
        onExit={() => setActiveDevice(null)}
      />
    );
  }

  return (
    <Dashboard
      devices={devices}
      accessKey={key}
      mode={mode}
      theme={theme}
      user={user}
      isOwner={isOwner}
      clientId={clientId}
      onModeChange={handleModeChange}
      onThemeChange={handleThemeChange}
      onOwnCodeChanged={handleOwnCodeChanged}
      onPairedDevice={notePairedDevice}
      onPairLocal={pairWithNtfyCode}
      onAccountRefresh={refreshAccount}
      onConnect={(device) => setActiveDevice(device)}
      onLock={handleLock}
    />
  );
}
