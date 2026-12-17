import { useCallback, useEffect, useRef, useState } from "react";
import {
  ntfyHttpBase,
  ntfyWsBase,
  isNtfyMode,
  relayHttpUrl,
  relayWebSocketUrl,
} from "../lib/relay";
import type { RelayMode } from "../lib/relay";
import {
  decodeNtfyEnvelope,
  deriveNtfyTopic,
  encodeNtfyEnvelope,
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

function makeClientId(): string {
  if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
  return `web-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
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
      let retryTimer: number | undefined;
      let activeSocket: WebSocket | null = null;
      let welcomed = false;
      let failures = 0;
      let topic = "";
      let messageQueue: Promise<void> = Promise.resolve();
      const devicesById = new Map<string, Device>();
      if (!ntfyClientIdRef.current) ntfyClientIdRef.current = makeClientId();
      const clientId = ntfyClientIdRef.current;

      setStatus("connecting");
      setDevices([]);
      setIceServers([]);

      const publishEnvelope = (envelope: RelayEnvelope) => {
        const activeTopic = topic || ntfyTopicRef.current;
        if (!activeTopic) return;
        sendQueueRef.current = sendQueueRef.current
          .then(async () => {
            const encoded = await encodeNtfyEnvelope(envelope);
            await publishNtfyEnvelope(ntfyHttpBase, activeTopic, encoded);
          })
          .catch(() => {});
      };

      const scheduleRetry = () => {
        if (stopped) return;
        const delay = Math.min(1000 * Math.max(1, failures), 5000);
        failures += 1;
        retryTimer = window.setTimeout(() => {
          void connect();
        }, delay);
      };

      const handleRaw = async (raw: string) => {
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
          if (Array.isArray(record.iceServers)) {
            const received = record.iceServers.filter((server): server is IceServer => {
              if (!server || typeof server !== "object") return false;
              const urls = (server as { urls?: unknown }).urls;
              return (
                (typeof urls === "string" && urls.length > 0) ||
                (Array.isArray(urls) &&
                  urls.length > 0 &&
                  urls.every((url) => typeof url === "string"))
              );
            });
            if (received.length > 0) {
              setIceServers((current) =>
                JSON.stringify(current) === JSON.stringify(received)
                  ? current
                  : received,
              );
            }
          }
          const next = {
            ...(candidate as Device),
            online: true,
            busy: Boolean(record.busy),
          };
          devicesById.set(next.id, next);
          setDevices(Array.from(devicesById.values()));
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

      const connect = async () => {
        if (stopped) return;
        try {
          if (!topic) topic = await deriveNtfyTopic(key);
          if (stopped) return;
          ntfyTopicRef.current = topic;
          const socket = new WebSocket(`${ntfyWsBase}/${encodeURIComponent(topic)}/ws`);
          activeSocket = socket;
          wsRef.current = socket;
          welcomed = false;

          socket.onopen = () => {
            if (stopped || activeSocket !== socket) return;
            welcomed = true;
            failures = 0;
            setStatus("connected");
            publishEnvelope({ v: 1, k: "hello", from: clientId });
          };

          socket.onmessage = (event) => {
            if (stopped || activeSocket !== socket) return;
            const raw = String(event.data);
            messageQueue = messageQueue.then(() => handleRaw(raw)).catch(() => {});
          };

          socket.onclose = () => {
            if (stopped || activeSocket !== socket) return;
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

      void connect();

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
        ntfyTopicRef.current = "";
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
      const topic = ntfyTopicRef.current;
      if (!socket || socket.readyState !== WebSocket.OPEN || !topic) return false;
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
  };
}
