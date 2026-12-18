import {
  Download,
  Lock,
  MonitorPlay,
  MousePointer2,
  Palette,
  Plus,
  ShieldCheck,
  X,
} from "lucide-react";
import { useState } from "react";
import { padCount } from "../lib/format";
import type { RelayMode } from "../lib/relay";
import type { Device, ThemeId, UserInfo } from "../types";
import { AccessCodesPanel } from "./AccessCodesPanel";
import { Brand } from "./Brand";
import { DeviceCard } from "./DeviceCard";
import { DownloadsPanel } from "./DownloadsPanel";
import { ModeTabs } from "./ModeTabs";
import { PairingPanel } from "./PairingPanel";
import { SetupPanel } from "./SetupPanel";
import { ThemePicker } from "./ThemePicker";

const FEATURES = [
  {
    number: "01",
    icon: MonitorPlay,
    title: "Low-latency video",
    text: "WebRTC streams your screen with a direct peer link whenever your network allows it.",
  },
  {
    number: "02",
    icon: MousePointer2,
    title: "Full control",
    text: "Mouse, keyboard, touch gamepad and physical controllers work out of the box.",
  },
  {
    number: "03",
    icon: ShieldCheck,
    title: "Private by default",
    text: "Every user has a personal access code. Host PCs only accept people you pair with a code.",
  },
];

type DashboardProps = {
  devices: Device[];
  accessKey: string;
  mode: RelayMode;
  theme: ThemeId;
  user: UserInfo | null;
  isOwner: boolean;
  clientId: string;
  onModeChange: (mode: RelayMode) => void;
  onThemeChange: (theme: ThemeId) => void;
  onOwnCodeChanged: (code: string) => void;
  onPairedDevice: (device: Device) => void;
  onConnect: (device: Device) => void;
  onLock: () => void;
};

export function Dashboard({
  devices,
  accessKey,
  mode,
  theme,
  user,
  isOwner,
  clientId,
  onModeChange,
  onThemeChange,
  onOwnCodeChanged,
  onPairedDevice,
  onConnect,
  onLock,
}: DashboardProps) {
  const [setupOpen, setSetupOpen] = useState(false);
  const hasDevices = devices.length > 0;
  const setupVisible = !hasDevices || setupOpen;
  const onlineCount = devices.filter((device) => device.online).length;

  return (
    <div className="dashboard">
      <div className="dashboard__backdrop" aria-hidden="true" />

      <header className="topbar">
        <div className="topbar__left">
          <Brand />
          <nav className="topbar__nav" aria-label="Connection mode">
            <ModeTabs mode={mode} onChange={onModeChange} />
          </nav>
        </div>
        <div className="topbar__right">
          <span className="relay-pill">
            <span className="pulse-dot" />
            Relay online
          </span>
          {user ? (
            <span className="user-pill" title={`Signed in as ${user.displayName}`}>
              {user.displayName}
            </span>
          ) : isOwner ? (
            <span className="user-pill">Owner</span>
          ) : null}
          <a
            className="btn btn--ghost btn--sm topbar__downloads"
            href="#downloads"
            aria-label="Downloads"
          >
            <Download size={14} />
            <span>Downloads</span>
          </a>
          <button
            type="button"
            className="btn btn--ghost btn--sm topbar__lock"
            onClick={onLock}
          >
            <Lock size={14} />
            <span>Sign out</span>
          </button>
        </div>
      </header>

      <main className="dashboard__main">
        <section className="hero">
          <div className="hero__copy">
            <p className="eyebrow">
              <span className="eyebrow__line" />
              Control room
            </p>
            <h1 className="hero__title">
              Your rig, <em>within reach.</em>
            </h1>
            <p className="hero__lede">
              Pick a computer and open it in your browser. Mouse, keyboard,
              touch controls and physical controllers are ready when you are.
            </p>
          </div>

          <div className="hero__readout" aria-label="Relay summary">
            <div className="readout__item">
              <span>Computers</span>
              <strong>{padCount(devices.length)}</strong>
            </div>
            <div className="readout__item">
              <span>Online</span>
              <strong>{padCount(onlineCount)}</strong>
            </div>
            <div className="readout__item readout__item--signal">
              <span>Link</span>
              <div className="signal-bars" aria-hidden="true">
                <i />
                <i />
                <i />
                <i />
                <i />
              </div>
            </div>
          </div>
        </section>

        <DownloadsPanel accessKey={accessKey} />

        <section
          id="computers"
          className="computers"
          aria-labelledby="computers-title"
        >
          <div className="section-head">
            <div>
              <p className="mono-label">Your computers</p>
              <h2 id="computers-title">
                {hasDevices ? "Choose a screen" : "No computers paired yet"}
              </h2>
            </div>
            {hasDevices ? (
              <button
                type="button"
                className="btn btn--ghost btn--sm section-head__action"
                onClick={() => setSetupOpen((current) => !current)}
              >
                {setupVisible ? <X size={15} /> : <Plus size={15} />}
                {setupVisible ? "Hide setup" : "Set up another PC"}
              </button>
            ) : null}
          </div>

          {hasDevices ? (
            <div className="device-grid">
              {devices.map((device) => (
                <DeviceCard
                  key={device.id}
                  device={device}
                  onConnect={onConnect}
                />
              ))}
              {!setupVisible ? (
                <button
                  type="button"
                  className="add-card"
                  onClick={() => setSetupOpen(true)}
                >
                  <span className="add-card__icon">
                    <Plus size={20} />
                  </span>
                  <strong>Add another PC</strong>
                  <span>Run Relay Agent on another machine and pair its code.</span>
                </button>
              ) : null}
            </div>
          ) : null}

          {setupVisible ? <SetupPanel /> : null}
        </section>

        <section className="prefs" aria-label="Pairing, appearance and access">
          <div className="prefs__grid">
            <PairingPanel
              accessKey={accessKey}
              user={user}
              isOwner={isOwner}
              mode={mode}
              devices={devices}
              onPaired={onPairedDevice}
              onConnect={onConnect}
            />
            <section className="panel theme-panel" aria-labelledby="theme-title">
              <div className="panel__head">
                <div>
                  <p className="mono-label">Appearance</p>
                  <h2 id="theme-title">Pick your theme</h2>
                </div>
                <span className="panel__icon">
                  <Palette size={18} />
                </span>
              </div>
              <p className="panel__lede">
                Each person can choose how Relay looks. Your choice is saved
                for your access code on this browser and on your account.
              </p>
              <ThemePicker theme={theme} onChange={onThemeChange} />
            </section>
          </div>

          <AccessCodesPanel
            accessKey={accessKey}
            user={user}
            isOwner={isOwner}
            clientId={clientId}
            onOwnCodeChanged={onOwnCodeChanged}
          />
        </section>

        <section className="features" aria-label="How Relay works">
          {FEATURES.map((feature) => {
            const Icon = feature.icon;
            return (
              <article className="feature" key={feature.number}>
                <div className="feature__top">
                  <span className="feature__icon">
                    <Icon size={18} />
                  </span>
                  <span className="feature__num">{feature.number}</span>
                </div>
                <h3>{feature.title}</h3>
                <p>{feature.text}</p>
              </article>
            );
          })}
        </section>
      </main>

      <footer className="dashboard__footer">
        <span>Relay v0.1</span>
        <span>Private remote desktop over WebRTC</span>
      </footer>
    </div>
  );
}
