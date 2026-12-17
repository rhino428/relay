const rawConfiguredRelay = (
  (import.meta.env.VITE_RELAY_URL as string | undefined) ??
  (import.meta.env.VITE_RELAY_SERVER_URL as string | undefined) ??
  ""
).trim();

function withScheme(value: string): string {
  if (value.includes("://")) return value;
  const isLocal = /^(localhost|127\.0\.0\.1)(:|\/|$)/.test(value);
  return `${isLocal ? "http" : "https"}://${value}`;
}

export function relayHttpUrl(): string {
  return rawConfiguredRelay
    ? withScheme(rawConfiguredRelay).replace(/\/+$/, "")
    : "http://localhost:8787";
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
