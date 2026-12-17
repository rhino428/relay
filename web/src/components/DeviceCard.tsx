import { ArrowRight } from "lucide-react";
import { deviceInitials, deviceTone, formatResolution } from "../lib/format";
import type { Device } from "../types";

type DeviceCardProps = {
  device: Device;
  onConnect: (device: Device) => void;
};

export function DeviceCard({ device, onConnect }: DeviceCardProps) {
  const tone = deviceTone(device.id);
  const subtitle = [device.os, device.gpu].filter(Boolean).join(" · ");
  const memory = device.memoryGb > 0 ? `${device.memoryGb} GB` : "—";

  return (
    <article
      className={`device-card${device.busy ? " is-busy" : ""}${device.online ? "" : " is-offline"}`}
      data-tone={tone}
      aria-label={device.name}
    >
      <div className="device-card__art" aria-hidden="true">
        <div className="art__grid" />
        <span className="art__mono">{deviceInitials(device.name)}</span>

        <div className="art__top">
          <span
            className={`status-chip${!device.online ? " status-chip--offline" : device.busy ? " status-chip--busy" : ""}`}
          >
            <span className="status-dot" />
            {!device.online ? "Offline" : device.busy ? "In session" : "Online"}
          </span>
          <span className="art__tag">
            Relay · {device.stream.width}×{device.stream.height}
          </span>
        </div>

        <div className="art__screen">
          <div className="art__screen-bar">
            <i />
            <i />
            <i />
          </div>
          <div className="art__screen-body">
            <div className="art__screen-lines">
              <i />
              <i />
              <i />
            </div>
            <span className="art__screen-orb" />
            <svg className="art__cursor" viewBox="0 0 24 24">
              <path d="M5 3l14 8-6.2 1.6L10 19z" />
            </svg>
          </div>
        </div>

        <div className="art__bottom">
          <span>{device.hostname || device.name}</span>
          <span>{formatResolution(device.screen.width, device.screen.height)}</span>
        </div>
      </div>

      <div className="device-card__body">
        <div className="device-card__title">
          <h3>{device.name}</h3>
          <p>{subtitle || "Desktop PC"}</p>
        </div>

        <dl className="specs">
          <div>
            <dt>Display</dt>
            <dd>{formatResolution(device.screen.width, device.screen.height)}</dd>
          </div>
          <div>
            <dt>CPU</dt>
            <dd>{device.cores} cores</dd>
          </div>
          <div>
            <dt>Memory</dt>
            <dd>{memory}</dd>
          </div>
        </dl>

        <div className="device-card__foot">
          <p className="device-card__note">
            <span>
              {!device.online
                ? "This PC is offline"
                : device.busy
                  ? "Someone is using this PC"
                  : "Ready to stream"}
            </span>
            <small>
              {!device.online
                ? "Start Relay Agent on that PC to connect."
                : device.busy
                  ? "Connecting will end their session."
                  : "Up to 60 fps · WebRTC video"}
            </small>
          </p>
          <button
            type="button"
            className={`btn ${device.busy ? "btn--outline" : "btn--primary"}`}
            disabled={!device.online}
            onClick={() => onConnect(device)}
          >
            {!device.online ? "Offline" : device.busy ? "Take over" : "Connect"}
            <ArrowRight size={16} />
          </button>
        </div>
      </div>
    </article>
  );
}
