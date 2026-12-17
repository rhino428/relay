import { Lock, MonitorPlay, MousePointer2, Plus, ShieldCheck, X } from "lucide-react";
import { useState } from "react";
import { padCount } from "../lib/format";
import { relayAgentExtraArgs, relayHttpUrl } from "../lib/relay";
import type { RelayMode } from "../lib/relay";
import type { Device } from "../types";
import { Brand } from "./Brand";
import { DeviceCard } from "./DeviceCard";
import { ModeTabs } from "./ModeTabs";
import { SetupPanel } from "./SetupPanel";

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
    text: "Mouse, keyboard and scroll work out of the box. Switch to Game mode for pointer lock.",
  },
  {
    number: "03",
    icon: ShieldCheck,
    title: "Private by default",
    text: "Your access key guards the relay. Media is encrypted between this browser and your PC.",
  },
];

type DashboardProps = {
  devices: Device[];
  mode: RelayMode;
  onModeChange: (mode: RelayMode) => void;
  onConnect: (device: Device) => void;
  onLock: () => void;
};

export function Dashboard({
  devices,
  mode,
  onModeChange,
  onConnect,
  onLock,
}: DashboardProps) {
  const [setupOpen, setSetupOpen] = useState(false);
  const hasDevices = devices.length > 0;
  const agentServerUrl = relayHttpUrl(mode);
  const agentExtraArgs = relayAgentExtraArgs(mode);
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
              Pick a computer and open it in your browser. Mouse, keyboard and
              game controls are ready when you are.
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

        <section id="computers" className="computers" aria-labelledby="computers-title">
          <div className="section-head">
            <div>
              <p className="mono-label">Your computers</p>
              <h2 id="computers-title">
                {hasDevices ? "Choose a screen" : "No computers online yet"}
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
                  <span>Run the host agent on a second machine.</span>
                </button>
              ) : null}
            </div>
          ) : null}

          {setupVisible ? (
            <SetupPanel serverUrl={agentServerUrl} extraArgs={agentExtraArgs} />
          ) : null}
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
