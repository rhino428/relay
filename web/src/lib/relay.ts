const rawConfiguredRelay = (
  (import.meta.env.VITE_RELAY_URL as string | undefined) ??
  (import.meta.env.VITE_RELAY_SERVER_URL as string | undefined) ??
  ""
).trim();

const configuredNtfy = (
  (import.meta.env.VITE_NTFY_URL as string | undefined) ?? "https://ntfy.envs.net"
).trim();

export type RelayMode = "normal" | "chromebook";

const buildRelayMode: RelayMode =
  ((import.meta.env.VITE_RELAY_MODE as string | undefined) ?? "")
    .trim()
    .toLowerCase() === "ntfy"
    ? "chromebook"
    : "normal";

export function defaultRelayMode(): RelayMode {
  return buildRelayMode;
}

export function isNtfyMode(mode: RelayMode): boolean {
  return mode === "chromebook";
}

function withScheme(value: string): string {
  if (value.includes("://")) return value;
  const host = value.split(/[/:]/)[0];
  const isLocal = host === "localhost" || host === "127.0.0.1";
  return `${isLocal ? "http" : "https"}://${value}`;
}

const ntfyHttp = withScheme(configuredNtfy || "https://ntfy.envs.net").replace(
  /\/+$/,
  "",
);

export const ntfyHttpBase = ntfyHttp;
export const ntfyWsBase = ntfyHttp.replace(/^http/i, (scheme) =>
  scheme.toLowerCase() === "https" ? "wss" : "ws",
);

export function relayHttpUrl(mode: RelayMode = buildRelayMode): string {
  if (isNtfyMode(mode)) return ntfyHttpBase;
  if (rawConfiguredRelay) return withScheme(rawConfiguredRelay).replace(/\/+$/, "");
  if (
    typeof window !== "undefined" &&
    (window.location.protocol === "http:" || window.location.protocol === "https:")
  ) {
    return window.location.origin;
  }
  return "http://localhost:8787";
}

export function relayApiUrl(): string {
  return relayHttpUrl("normal");
}

export function relayAgentExtraArgs(mode: RelayMode = buildRelayMode): string {
  return isNtfyMode(mode) ? " --transport ntfy" : "";
}

export function relayWebSocketUrl(key: string): string {
  const url = rawConfiguredRelay
    ? new URL(withScheme(rawConfiguredRelay), window.location.href)
    : new URL("/ws", window.location.href);

  if (rawConfiguredRelay) {
    url.protocol =
      url.protocol === "https:" || url.protocol === "wss:" ? "wss:" : "ws:";
    const basePath = url.pathname.replace(/\/+$/, "");
    url.pathname = `${basePath}/ws`;
  } else {
    url.protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
  }

  url.search = "";
  url.hash = "";
  url.searchParams.set("role", "web");
  url.searchParams.set("key", key);
  return url.toString();
}
