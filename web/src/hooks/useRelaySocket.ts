import { useCallback, useEffect, useRef, useState } from "react";
import {
  ntfyHttpBase,
  ntfyWsBase,
  isNtfyMode,
  relayHttpUrl,
  relayWebSocketUrl,
} from "../lib/relay";
import type { RelayMode } from "../lib/relay";
import { ApiError, getMe, listDevices } from "../lib/api";
import {
  NTFY_ONLINE_TTL_MS,
  decodeNtfyEnvelope,
  deriveNtfyDeviceTopic,
  deriveNtfyTopic,
  encodeNtfyEnvelope,
  normalizeRelayKey,
  publishNtfyEnvelope,
  signalDataOf,
} from "../lib/ntfy";
import type { RelayEnvelope } from "../lib/ntfy";
import type {
  ConnectionStatus,
  Device,
  IceServer,
  SignalData,
  SignalListener,
  UserInfo,
} from "../types";

type ServerMessage = {
  type?: string;
  code?: string;
  iceServers?: IceServer[];
  devices?: Device[];
  from?: string;
  data?: SignalData;
  target?: string;
  reason?: string;
  user?: UserInfo | null;
  isOwner?: boolean;
  clientId?: string;
};

async function relayServerHealthy(mode: RelayMode): Promise<boolean> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), 2500);
  try {
    const response = await fetch(`${relayHttpUrl(mode)}/api/health`, {
      mode: "cors",
      signal: controller.signal,
    });
    if (!response.ok) return false;
    const data = (await response.json()) as { ok?: boolean };
    return data.ok === true;
  } catch {
    return false;
  } finally {
    window.clearTimeout(timer);
  }
}

function cleanIceServers(value: unknown): IceServer[] {
  if (!Array.isArray(value)) return [];
  return value.filter((server): server is IceServer => {
    if (!server || typeof server !== "object") return false;
    const urls = (server as { urls?: unknown }).urls;
    return (
      (typeof urls === "string" && urls.length > 0) ||
      (Array.isArray(urls) &&
        urls.length > 0 &&
        urls.every((url) => typeof url === "string"))
    );
  });
}

function iceHasTurn(servers: IceServer[]): boolean {
  return servers.some((server) => {
    const urls = Array.isArray(server.urls) ? server.urls : [server.urls];
    return urls.some((url) => {
      const value = url.toLowerCase();
      return value.startsWith("turn:") || value.startsWith("turns:");
    });
  });
}

