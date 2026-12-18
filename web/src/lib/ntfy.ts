import type { SignalData } from "../types";

export type RelayEnvelope = {
  v: 1;
  k: "hello" | "register" | "signal";
  from: string;
  to?: string;
  data?: unknown;
};

const encoder = new TextEncoder();

export const NTFY_HEARTBEAT_MS = 15_000;
export const NTFY_ONLINE_TTL_MS = 65_000;

export function normalizeRelayKey(value: string): string {
  let out = "";
  for (const char of value.trim().toUpperCase()) {
    if ((char >= "A" && char <= "Z") || (char >= "0" && char <= "9")) {
      out += char;
    }
  }
  return out;
}

async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", encoder.encode(value));
  let hex = "";
  for (const byte of new Uint8Array(digest)) {
    hex += byte.toString(16).padStart(2, "0");
  }
  return hex;
}

export async function deriveNtfyTopic(key: string): Promise<string> {
  const normalized = normalizeRelayKey(key);
  return `relay-${(await sha256Hex(`relay-v1:${normalized}`)).slice(0, 32)}`;
}

export async function deriveNtfyDeviceTopic(
  pairingCode: string,
): Promise<string> {
  const normalized = normalizeRelayKey(pairingCode);
  return `relay-d-${(await sha256Hex(`relay-device-v1:${normalized}`)).slice(0, 32)}`;
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function base64UrlToBytes(value: string): Uint8Array {
  const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
  const padded = normalized + "=".repeat((4 - (normalized.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

export async function encodeNtfyEnvelope(envelope: RelayEnvelope): Promise<string> {
  const raw = encoder.encode(JSON.stringify(envelope));
  if (typeof CompressionStream !== "undefined") {
    const stream = new Blob([toArrayBuffer(raw)])
      .stream()
      .pipeThrough(new CompressionStream("gzip"));
    const compressed = new Uint8Array(await new Response(stream).arrayBuffer());
    return `gz.${bytesToBase64Url(compressed)}`;
  }
  return `js.${bytesToBase64Url(raw)}`;
}

export async function decodeNtfyEnvelope(
  payload: string,
): Promise<RelayEnvelope | null> {
  try {
    let bytes: Uint8Array;
    if (payload.startsWith("gz.")) {
      const compressed = base64UrlToBytes(payload.slice(3));
      if (typeof DecompressionStream === "undefined") return null;
      const stream = new Blob([toArrayBuffer(compressed)])
        .stream()
        .pipeThrough(new DecompressionStream("gzip"));
      bytes = new Uint8Array(await new Response(stream).arrayBuffer());
    } else if (payload.startsWith("js.")) {
      bytes = base64UrlToBytes(payload.slice(3));
    } else {
      return null;
    }
    const parsed: unknown = JSON.parse(new TextDecoder().decode(bytes));
    if (!parsed || typeof parsed !== "object") return null;
    const record = parsed as Record<string, unknown>;
    if (
      record.v !== 1 ||
      (record.k !== "hello" && record.k !== "register" && record.k !== "signal") ||
      typeof record.from !== "string"
    ) {
      return null;
    }
    return record as RelayEnvelope;
  } catch {
    return null;
  }
}

export function signalDataOf(envelope: RelayEnvelope): SignalData | null {
  if (!envelope.data || typeof envelope.data !== "object") return null;
  return envelope.data as SignalData;
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function publishNtfyEnvelope(
  httpBase: string,
  topic: string,
  payload: string,
): Promise<boolean> {
  if (payload.length > 3900) return false;
  const maxAttempts = 4;
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    try {
      const response = await fetch(`${httpBase}/${encodeURIComponent(topic)}`, {
        method: "POST",
        mode: "cors",
        cache: "no-store",
        headers: { "Content-Type": "text/plain" },
        body: payload,
        signal: controller.signal,
      });
      if (response.ok) return true;
      const retryable = response.status === 429 || response.status >= 500;
      if (!retryable || attempt >= maxAttempts - 1) return false;
      const retryAfter = Number(response.headers.get("retry-after"));
      // ntfy refills at one request every five seconds. A one-second
      // Retry-After hint is too short when the shared bucket is empty.
      const refillMs = response.status === 429 ? 5500 : 1500;
      const hintedMs =
        Number.isFinite(retryAfter) && retryAfter > 0
          ? Math.min(12000, retryAfter * 1000)
          : 0;
      await wait(Math.max(refillMs, hintedMs, 2000 * (attempt + 1)));
    } catch {
      if (attempt >= maxAttempts - 1) return false;
      await wait(2000 * (attempt + 1));
    } finally {
      clearTimeout(timer);
    }
  }
  return false;
}
