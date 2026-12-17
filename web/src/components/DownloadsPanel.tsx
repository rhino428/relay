import {
  CheckCircle2,
  CircleAlert,
  Download,
  LoaderCircle,
  Monitor,
  Package,
  Server,
  Smartphone,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { downloadFile, listDownloads } from "../lib/api";
import type { DownloadFile } from "../types";

type DownloadMeta = {
  title: string;
  tag: string;
  description: string;
  icon: typeof Package;
};

const DOWNLOAD_ORDER = [
  "Relay-Share.zip",
  "Relay-Agent.exe",
  "Relay-unsigned.ipa",
  "Relay-Server.exe",
];

const DOWNLOAD_META: Record<string, DownloadMeta> = {
  "Relay-Share.zip": {
    title: "Relay Share Pack",
    tag: "Start here",
    description:
      "Everything for a new PC: Relay Agent, Start-Host.bat, the iPhone app and guides. No access codes inside.",
    icon: Package,
  },
  "Relay-Agent.exe": {
    title: "Relay Agent",
    tag: "Windows host",
    description:
      "Host app for a Windows PC. Start it to put that PC online and show its pairing code.",
    icon: Monitor,
  },
  "Relay-unsigned.ipa": {
    title: "Relay for iPhone",
    tag: "iPhone app",
    description:
      "Unsigned iPhone app. Install it with Sideloadly or AltStore using your Apple ID.",
    icon: Smartphone,
  },
  "Relay-Server.exe": {
    title: "Relay Server",
    tag: "Windows server",
    description:
      "Server app for running your own relay. Keep its .env and data folder private.",
    icon: Server,
  },
};

function formatSize(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${bytes} B`;
}

type DownloadsPanelProps = {
  accessKey: string;
};

export function DownloadsPanel({ accessKey }: DownloadsPanelProps) {
  const [files, setFiles] = useState<DownloadFile[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busyName, setBusyName] = useState<string | null>(null);
  const [doneName, setDoneName] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const doneTimer = useRef<number | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const result = await listDownloads(accessKey);
      setFiles(Array.isArray(result.files) ? result.files : []);
    } catch (err) {
      setLoadError(
        err instanceof Error ? err.message : "Could not load downloads.",
      );
    } finally {
      setLoading(false);
    }
  }, [accessKey]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(
    () => () => {
      if (doneTimer.current !== null) window.clearTimeout(doneTimer.current);
    },
    [],
  );

  const handleDownload = async (name: string) => {
    if (busyName) return;
    setBusyName(name);
    setActionError(null);
    setDoneName(null);
    try {
      const blob = await downloadFile(accessKey, name);
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = name;
      link.rel = "noopener";
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
      setDoneName(name);
      if (doneTimer.current !== null) window.clearTimeout(doneTimer.current);
      doneTimer.current = window.setTimeout(() => {
        setDoneName((current) => (current === name ? null : current));
      }, 5000);
    } catch (err) {
      setActionError(
        err instanceof Error ? err.message : "Could not download that file.",
      );
    } finally {
      setBusyName(null);
    }
  };

  const visibleFiles = [...files]
    .filter((file) => DOWNLOAD_META[file.name])
    .sort(
      (left, right) =>
        DOWNLOAD_ORDER.indexOf(left.name) - DOWNLOAD_ORDER.indexOf(right.name),
    );

  return (
    <section
      id="downloads"
      className="panel downloads-panel"
      aria-labelledby="downloads-title"
    >
      <div className="panel__head">
        <div>
          <p className="mono-label">Signed in</p>
          <h2 id="downloads-title">Downloads</h2>
        </div>
        <span className="panel__icon">
          <Download size={18} />
        </span>
      </div>
      <p className="panel__lede">
        Apps and packs for Windows and iPhone. These files are available
        because you signed in. Keep your access code private.
      </p>

      {loading ? (
        <p className="form-message" role="status">
          <LoaderCircle size={14} className="spin" />
          <span>Loading downloads…</span>
        </p>
      ) : loadError ? (
        <div className="downloads-state">
          <p className="form-message form-message--error" role="alert">
            <CircleAlert size={15} />
            <span>{loadError}</span>
          </p>
          <button
            type="button"
            className="btn btn--ghost btn--sm"
            onClick={() => void load()}
          >
            Try again
          </button>
        </div>
      ) : visibleFiles.length === 0 ? (
        <p className="panel-note">
          No download files are on this relay server yet.
        </p>
      ) : (
        <div className="download-grid">
          {visibleFiles.map((file) => {
            const meta = DOWNLOAD_META[file.name];
            const Icon = meta.icon;
            const busy = busyName === file.name;
            const done = doneName === file.name;
            return (
              <article className="download-card" key={file.name}>
                <div className="download-card__head">
                  <span className="download-card__icon">
                    <Icon size={19} />
                  </span>
                  <span className="download-card__tag">{meta.tag}</span>
                </div>
                <div className="download-card__copy">
                  <h3>{meta.title}</h3>
                  <p>{meta.description}</p>
                </div>
                <div className="download-card__foot">
                  <div className="download-card__file">
                    <span>{file.name}</span>
                    <small>{formatSize(file.size)}</small>
                  </div>
                  <button
                    type="button"
                    className="btn btn--primary btn--sm"
                    onClick={() => void handleDownload(file.name)}
                    disabled={busyName !== null}
                    aria-label={`Download ${file.name}`}
                  >
                    {busy ? (
                      <LoaderCircle size={15} className="spin" />
                    ) : done ? (
                      <CheckCircle2 size={15} />
                    ) : (
                      <Download size={15} />
                    )}
                    {busy ? "Preparing" : done ? "Saved" : "Download"}
                  </button>
                </div>
              </article>
            );
          })}
        </div>
      )}

      {actionError ? (
        <p className="form-message form-message--error" role="alert">
          <CircleAlert size={15} />
          <span>{actionError}</span>
        </p>
      ) : null}
    </section>
  );
}