function makeClientId(): string {
  if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
  return `web-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

const DEVICE_CACHE_PREFIX = "relay.chromebook.devices.v1.";

function readCachedDevices(key: string): Device[] {
  try {
    const raw = window.localStorage.getItem(
      `${DEVICE_CACHE_PREFIX}${normalizeRelayKey(key)}`,
    );
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const devices: Device[] = [];
    for (const value of parsed.slice(0, 20)) {
      if (!value || typeof value !== "object") continue;
      const device = value as Partial<Device>;
      if (
        typeof device.id !== "string" ||
        typeof device.name !== "string" ||
        typeof device.ntfyTopic !== "string" ||
        !/^relay-(?:d-)?[0-9a-f]{32}$/.test(device.ntfyTopic)
      ) {
        continue;
      }
      devices.push({
        id: device.id,
        name: device.name,
        os: typeof device.os === "string" ? device.os : "Desktop",
        hostname: typeof device.hostname === "string" ? device.hostname : "",
        version: typeof device.version === "string" ? device.version : "",
        cpu: typeof device.cpu === "string" ? device.cpu : "",
        gpu: typeof device.gpu === "string" ? device.gpu : "",
        cores: typeof device.cores === "number" ? device.cores : 0,
        memoryGb: typeof device.memoryGb === "number" ? device.memoryGb : 0,
        screen: device.screen ?? { width: 0, height: 0 },
        stream: device.stream ?? { width: 0, height: 0, fps: 0 },
        online: false,
        busy: false,
        permission: device.permission,
        ntfyTopic: device.ntfyTopic,
      });
    }
    return devices;
  } catch {
    return [];
  }
}

function writeCachedDevices(key: string, devices: Map<string, Device>): void {
  try {
    const saved = Array.from(devices.values())
      .filter((device) => typeof device.ntfyTopic === "string" && device.ntfyTopic)
      .slice(0, 20)
      .map((device) => ({
        ...device,
        online: false,
        busy: false,
        ntfyTopic: device.ntfyTopic,
      }));
    const storageKey = `${DEVICE_CACHE_PREFIX}${normalizeRelayKey(key)}`;
    if (saved.length === 0) window.localStorage.removeItem(storageKey);
    else window.localStorage.setItem(storageKey, JSON.stringify(saved));
  } catch {
    // Storage can be unavailable in private windows.
  }
}

export function useRelaySocket(key: string | null, mode: RelayMode) {
  const [status, setStatus] = useState<ConnectionStatus>(key ? "connecting" : "idle");
  const [devices, setDevices] = useState<Device[]>([]);
  const [iceServers, setIceServers] = useState<IceServer[]>([]);
  const [user, setUser] = useState<UserInfo | null>(null);
  const [isOwner, setIsOwner] = useState(false);
  const [clientId, setClientId] = useState("");
  const [generation, setGeneration] = useState(0);

  const wsRef = useRef<WebSocket | null>(null);
  const listenersRef = useRef<Set<SignalListener>>(new Set());
  const ntfyClientIdRef = useRef<string>("");
  const ntfyTopicRef = useRef<string>("");
  const ntfyDeviceTopicsRef = useRef<Map<string, string>>(new Map());
  const ntfyOpenTopicsRef = useRef<Set<string>>(new Set());
  const ntfyRefreshRef = useRef<(() => void) | null>(null);
  const ntfyNotePairedRef = useRef<((device: Device) => void) | null>(null);
  const ntfyPairRef = useRef<((code: string) => Promise<Device>) | null>(null);
  const sendQueueRef = useRef<Promise<void>>(Promise.resolve());

  useEffect(() => {
    if (!key) {
      setStatus("idle");
      setDevices([]);
      setIceServers([]);
      setUser(null);
      setIsOwner(false);
      setClientId("");
      return;
    }

    const ntfyMode = isNtfyMode(mode);

    if (ntfyMode) {
      let stopped = false;
      let authFailed = false;
      let identityVerified = false;
      let apiReachable = false;
      let currentUser: UserInfo | null = null;
      let currentIsOwner = false;
      let retryTimer: number | undefined;
      let presenceTimer: number | undefined;
      let activeSocket: WebSocket | null = null;
      let welcomed = false;
      let failures = 0;
      let topic = "";
      let lastPublished = "";
      let messageQueue: Promise<void> = Promise.resolve();
      const pairedDevices = new Map<string, Device>();
      for (const cached of readCachedDevices(key)) {
        pairedDevices.set(cached.id, cached);
      }
      const ntfyDevices = new Map<
        string,
        { device: Device; busy: boolean; lastSeen: number }
      >();
      const extraSockets = new Map<string, WebSocket>();
      const extraRetryTimers = new Map<string, number>();
      const desiredTopics = new Set<string>();
      const openTopics = new Set<string>();
      const pairTopics = new Set<string>();
      const pendingPairs = new Map<
        string,
        {
          resolve: (device: Device) => void;
          reject: (error: Error) => void;
          timer: number;
        }
      >();
      ntfyDeviceTopicsRef.current = new Map();
      ntfyOpenTopicsRef.current = openTopics;
      if (!ntfyClientIdRef.current) ntfyClientIdRef.current = makeClientId();
      const clientId = ntfyClientIdRef.current;
      setClientId(clientId);

      setStatus("connecting");
      setDevices([]);
      setIceServers([]);
      setUser(null);
      setIsOwner(false);

      const publishDevices = () => {
        const nowMs = Date.now();
        const result: Device[] = [];
        const seen = new Set<string>();
        const onlineRecord = (id: string) => {
          const record = ntfyDevices.get(id);
          return record && nowMs - record.lastSeen <= NTFY_ONLINE_TTL_MS
            ? record
            : null;
        };
        const pushNtfyDevice = (id: string) => {
          if (seen.has(id)) return;
          const record = onlineRecord(id);
          if (!record) return;
          seen.add(id);
          result.push({
            ...record.device,
            online: true,
            busy: record.busy,
          });
        };

        if (apiReachable && (currentUser || currentIsOwner)) {
          for (const [id, base] of pairedDevices) {
            seen.add(id);
            const record = onlineRecord(id);
            result.push(
              record
                ? {
                    ...base,
                    ...record.device,
                    online: true,
                    busy: record.busy,
                  }
                : {
                    ...base,
                    online: Boolean(base.online),
                    busy: Boolean(base.busy),
                  },
            );
          }
          // The master owner key sees every online host that shares its key.
          if (currentIsOwner && !currentUser) {
            for (const id of ntfyDevices.keys()) pushNtfyDevice(id);
          }
        } else {
          // If the relay API is unreachable, show cached paired PCs so their
          // device topics stay subscribed and they can reconnect through ntfy.
          for (const [id, base] of pairedDevices) {
            seen.add(id);
            const record = onlineRecord(id);
            result.push(
              record
                ? {
                    ...base,
                    ...record.device,
                    online: true,
                    busy: record.busy,
                  }
                : { ...base, online: false, busy: false },
            );
          }
          for (const id of ntfyDevices.keys()) pushNtfyDevice(id);
        }

        const signature = JSON.stringify(result);
        if (signature === lastPublished) return;
        lastPublished = signature;
        setDevices(result);
      };

      const mergeServerDevices = (devices: Device[]) => {
        for (const device of devices) {
          if (!device || typeof device.id !== "string") continue;
          const existing = pairedDevices.get(device.id);
          const ntfyTopic =
            (typeof device.ntfyTopic === "string" && device.ntfyTopic) ||
            (typeof existing?.ntfyTopic === "string" && existing.ntfyTopic) ||
            undefined;
          pairedDevices.set(device.id, {
            ...(existing ?? {}),
            ...device,
            ...(ntfyTopic ? { ntfyTopic } : {}),
          });
        }
      };

      const refreshPairedDevices = () => {
        if (stopped || authFailed || !apiReachable) return;
        void (async () => {
          try {
            const response = await listDevices(key);
            if (stopped) return;
            mergeServerDevices(
              Array.isArray(response.devices) ? response.devices : [],
            );
            syncDeviceTopics();
            publishDevices();
          } catch (err) {
            if (
              !stopped &&
              err instanceof ApiError &&
              (err.status === 401 || err.status === 403)
            ) {
              authFailed = true;
              setStatus("unauthorized");
              setDevices([]);
              setUser(null);
              setIsOwner(false);
              try {
                activeSocket?.close();
              } catch {
                // The socket was already closed.
              }
            }
          }
        })();
      };

      const notePairedDevice = (device: Device) => {
        if (stopped || !device || typeof device.id !== "string") return;
        pairedDevices.set(device.id, {
          ...(pairedDevices.get(device.id) ?? {}),
          ...device,
          online: false,
        });
        syncDeviceTopics();
        publishDevices();
        refreshPairedDevices();
      };

      ntfyRefreshRef.current = refreshPairedDevices;
      ntfyNotePairedRef.current = notePairedDevice;

      const publishEnvelopeTo = (
        targetTopic: string,
        envelope: RelayEnvelope,
      ) => {
        if (!targetTopic) return;
        sendQueueRef.current = sendQueueRef.current
          .then(async () => {
            const encoded = await encodeNtfyEnvelope(envelope);
            await publishNtfyEnvelope(ntfyHttpBase, targetTopic, encoded);
          })
          .catch(() => {});
      };

      const publishEnvelopeNow = (
        targetTopic: string,
        envelope: RelayEnvelope,
      ) => {
        if (!targetTopic) return;
        void (async () => {
          try {
            const encoded = await encodeNtfyEnvelope(envelope);
            if (stopped) return;
            await publishNtfyEnvelope(ntfyHttpBase, targetTopic, encoded);
          } catch {
            // Hello messages are best effort.
          }
        })();
      };

      const subscribeTopic = (targetTopic: string) => {
        if (stopped || !targetTopic || targetTopic === ntfyTopicRef.current) return;
        if (!desiredTopics.has(targetTopic) || extraSockets.has(targetTopic)) return;
        let socket: WebSocket;
        try {
          socket = new WebSocket(
            `${ntfyWsBase}/${encodeURIComponent(targetTopic)}/ws`,
          );
        } catch {
          return;
        }
        extraSockets.set(targetTopic, socket);
        const current = socket;
        current.onopen = () => {
          if (stopped || extraSockets.get(targetTopic) !== current) return;
          openTopics.add(targetTopic);
          publishEnvelopeNow(targetTopic, { v: 1, k: "hello", from: clientId });
        };
        current.onmessage = (event) => {
          if (stopped || extraSockets.get(targetTopic) !== current) return;
          const raw = String(event.data);
          messageQueue = messageQueue
            .then(() => handleRaw(raw, targetTopic))
            .catch(() => {});
        };
        current.onclose = () => {
          openTopics.delete(targetTopic);
          if (extraSockets.get(targetTopic) === current) {
            extraSockets.delete(targetTopic);
          }
          if (stopped || !desiredTopics.has(targetTopic)) return;
          const timer = window.setTimeout(() => {
            extraRetryTimers.delete(targetTopic);
            if (!stopped && desiredTopics.has(targetTopic)) {
              subscribeTopic(targetTopic);
            }
          }, 5000);
          extraRetryTimers.set(targetTopic, timer);
        };
        current.onerror = () => {
          // onclose follows and schedules a retry.
        };
      };

      const syncDeviceTopics = () => {
        if (stopped) return;
        const desired = new Set<string>();
        const nextDeviceTopics = new Map<string, string>();
        for (const [id, device] of pairedDevices) {
          const rawTopic = device.ntfyTopic;
          if (typeof rawTopic !== "string" || !rawTopic) continue;
          nextDeviceTopics.set(id, rawTopic);
          // A device found on this user's own topic uses the main socket.
          if (
            rawTopic.startsWith("relay-d-") &&
            rawTopic !== ntfyTopicRef.current
          ) {
            desired.add(rawTopic);
          }
        }
        for (const pairTopic of pairTopics) {
          if (pairTopic && pairTopic !== ntfyTopicRef.current) {
            desired.add(pairTopic);
          }
        }
        ntfyDeviceTopicsRef.current = nextDeviceTopics;
        writeCachedDevices(key, pairedDevices);
        desiredTopics.clear();
        for (const value of desired) desiredTopics.add(value);
        for (const [value, ws] of Array.from(extraSockets.entries())) {
          if (desiredTopics.has(value)) continue;
          extraSockets.delete(value);
          openTopics.delete(value);
          try {
            ws.close();
          } catch {
            // The socket was already closed.
          }
        }
        for (const value of Array.from(extraRetryTimers.keys())) {
          if (desiredTopics.has(value)) continue;
          const timer = extraRetryTimers.get(value);
          if (timer !== undefined) window.clearTimeout(timer);
          extraRetryTimers.delete(value);
        }
        for (const value of desiredTopics) subscribeTopic(value);
      };

      const scheduleRetry = () => {
        if (stopped) return;
        const delay = Math.min(1000 * Math.max(1, failures), 15000);
        failures += 1;
        retryTimer = window.setTimeout(() => {
          void connect();
        }, delay);
      };

      const loadIdentity = async (): Promise<boolean> => {
        try {
          const me = await getMe(key);
          if (stopped) return false;
          currentUser = me.user && typeof me.user === "object" ? me.user : null;
          currentIsOwner = Boolean(me.isOwner);
          apiReachable = true;
          identityVerified = true;
          setUser(currentUser);
          setIsOwner(currentIsOwner);
          const servers = cleanIceServers(me.iceServers);
          if (servers.length > 0) {
            setIceServers((current) =>
              JSON.stringify(current) === JSON.stringify(servers)
                ? current
                : servers,
            );
          }
          try {
            const response = await listDevices(key);
            if (stopped) return false;
            mergeServerDevices(
              Array.isArray(response.devices) ? response.devices : [],
            );
          } catch (err) {
            if (
              err instanceof ApiError &&
              (err.status === 401 || err.status === 403)
            ) {
              throw err;
            }
            // Keep ntfy linking usable if the device list request fails.
          }
          syncDeviceTopics();
          publishDevices();
          return true;
        } catch (err) {
          if (stopped) return false;
          if (
            err instanceof ApiError &&
            (err.status === 401 || err.status === 403)
          ) {
            authFailed = true;
            identityVerified = false;
            setStatus("unauthorized");
            setDevices([]);
            setUser(null);
            setIsOwner(false);
            return false;
          }
          // A blocked or offline relay API must not stop the ntfy link.
          apiReachable = false;
          identityVerified = false;
          currentUser = null;
          currentIsOwner = false;
          setUser(null);
          setIsOwner(false);
          syncDeviceTopics();
          publishDevices();
          return true;
        }
      };

      const handleRaw = async (raw: string, sourceTopic = "") => {
        let frame: { event?: string; message?: unknown };
        try {
          frame = JSON.parse(raw) as { event?: string; message?: unknown };
        } catch {
          return;
        }
        if (frame.event !== "message" || typeof frame.message !== "string") return;
        const envelope = await decodeNtfyEnvelope(frame.message);
        if (!envelope || envelope.from === clientId) return;

        if (envelope.k === "register") {
          const data = envelope.data;
          if (!data || typeof data !== "object") return;
          const record = data as {
            device?: unknown;
            busy?: unknown;
            iceServers?: unknown;
          };
          const rawDevice = record.device;
          if (!rawDevice || typeof rawDevice !== "object") return;
          const candidate = rawDevice as Partial<Device>;
          if (typeof candidate.id !== "string" || typeof candidate.name !== "string") {
            return;
          }
          const received = cleanIceServers(record.iceServers);
          if (received.length > 0) {
            setIceServers((current) => {
              // Never let a STUN-only host registration remove the TURN relay
              // settings that the relay server gave this browser.
              if (iceHasTurn(current) && !iceHasTurn(received)) return current;
              return JSON.stringify(current) === JSON.stringify(received)
                ? current
                : received;
            });
          }
          const base = pairedDevices.get(candidate.id);
          const pairTopic = sourceTopic.startsWith("relay-d-")
            ? sourceTopic
            : undefined;
          const nextTopic =
            base?.ntfyTopic ||
            (typeof candidate.ntfyTopic === "string" && candidate.ntfyTopic
              ? candidate.ntfyTopic
              : undefined) ||
            pairTopic ||
            sourceTopic ||
            undefined;
          const next = {
            ...(base ?? {}),
            ...(candidate as Device),
            online: true,
            busy: Boolean(record.busy),
            ...(nextTopic ? { ntfyTopic: nextTopic } : {}),
          } as Device;
          ntfyDevices.set(next.id, {
            device: next,
            busy: Boolean(record.busy),
            lastSeen: Date.now(),
          });
          const pending = pairTopic ? pendingPairs.get(pairTopic) : undefined;
          if (pending && pairTopic) {
            window.clearTimeout(pending.timer);
            pendingPairs.delete(pairTopic);
            pairTopics.delete(pairTopic);
            pairedDevices.set(next.id, next);
            syncDeviceTopics();
            publishDevices();
            pending.resolve(next);
            return;
          }
          const known = pairedDevices.get(next.id);
          // Remember a PC found through ntfy so it stays in the list when offline.
          pairedDevices.set(next.id, { ...next, online: false });
          if (!known || known.ntfyTopic !== next.ntfyTopic) {
            syncDeviceTopics();
          }
          publishDevices();
          return;
        }

        if (envelope.k === "signal" && envelope.to === clientId) {
          if (typeof envelope.from !== "string") return;
          const data = signalDataOf(envelope);
          if (!data) return;
          for (const listener of listenersRef.current) {
            listener(envelope.from, data);
          }
        }
      };

      const pairWithLocalCode = async (code: string): Promise<Device> => {
        if (stopped || authFailed) {
          throw new Error("Relay is not ready. Reload the page and try again.");
        }
        const normalized = normalizeRelayKey(code);
        if (normalized.length < 4) {
          throw new Error("Enter the pairing code shown on the host PC.");
        }
        if (!topic) topic = await deriveNtfyTopic(key);
        if (stopped) {
          throw new Error("Relay closed. Reload the page and try again.");
        }
        ntfyTopicRef.current = topic;
        const pairTopic = await deriveNtfyDeviceTopic(code);
        if (stopped) {
          throw new Error("Relay closed. Reload the page and try again.");
        }
        return await new Promise<Device>((resolve, reject) => {
          const existing = pendingPairs.get(pairTopic);
          if (existing) {
            window.clearTimeout(existing.timer);
            pendingPairs.delete(pairTopic);
            pairTopics.delete(pairTopic);
          }
          const timer = window.setTimeout(() => {
            const current = pendingPairs.get(pairTopic);
            if (current && current.timer === timer) {
              pendingPairs.delete(pairTopic);
              pairTopics.delete(pairTopic);
              syncDeviceTopics();
              reject(
                new Error(
                  "No PC answered that code. Check the code and make sure Relay Agent is open on the PC.",
                ),
              );
            }
          }, 12000);
          pendingPairs.set(pairTopic, { resolve, reject, timer });
          pairTopics.add(pairTopic);
          syncDeviceTopics();
          const pairSocket = extraSockets.get(pairTopic);
          if (pairSocket && pairSocket.readyState === WebSocket.OPEN) {
            publishEnvelopeNow(pairTopic, { v: 1, k: "hello", from: clientId });
          }
        });
      };
      ntfyPairRef.current = pairWithLocalCode;

      const connect = async () => {
        if (stopped || authFailed) return;
        try {
          if (!topic) topic = await deriveNtfyTopic(key);
          if (stopped || authFailed) return;
          ntfyTopicRef.current = topic;
          if (!identityVerified) void loadIdentity();
          const socket = new WebSocket(`${ntfyWsBase}/${encodeURIComponent(topic)}/ws`);
          activeSocket = socket;
          wsRef.current = socket;
          welcomed = false;

          socket.onopen = () => {
            if (stopped || activeSocket !== socket) return;
            welcomed = true;
            failures = 0;
            openTopics.add(topic);
            setStatus("connected");
            setClientId(clientId);
            publishEnvelopeNow(topic, { v: 1, k: "hello", from: clientId });
          };

          socket.onmessage = (event) => {
            if (stopped || activeSocket !== socket) return;
            const raw = String(event.data);
            messageQueue = messageQueue
              .then(() => handleRaw(raw, topic))
              .catch(() => {});
          };

          socket.onclose = () => {
            if (stopped || activeSocket !== socket) return;
            openTopics.delete(topic);
            activeSocket = null;
            if (wsRef.current === socket) wsRef.current = null;
            if (!welcomed) setStatus("offline");
            scheduleRetry();
          };

          socket.onerror = () => {
            // onclose always follows and handles the retry.
          };
        } catch {
          if (!stopped) {
            setStatus("offline");
            scheduleRetry();
          }
        }
      };

      syncDeviceTopics();
      publishDevices();
      presenceTimer = window.setInterval(publishDevices, 5000);
      void connect();

      return () => {
        stopped = true;
        if (retryTimer !== undefined) window.clearTimeout(retryTimer);
        if (presenceTimer !== undefined) window.clearInterval(presenceTimer);
        if (activeSocket) {
          activeSocket.onmessage = null;
          activeSocket.onclose = null;
          activeSocket.onerror = null;
          try {
            activeSocket.close();
          } catch {
            // The socket was already closed.
          }
        }
        if (wsRef.current === activeSocket) wsRef.current = null;
        for (const timer of extraRetryTimers.values()) window.clearTimeout(timer);
        extraRetryTimers.clear();
        for (const ws of extraSockets.values()) {
          ws.onmessage = null;
          ws.onclose = null;
          ws.onerror = null;
          try {
            ws.close();
          } catch {
            // The socket was already closed.
          }
        }
        extraSockets.clear();
        openTopics.clear();
        desiredTopics.clear();
        for (const pending of pendingPairs.values()) {
          window.clearTimeout(pending.timer);
          pending.reject(new Error("Relay closed."));
        }
        pendingPairs.clear();
        pairTopics.clear();
        ntfyDeviceTopicsRef.current = new Map();
        ntfyTopicRef.current = "";
        ntfyRefreshRef.current = null;
        ntfyNotePairedRef.current = null;
        ntfyPairRef.current = null;
        sendQueueRef.current = Promise.resolve();
      };
    }

    let stopped = false;
    let closedByAuth = false;
    let welcomed = false;
    let failures = 0;
    let retryTimer: number | undefined;
    let activeSocket: WebSocket | null = null;

    setStatus("connecting");
    setDevices([]);
    setIceServers([]);

    const scheduleRetry = () => {
      setStatus("offline");
      const delay = Math.min(1000 * Math.max(1, failures), 5000);
      failures += 1;
      retryTimer = window.setTimeout(connect, delay);
    };

    const connect = () => {
      if (stopped) return;
      closedByAuth = false;
      welcomed = false;

      const socket = new WebSocket(relayWebSocketUrl(key));
      activeSocket = socket;
      wsRef.current = socket;

      socket.onmessage = (event) => {
        if (stopped) return;
        let message: ServerMessage;
        try {
          message = JSON.parse(String(event.data)) as ServerMessage;
        } catch {
          return;
        }

        switch (message.type) {
          case "welcome":
            welcomed = true;
            failures = 0;
            setIceServers(
              Array.isArray(message.iceServers) ? message.iceServers : [],
            );
            setDevices(Array.isArray(message.devices) ? message.devices : []);
            setUser(message.user && typeof message.user === "object" ? message.user : null);
            setIsOwner(Boolean(message.isOwner));
            setClientId(typeof message.clientId === "string" ? message.clientId : "");
            setStatus("connected");
            break;
          case "account":
            setUser(
              message.user && typeof message.user === "object"
                ? message.user
                : null,
            );
            setIsOwner(Boolean(message.isOwner));
            if (Array.isArray(message.devices)) setDevices(message.devices);
            break;
          case "devices":
            if (Array.isArray(message.devices)) setDevices(message.devices);
            break;
          case "signal":
            if (
              typeof message.from === "string" &&
              message.data &&
              typeof message.data === "object"
            ) {
              for (const listener of listenersRef.current) {
                listener(message.from, message.data);
              }
            }
            break;
          case "signal-error":
            if (message.reason === "offline" && typeof message.target === "string") {
              const target = message.target;
              setDevices((current) => current.filter((device) => device.id !== target));
            }
            break;
          case "error":
            if (message.code === "unauthorized") {
              closedByAuth = true;
              setStatus("unauthorized");
              setDevices([]);
            }
            break;
          default:
            break;
        }
      };

      socket.onclose = (event) => {
        if (wsRef.current === socket) wsRef.current = null;
        if (stopped) return;

        if (event.code === 4001 || closedByAuth) {
          closedByAuth = true;
          setStatus("unauthorized");
          setDevices([]);
          return;
        }

        // Some tunnels drop the server's rejection when a key is invalid.
        // After a second failed attempt, a healthy server means the link was
        // refused. Keep the saved key so the user can edit it and try again.
        if (!welcomed && failures >= 1 && event.code !== 1000) {
          void (async () => {
            const healthy = await relayServerHealthy(mode);
            if (stopped || wsRef.current !== null) return;
            if (healthy) {
              setStatus("rejected");
              setDevices([]);
              return;
            }
            scheduleRetry();
          })();
          return;
        }

        scheduleRetry();
      };

      socket.onerror = () => {
        // onclose always follows, and handles the retry.
      };
    };

    connect();

    return () => {
      stopped = true;
      if (retryTimer !== undefined) window.clearTimeout(retryTimer);
      if (activeSocket) {
        activeSocket.onmessage = null;
        activeSocket.onclose = null;
        activeSocket.onerror = null;
        try {
          activeSocket.close();
        } catch {
          // The socket was already closed.
        }
      }
      if (wsRef.current === activeSocket) wsRef.current = null;
    };
  }, [key, generation, mode]);

  const subscribe = useCallback((listener: SignalListener) => {
    listenersRef.current.add(listener);
    return () => {
      listenersRef.current.delete(listener);
    };
  }, []);

  const sendSignal = useCallback((target: string, data: SignalData) => {
    const socket = wsRef.current;
    if (isNtfyMode(mode)) {
      const primaryTopic = ntfyTopicRef.current;
      const topic = ntfyDeviceTopicsRef.current.get(target) || primaryTopic;
      if (!primaryTopic || !topic || !ntfyOpenTopicsRef.current.has(topic)) {
        return false;
      }
      const envelope: RelayEnvelope = {
        v: 1,
        k: "signal",
        from: ntfyClientIdRef.current,
        to: target,
        data,
      };
      sendQueueRef.current = sendQueueRef.current
        .then(async () => {
          const encoded = await encodeNtfyEnvelope(envelope);
          await publishNtfyEnvelope(ntfyHttpBase, topic, encoded);
        })
        .catch(() => {});
      return true;
    }
    if (!socket || socket.readyState !== WebSocket.OPEN) return false;
    try {
      socket.send(JSON.stringify({ type: "signal", target, data }));
      return true;
    } catch {
      return false;
    }
  }, [mode]);

  const refreshDevices = useCallback(() => {
    ntfyRefreshRef.current?.();
  }, []);

  const refreshAccount = useCallback(async () => {
    if (!key) return;
    try {
      const me = await getMe(key);
      setUser(me.user && typeof me.user === "object" ? me.user : null);
      setIsOwner(Boolean(me.isOwner));
      const response = await listDevices(key);
      if (Array.isArray(response.devices)) setDevices(response.devices);
      ntfyRefreshRef.current?.();
    } catch (err) {
      if (err instanceof ApiError && (err.status === 401 || err.status === 403)) {
        setStatus("unauthorized");
        setDevices([]);
        setUser(null);
        setIsOwner(false);
      }
    }
  }, [key]);

  const notePairedDevice = useCallback((device: Device) => {
    ntfyNotePairedRef.current?.(device);
  }, []);

  const pairWithNtfyCode = useCallback((code: string) => {
    const pair = ntfyPairRef.current;
    if (!pair) {
      return Promise.reject(
        new Error("Pairing is not ready. Reload the page and try again."),
      );
    }
    return pair(code);
  }, []);

  const reconnect = useCallback(() => {
    setGeneration((value) => value + 1);
  }, []);

  return {
    status,
    devices,
    iceServers,
    user,
    isOwner,
    clientId,
    subscribe,
    sendSignal,
    reconnect,
    refreshDevices,
    refreshAccount,
    notePairedDevice,
    pairWithNtfyCode,
  };
}
