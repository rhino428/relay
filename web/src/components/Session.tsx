import {
  ArrowLeft,
  CircleAlert,
  Gamepad2,
  LoaderCircle,
  Maximize2,
  Minimize2,
  Monitor,
  MousePointer2,
  RefreshCw,
  X,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import type { MouseEvent as ReactMouseEvent } from "react";
import type {
  ConnectionStatus,
  Device,
  IceServer,
  SignalData,
  SignalListener,
} from "../types";

type SessionProps = {
  device: Device;
  iceServers: IceServer[];
  relayStatus: ConnectionStatus;
  sendSignal: (target: string, data: SignalData) => boolean;
  subscribe: (listener: SignalListener) => () => void;
  onExit: () => void;
};

type Phase = "starting" | "live" | "error";
type MouseMode = "desktop" | "game";

const DEFAULT_ICE_SERVERS: IceServer[] = [
  { urls: ["stun:stun.l.google.com:19302", "stun:stun.cloudflare.com:3478"] },
];

const FPS_OPTIONS = [60, 30, 20] as const;

const SPECIAL_VK: Record<string, number> = {
  Backspace: 8,
  Tab: 9,
  Enter: 13,
  NumpadEnter: 13,
  ShiftLeft: 16,
  ShiftRight: 16,
  ControlLeft: 17,
  ControlRight: 17,
  AltLeft: 18,
  AltRight: 18,
  Pause: 19,
  CapsLock: 20,
  Escape: 27,
  Space: 32,
  PageUp: 33,
  PageDown: 34,
  End: 35,
  Home: 36,
  ArrowLeft: 37,
  ArrowUp: 38,
  ArrowRight: 39,
  ArrowDown: 40,
  PrintScreen: 44,
  Insert: 45,
  Delete: 46,
  MetaLeft: 91,
  MetaRight: 92,
  ContextMenu: 93,
  NumpadMultiply: 106,
  NumpadAdd: 107,
  NumpadSubtract: 109,
  NumpadDecimal: 110,
  NumpadDivide: 111,
  NumLock: 144,
  ScrollLock: 145,
  Semicolon: 186,
  Equal: 187,
  Comma: 188,
  Minus: 189,
  Period: 190,
  Slash: 191,
  Backquote: 192,
  BracketLeft: 219,
  Backslash: 220,
  BracketRight: 221,
  Quote: 222,
  IntlBackslash: 226,
};

for (let digit = 0; digit <= 9; digit += 1) {
  SPECIAL_VK[`Numpad${digit}`] = 96 + digit;
}
for (let index = 1; index <= 12; index += 1) {
  SPECIAL_VK[`F${index}`] = 111 + index;
}

function virtualKey(event: KeyboardEvent): number {
  const { code } = event;
  const special = SPECIAL_VK[code];
  if (special) return special;
  if (code.startsWith("Key") && code.length === 4) return code.charCodeAt(3);
  if (code.startsWith("Digit") && code.length === 6) return code.charCodeAt(5);
  return event.keyCode > 0 ? event.keyCode : 0;
}

function waitForIceGathering(
  pc: RTCPeerConnection,
  timeoutMs: number,
): Promise<void> {
  if (pc.iceGatheringState === "complete") return Promise.resolve();

  return new Promise((resolve) => {
    let finished = false;
    let timer = 0;

    const finish = () => {
      if (finished) return;
      finished = true;
      window.clearTimeout(timer);
      pc.removeEventListener("icegatheringstatechange", handleStateChange);
      pc.removeEventListener("icecandidate", handleCandidate);
      resolve();
    };

    const handleStateChange = () => {
      if (pc.iceGatheringState === "complete") finish();
    };

    const handleCandidate = (event: RTCPeerConnectionIceEvent) => {
      if (!event.candidate) finish();
    };

    timer = window.setTimeout(finish, timeoutMs);
    pc.addEventListener("icegatheringstatechange", handleStateChange);
    pc.addEventListener("icecandidate", handleCandidate);
    handleStateChange();
  });
}

type VideoArea = {
  left: number;
  top: number;
  width: number;
  height: number;
};

export function Session({
  device,
  iceServers,
  relayStatus,
  sendSignal,
  subscribe,
  onExit,
}: SessionProps) {
  const sessionRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLButtonElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const pcRef = useRef<RTCPeerConnection | null>(null);
  const dcRef = useRef<RTCDataChannel | null>(null);
  const frameRef = useRef<HTMLImageElement>(null);
  const transportRef = useRef<"direct" | "relay">("direct");
  const frameSizeRef = useRef<{ width: number; height: number } | null>(null);
  const relayFramesRef = useRef(0);
  const relayFpsTimeRef = useRef(0);

  const [phase, setPhase] = useState<Phase>("starting");
  const phaseRef = useRef<Phase>("starting");

  const [errorTitle, setErrorTitle] = useState("");
  const [errorDetail, setErrorDetail] = useState("");
  const [attempt, setAttempt] = useState(0);

  const [videoReady, setVideoReady] = useState(false);
  const [controlOpen, setControlOpen] = useState(false);
  const [connState, setConnState] =
    useState<RTCPeerConnectionState>("new");
  const [transport, setTransport] = useState<"direct" | "relay">("direct");
  const [frameSize, setFrameSize] = useState<{
    width: number;
    height: number;
  } | null>(null);

  const [fpsMode, setFpsMode] = useState(30);
  const fpsModeRef = useRef(30);

  const [mouseMode, setMouseMode] = useState<MouseMode>("desktop");
  const mouseModeRef = useRef<MouseMode>("desktop");

  const [locked, setLocked] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const [ping, setPing] = useState<number | null>(null);
  const [fps, setFps] = useState<number | null>(null);
  const [resolution, setResolution] = useState<{
    width: number;
    height: number;
  } | null>(null);
  const [showHint, setShowHint] = useState(false);

  const pressedButtonsRef = useRef<Set<number>>(new Set());
  const heldKeysRef = useRef<Set<number>>(new Set());
  const wheelAccRef = useRef({ x: 0, y: 0 });
  const pendingMoveRef = useRef<{ x: number; y: number } | null>(null);
  const moveRafRef = useRef<number | null>(null);
  const lastPongRef = useRef(0);
  const lastTouchRef = useRef(0);

  // Keep the ICE list from when the session opened. A signaling reconnect must
  // not restart a working peer link.
  const rtcIceServersRef = useRef<IceServer[]>(
    iceServers.length > 0 ? iceServers : DEFAULT_ICE_SERVERS,
  );

  const updatePhase = useCallback((next: Phase) => {
    phaseRef.current = next;
    setPhase(next);
  }, []);

  const setTransportMode = useCallback((next: "direct" | "relay") => {
    transportRef.current = next;
    setTransport(next);
  }, []);

  /* ---------------------------------------------------------------- */
  /*  Peer connection                                                  */
  /* ---------------------------------------------------------------- */

  useEffect(() => {
    let disposed = false;
    let pc: RTCPeerConnection | null = null;
    let dc: RTCDataChannel | null = null;
    let unsubscribe: (() => void) | null = null;
    let pingTimer = 0;
    let deadline = 0;
    let fallbackStarted = false;
    let fallbackTimer = 0;
    let relayDeadline = 0;

    setVideoReady(false);
    setControlOpen(false);
    setConnState("new");
    setPing(null);
    setFps(null);
    setResolution(null);
    updatePhase("starting");
    setTransportMode("direct");
    frameSizeRef.current = null;
    setFrameSize(null);
    relayFramesRef.current = 0;
    relayFpsTimeRef.current = 0;
    if (frameRef.current) frameRef.current.removeAttribute("src");

    pressedButtonsRef.current.clear();
    heldKeysRef.current.clear();
    wheelAccRef.current = { x: 0, y: 0 };
    pendingMoveRef.current = null;
    lastPongRef.current = 0;
    if (moveRafRef.current !== null) {
      cancelAnimationFrame(moveRafRef.current);
      moveRafRef.current = null;
    }

    const endWithError = (title: string, detail: string) => {
      if (disposed || phaseRef.current === "error") return;
      window.clearTimeout(fallbackTimer);
      window.clearTimeout(relayDeadline);
      updatePhase("error");
      setErrorTitle(title);
      setErrorDetail(detail);
      setPing(null);
      setFps(null);
      try {
        dcRef.current?.close();
      } catch {
        // The channel was already closed.
      }
    };

    try {
      pc = new RTCPeerConnection({
        iceServers: rtcIceServersRef.current,
      });
    } catch (error) {
      endWithError(
        "Could not open a video link",
        error instanceof Error
          ? error.message
          : "This browser does not support WebRTC.",
      );
      return;
    }

    const connection = pc;
    pcRef.current = connection;

    const startRelayFallback = () => {
      if (disposed || fallbackStarted || phaseRef.current === "live") return;
      fallbackStarted = true;
      window.clearTimeout(deadline);
      window.clearTimeout(fallbackTimer);
      try {
        dcRef.current?.close();
      } catch {
        // The channel was already closed.
      }
      connection.onconnectionstatechange = null;
      connection.ontrack = null;
      try {
        connection.close();
      } catch {
        // The connection was already closed.
      }
      if (pcRef.current === connection) pcRef.current = null;
      setVideoReady(false);
      setControlOpen(false);
      setFps(null);
      setTransportMode("relay");
      const sent = sendSignal(device.id, {
        type: "stream",
        fps: fpsModeRef.current,
      });
      if (!sent) {
        endWithError(
          "Relay is reconnecting",
          "The relay server is not reachable right now. Wait a moment, then try again.",
        );
        return;
      }
      relayDeadline = window.setTimeout(() => {
        if (disposed || phaseRef.current !== "starting") return;
        endWithError(
          "Connection lost",
          "The link to your PC did not open. Make sure the PC is on and Relay is running, then try again.",
        );
      }, 15_000);
    };

    // The browser only receives video. The host agent adds the matching
    // send-only track when it answers.
    connection.addTransceiver("video", { direction: "recvonly" });

    dc = connection.createDataChannel("control", { ordered: true });
    dcRef.current = dc;

    dc.onopen = () => {
      if (disposed) return;
      setControlOpen(true);
      try {
        dc?.send(JSON.stringify({ t: "s", fps: fpsModeRef.current }));
      } catch {
        // Settings are sent again when the user changes them.
      }
    };

    dc.onmessage = (event) => {
      if (disposed) return;
      let message: { t?: string; ts?: number };
      try {
        message = JSON.parse(String(event.data)) as { t?: string; ts?: number };
      } catch {
        return;
      }
      if (message.t === "p" && typeof message.ts === "number") {
        lastPongRef.current = performance.now();
        setPing(Math.max(1, Math.round(performance.now() - message.ts)));
      }
    };

    connection.ontrack = (event) => {
      if (disposed) return;
      const video = videoRef.current;
      if (!video) return;
      const stream = event.streams[0] ?? new MediaStream([event.track]);
      video.srcObject = stream;
      void video.play().catch(() => {
        // The video is muted, so autoplay normally succeeds.
      });
    };

    connection.onconnectionstatechange = () => {
      if (disposed) return;
      setConnState(connection.connectionState);
      if (connection.connectionState === "failed") {
        startRelayFallback();
      }
    };

    unsubscribe = subscribe((from, data) => {
      if (disposed || from !== device.id) return;
      if (data.type === "answer" && typeof data.sdp === "string") {
        if (fallbackStarted) return;
        void connection
          .setRemoteDescription({ type: "answer", sdp: data.sdp })
          .catch(() => {
            startRelayFallback();
          });
      } else if (data.type === "frame" && typeof data.image === "string") {
        window.clearTimeout(relayDeadline);
        if (transportRef.current !== "relay") setTransportMode("relay");
        const width = typeof data.width === "number" ? data.width : 0;
        const height = typeof data.height === "number" ? data.height : 0;
        if (
          width > 0 &&
          height > 0 &&
          (!frameSizeRef.current ||
            frameSizeRef.current.width !== width ||
            frameSizeRef.current.height !== height)
        ) {
          frameSizeRef.current = { width, height };
          setFrameSize({ width, height });
        }
        const image = frameRef.current;
        if (image) image.src = `data:image/jpeg;base64,${data.image}`;
        const now = performance.now();
        relayFramesRef.current += 1;
        if (relayFpsTimeRef.current === 0) {
          relayFpsTimeRef.current = now;
        } else if (now - relayFpsTimeRef.current >= 1000) {
          setFps(
            Math.round(
              (relayFramesRef.current * 1000) / (now - relayFpsTimeRef.current),
            ),
          );
          relayFramesRef.current = 0;
          relayFpsTimeRef.current = now;
        }
        if (phaseRef.current === "starting") updatePhase("live");
        sendSignal(device.id, { type: "ack" });
      } else if (data.type === "pong" && typeof data.ts === "number") {
        lastPongRef.current = performance.now();
        setPing(Math.max(1, Math.round(performance.now() - data.ts)));
      } else if (data.type === "bye") {
        endWithError(
          "Session ended",
          typeof data.reason === "string" && data.reason
            ? data.reason
            : "Your PC closed the session.",
        );
      }
    });

    pingTimer = window.setInterval(() => {
      if (transportRef.current === "relay") {
        if (phaseRef.current !== "error") {
          sendSignal(device.id, { type: "ping", ts: performance.now() });
        }
        if (lastPongRef.current > 0 && performance.now() - lastPongRef.current > 4500) {
          setPing(null);
        }
        return;
      }
      if (!dc || dc.readyState !== "open") return;
      try {
        dc.send(JSON.stringify({ t: "p", ts: performance.now() }));
      } catch {
        // The channel is closing.
      }
      if (lastPongRef.current > 0 && performance.now() - lastPongRef.current > 4500) {
        setPing(null);
      }
    }, 1000);

    fallbackTimer = window.setTimeout(() => {
      if (phaseRef.current === "starting" && !fallbackStarted) {
        startRelayFallback();
      }
    }, 8000);

    void (async () => {
      try {
        const offer = await connection.createOffer();
        if (disposed) return;
        await connection.setLocalDescription(offer);
        if (disposed) return;
        await waitForIceGathering(connection, 3000);
        if (disposed || fallbackStarted) return;
        const sdp = connection.localDescription?.sdp;
        if (!sdp) throw new Error("The browser did not create a local session.");
        const sent = sendSignal(device.id, { type: "offer", sdp });
        if (!sent) {
          endWithError(
            "Relay is reconnecting",
            "The relay server is not reachable right now. Wait a moment, then try again.",
          );
        }
      } catch (error) {
        endWithError(
          "Could not start the session",
          error instanceof Error ? error.message : "Unknown browser error.",
        );
      }
    })();

    return () => {
      disposed = true;
      window.clearInterval(pingTimer);
      window.clearTimeout(deadline);
      window.clearTimeout(fallbackTimer);
      window.clearTimeout(relayDeadline);
      if (moveRafRef.current !== null) {
        cancelAnimationFrame(moveRafRef.current);
        moveRafRef.current = null;
      }
      unsubscribe?.();

      if (dc) {
        dc.onopen = null;
        dc.onmessage = null;
        try {
          if (dc.readyState === "open") {
            dc.send(JSON.stringify({ t: "release" }));
          }
        } catch {
          // The channel was already closed.
        }
        try {
          dc.close();
        } catch {
          // The channel was already closed.
        }
      }

      sendSignal(device.id, { type: "bye" });

      if (connection) {
        connection.onconnectionstatechange = null;
        connection.ontrack = null;
        try {
          connection.close();
        } catch {
          // The connection was already closed.
        }
      }
      if (pcRef.current === connection) pcRef.current = null;
      if (dcRef.current === dc) dcRef.current = null;
      if (videoRef.current) {
        try {
          videoRef.current.srcObject = null;
        } catch {
          // The video element was already removed.
        }
      }
      if (document.pointerLockElement === stageRef.current) {
        document.exitPointerLock();
      }
    };
  }, [attempt, device.id, sendSignal, setTransportMode, subscribe, updatePhase]);

  // The stream counts as live only when video frames arrive and the input
  // channel is open.
  useEffect(() => {
    if (phase === "starting" && videoReady && controlOpen) {
      updatePhase("live");
    }
  }, [phase, videoReady, controlOpen, updatePhase]);

  useEffect(() => {
    if (phase !== "live") return;
    setShowHint(true);
    const timer = window.setTimeout(() => setShowHint(false), 7000);
    return () => window.clearTimeout(timer);
  }, [phase]);

  // Measure the real frame rate arriving from the host. Chromium and Firefox
  // expose the decoded frame count, which also works while the tab is hidden.
  useEffect(() => {
    if (phase !== "live" || transport !== "direct") return;
    const video = videoRef.current;
    if (!video) return;

    let stopped = false;
    let rvfcHandle = 0;
    let rvfcCount = 0;

    const supportsFrameCallback =
      typeof video.requestVideoFrameCallback === "function";
    const firstQuality =
      typeof video.getVideoPlaybackQuality === "function"
        ? video.getVideoPlaybackQuality()
        : null;
    const supportsQuality =
      firstQuality !== null &&
      typeof firstQuality.totalVideoFrames === "number";

    const countPresentedFrame = () => {
      if (stopped) return;
      rvfcCount += 1;
      rvfcHandle = video.requestVideoFrameCallback(countPresentedFrame);
    };
    if (supportsFrameCallback) {
      rvfcHandle = video.requestVideoFrameCallback(countPresentedFrame);
    }

    let lastTime = performance.now();
    let lastTotal = firstQuality?.totalVideoFrames ?? 0;
    let lastCounted = 0;

    const sample = () => {
      if (stopped) return;
      const now = performance.now();
      const elapsed = now - lastTime;
      if (elapsed < 500) return;

      let frames: number;
      if (supportsQuality) {
        const total = video.getVideoPlaybackQuality().totalVideoFrames;
        frames = Math.max(0, total - lastTotal);
        lastTotal = total;
      } else {
        frames = Math.max(0, rvfcCount - lastCounted);
      }
      lastCounted = rvfcCount;
      lastTime = now;
      setFps(Math.round((frames * 1000) / elapsed));
    };

    const timer = window.setInterval(sample, 1000);
    return () => {
      stopped = true;
      window.clearInterval(timer);
      if (supportsFrameCallback) video.cancelVideoFrameCallback(rvfcHandle);
    };
  }, [phase, transport]);

  /* ---------------------------------------------------------------- */
  /*  Fullscreen                                                       */
  /* ---------------------------------------------------------------- */

  useEffect(() => {
    const handleChange = () =>
      setFullscreen(document.fullscreenElement === sessionRef.current);
    document.addEventListener("fullscreenchange", handleChange);
    return () => {
      document.removeEventListener("fullscreenchange", handleChange);
      if (document.fullscreenElement === sessionRef.current) {
        void document.exitFullscreen().catch(() => undefined);
      }
    };
  }, []);

  const toggleFullscreen = async () => {
    const root = sessionRef.current;
    if (!root) return;
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else await root.requestFullscreen();
    } catch {
      // Fullscreen can be blocked by the browser or an embedding frame.
    }
  };

  /* ---------------------------------------------------------------- */
  /*  Input                                                            */
  /* ---------------------------------------------------------------- */

  const sendControl = useCallback(
    (payload: Record<string, unknown>) => {
      if (transportRef.current === "relay") {
        sendSignal(device.id, { type: "control", ...payload });
        return;
      }
      const channel = dcRef.current;
      if (!channel || channel.readyState !== "open") return;
      const isMouseMove =
        payload.t === "m" && (payload.k === "mm" || payload.k === "mr");
      if (isMouseMove && channel.bufferedAmount > 64 * 1024) return;
      try {
        channel.send(JSON.stringify(payload));
      } catch {
        // The channel closed mid-event.
      }
    },
    [device.id, sendSignal],
  );

  const releaseAllControls = useCallback(() => {
    pressedButtonsRef.current.clear();
    heldKeysRef.current.clear();
    wheelAccRef.current = { x: 0, y: 0 };
    pendingMoveRef.current = null;
    sendControl({ t: "release" });
  }, [sendControl]);

  // Keyboard: sent while the session is live. Keys are mapped to Windows
  // virtual-key codes, so the host layout handles shifted and accented keys.
  useEffect(() => {
    if (phase !== "live") return;

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing) return;
      const vk = virtualKey(event);
      if (!vk) return;
      event.preventDefault();
      if (event.repeat) return;
      if (heldKeysRef.current.has(vk)) return;
      heldKeysRef.current.add(vk);
      sendControl({ t: "k", k: "kd", vk });
    };

    const handleKeyUp = (event: KeyboardEvent) => {
      const vk = virtualKey(event);
      if (!vk) return;
      if (!heldKeysRef.current.has(vk)) return;
      event.preventDefault();
      heldKeysRef.current.delete(vk);
      sendControl({ t: "k", k: "ku", vk });
    };

    const handleBlur = () => releaseAllControls();

    window.addEventListener("keydown", handleKeyDown);
    window.addEventListener("keyup", handleKeyUp);
    window.addEventListener("blur", handleBlur);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener("keyup", handleKeyUp);
      window.removeEventListener("blur", handleBlur);
      releaseAllControls();
    };
  }, [phase, sendControl, releaseAllControls]);

  // Mouse button release is caught on the window, so dragging outside the
  // stage still releases the button on the host.
  useEffect(() => {
    const handleMouseUp = (event: MouseEvent) => {
      if (!pressedButtonsRef.current.has(event.button)) return;
      pressedButtonsRef.current.delete(event.button);
      sendControl({ t: "m", k: "mu", b: event.button });
    };
    window.addEventListener("mouseup", handleMouseUp);
    return () => window.removeEventListener("mouseup", handleMouseUp);
  }, [sendControl]);

  // Wheel events must be non-passive so the page does not scroll.
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;

    const handleWheel = (event: WheelEvent) => {
      if (phaseRef.current !== "live") return;
      event.preventDefault();
      const unit = event.deltaMode === 1 ? 32 : event.deltaMode === 2 ? 300 : 1;
      wheelAccRef.current.x += event.deltaX * unit;
      wheelAccRef.current.y += event.deltaY * unit;
      const stepsX = Math.trunc(wheelAccRef.current.x / 80);
      const stepsY = Math.trunc(wheelAccRef.current.y / 80);
      if (stepsX === 0 && stepsY === 0) return;
      wheelAccRef.current.x -= stepsX * 80;
      wheelAccRef.current.y -= stepsY * 80;
      sendControl({
        t: "m",
        k: "mw",
        dx: Math.max(-10, Math.min(10, stepsX)),
        dy: Math.max(-10, Math.min(10, stepsY)),
      });
    };

    stage.addEventListener("wheel", handleWheel, { passive: false });
    return () => stage.removeEventListener("wheel", handleWheel);
  }, [sendControl]);

  // Pointer lock: Game mode uses relative mouse movement.
  useEffect(() => {
    const handlePointerLockChange = () => {
      const nowLocked = document.pointerLockElement === stageRef.current;
      setLocked(nowLocked);
      if (!nowLocked) releaseAllControls();
    };
    document.addEventListener("pointerlockchange", handlePointerLockChange);
    return () => {
      document.removeEventListener("pointerlockchange", handlePointerLockChange);
      if (document.pointerLockElement === stageRef.current) {
        document.exitPointerLock();
      }
    };
  }, [releaseAllControls]);

  const getVideoArea = useCallback((): VideoArea | null => {
    const stage = stageRef.current;
    if (!stage) return null;
    const rect = stage.getBoundingClientRect();
    const relaySize =
      transportRef.current === "relay" ? frameSizeRef.current : null;
    const videoWidth = relaySize?.width || videoRef.current?.videoWidth || 16;
    const videoHeight = relaySize?.height || videoRef.current?.videoHeight || 9;
    const scale = Math.min(rect.width / videoWidth, rect.height / videoHeight);
    const width = videoWidth * scale;
    const height = videoHeight * scale;
    return {
      left: rect.left + (rect.width - width) / 2,
      top: rect.top + (rect.height - height) / 2,
      width,
      height,
    };
  }, []);

  // Touch: drag moves the cursor, tap left-clicks, hold right-clicks, two fingers scroll.
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;

    let active = false;
    let startX = 0;
    let startY = 0;
    let startTime = 0;
    let moved = false;
    let scrollX = 0;
    let scrollY = 0;
    let prevX = 0;
    let prevY = 0;
    let twoFingerStart = 0;
    let twoFingerMoved = false;
    let twoStartX = 0;
    let twoStartY = 0;
    let lastX = 0;
    let lastY = 0;
    let longPressTimer = 0;
    let longPressFired = false;
    // Pointer events are the first choice for touch and pen. Touch events stay
    // as a backup for browsers that do not send pointer events.
    let owner: "touch" | "pointer" | null = null;
    const pointers = new Map<number, { x: number; y: number }>();

    const toPoint = (clientX: number, clientY: number) => {
      const area = getVideoArea();
      if (!area || area.width <= 0 || area.height <= 0) return null;
      const clamp = (value: number) => Math.max(0, Math.min(1, value));
      const nx = clamp((clientX - area.left) / area.width);
      const ny = clamp((clientY - area.top) / area.height);
      return { x: Number(nx.toFixed(4)), y: Number(ny.toFixed(4)) };
    };

    const clearPendingMove = () => {
      pendingMoveRef.current = null;
      if (moveRafRef.current !== null) {
        cancelAnimationFrame(moveRafRef.current);
        moveRafRef.current = null;
      }
    };

    const clearLongPress = () => {
      if (longPressTimer) {
        window.clearTimeout(longPressTimer);
        longPressTimer = 0;
      }
    };

    const fireRightClick = (clientX: number, clientY: number) => {
      const point = toPoint(clientX, clientY);
      if (!point) return false;
      clearPendingMove();
      sendControl({ t: "m", k: "md", b: 2, x: point.x, y: point.y });
      sendControl({ t: "m", k: "mu", b: 2 });
      if (typeof navigator.vibrate === "function") navigator.vibrate(15);
      return true;
    };

    const moveTo = (clientX: number, clientY: number) => {
      const point = toPoint(clientX, clientY);
      if (!point) return;
      pendingMoveRef.current = point;
      if (moveRafRef.current === null) {
        moveRafRef.current = requestAnimationFrame(() => {
          moveRafRef.current = null;
          const next = pendingMoveRef.current;
          pendingMoveRef.current = null;
          if (!next) return;
          sendControl({ t: "m", k: "mm", x: next.x, y: next.y });
        });
      }
    };

    const centroid = (touches: TouchList) => ({
      x: (touches[0].clientX + touches[1].clientX) / 2,
      y: (touches[0].clientY + touches[1].clientY) / 2,
    });

    const pointerCentroid = () => {
      const list = [...pointers.values()];
      const a = list[0] ?? { x: 0, y: 0 };
      const b = list[1] ?? a;
      return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    };

    const sendScroll = (dx: number, dy: number) => {
      scrollX += dx;
      scrollY += dy;
      const step = 45;
      const stepsX = Math.trunc(scrollX / step);
      const stepsY = Math.trunc(scrollY / step);
      if (stepsX === 0 && stepsY === 0) return;
      scrollX -= stepsX * step;
      scrollY -= stepsY * step;
      sendControl({
        t: "m",
        k: "mw",
        dx: Math.max(-10, Math.min(10, -stepsX)),
        dy: Math.max(-10, Math.min(10, -stepsY)),
      });
    };

    const startLongPress = () => {
      clearLongPress();
      longPressTimer = window.setTimeout(() => {
        longPressTimer = 0;
        if (!active || moved) return;
        if (fireRightClick(lastX, lastY)) {
          longPressFired = true;
          active = false;
        }
      }, 500);
    };

    const onPointerDown = (event: PointerEvent) => {
      if (phaseRef.current !== "live" || event.pointerType === "mouse") return;
      if (owner === "touch") return;
      if (owner === null) owner = "pointer";
      if (owner !== "pointer") return;
      event.preventDefault();
      try {
        stage.setPointerCapture(event.pointerId);
      } catch {
        // Pointer capture can be refused if the pointer is already gone.
      }
      pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
      if (pointers.size === 1) {
        active = true;
        longPressFired = false;
        twoFingerStart = 0;
        startX = event.clientX;
        startY = event.clientY;
        lastX = event.clientX;
        lastY = event.clientY;
        startTime = performance.now();
        moved = false;
        moveTo(event.clientX, event.clientY);
        startLongPress();
      } else if (pointers.size === 2) {
        active = false;
        clearLongPress();
        twoFingerStart = performance.now();
        twoFingerMoved = false;
        scrollX = 0;
        scrollY = 0;
        const center = pointerCentroid();
        prevX = center.x;
        prevY = center.y;
        twoStartX = center.x;
        twoStartY = center.y;
      }
    };

    const onPointerMove = (event: PointerEvent) => {
      if (owner !== "pointer" || !pointers.has(event.pointerId)) return;
      if (event.cancelable) event.preventDefault();
      pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
      if (pointers.size === 1 && active) {
        lastX = event.clientX;
        lastY = event.clientY;
        if (Math.hypot(event.clientX - startX, event.clientY - startY) > 10) {
          if (!moved) {
            moved = true;
            clearLongPress();
          }
        }
        moveTo(event.clientX, event.clientY);
      } else if (pointers.size >= 2) {
        const center = pointerCentroid();
        const dx = center.x - prevX;
        const dy = center.y - prevY;
        prevX = center.x;
        prevY = center.y;
        if (Math.hypot(center.x - twoStartX, center.y - twoStartY) > 10) {
          twoFingerMoved = true;
        }
        sendScroll(dx, dy);
      }
    };

    const finishPointer = (event: PointerEvent, cancelled: boolean) => {
      if (owner !== "pointer" || !pointers.has(event.pointerId)) return;
      pointers.delete(event.pointerId);
      lastTouchRef.current = performance.now();
      clearLongPress();
      if (pointers.size === 0) {
        if (!cancelled) {
          if (active) {
            active = false;
            const duration = performance.now() - startTime;
            if (!moved && !longPressFired && duration < 450) {
              const point = toPoint(lastX, lastY);
              if (point) {
                clearPendingMove();
                sendControl({ t: "m", k: "md", b: 0, x: point.x, y: point.y });
                sendControl({ t: "m", k: "mu", b: 0 });
              }
            }
          } else if (twoFingerStart > 0) {
            const duration = performance.now() - twoFingerStart;
            twoFingerStart = 0;
            if (!twoFingerMoved && duration < 400) {
              fireRightClick(prevX, prevY);
            }
          }
        } else {
          active = false;
          twoFingerStart = 0;
          clearPendingMove();
        }
        longPressFired = false;
        owner = null;
      } else if (pointers.size === 1) {
        // One finger lifted after a two-finger gesture: do not treat it as a tap.
        active = false;
      }
    };

    const onPointerUp = (event: PointerEvent) => finishPointer(event, false);
    const onPointerCancel = (event: PointerEvent) => finishPointer(event, true);

    const onTouchStart = (event: TouchEvent) => {
      if (phaseRef.current !== "live" || owner === "pointer") return;
      if (owner === null) owner = "touch";
      if (owner !== "touch") return;
      event.preventDefault();
      const touches = event.touches;
      if (touches.length === 1) {
        const touch = touches[0];
        active = true;
        longPressFired = false;
        twoFingerStart = 0;
        startX = touch.clientX;
        startY = touch.clientY;
        lastX = touch.clientX;
        lastY = touch.clientY;
        startTime = performance.now();
        moved = false;
        moveTo(touch.clientX, touch.clientY);
        startLongPress();
      } else if (touches.length === 2) {
        active = false;
        clearLongPress();
        twoFingerStart = performance.now();
        twoFingerMoved = false;
        scrollX = 0;
        scrollY = 0;
        const center = centroid(touches);
        prevX = center.x;
        prevY = center.y;
        twoStartX = center.x;
        twoStartY = center.y;
      }
    };

    const onTouchMove = (event: TouchEvent) => {
      if (phaseRef.current !== "live" || owner !== "touch") return;
      if (event.cancelable) event.preventDefault();
      const touches = event.touches;
      if (touches.length === 1 && active) {
        const touch = touches[0];
        lastX = touch.clientX;
        lastY = touch.clientY;
        if (Math.hypot(touch.clientX - startX, touch.clientY - startY) > 10) {
          if (!moved) {
            moved = true;
            clearLongPress();
          }
        }
        moveTo(touch.clientX, touch.clientY);
      } else if (touches.length >= 2) {
        const center = centroid(touches);
        const dx = center.x - prevX;
        const dy = center.y - prevY;
        prevX = center.x;
        prevY = center.y;
        if (Math.hypot(center.x - twoStartX, center.y - twoStartY) > 10) {
          twoFingerMoved = true;
        }
        sendScroll(dx, dy);
      }
    };

    const onTouchEnd = (event: TouchEvent) => {
      if (phaseRef.current !== "live" || owner !== "touch") return;
      if (event.cancelable) event.preventDefault();
      const remaining = event.touches.length;
      clearLongPress();
      if (remaining === 0) {
        if (active) {
          active = false;
          const duration = performance.now() - startTime;
          const changed = event.changedTouches[0];
          if (!moved && !longPressFired && duration < 450 && changed) {
            const point = toPoint(changed.clientX, changed.clientY);
            if (point) {
              clearPendingMove();
              sendControl({ t: "m", k: "md", b: 0, x: point.x, y: point.y });
              sendControl({ t: "m", k: "mu", b: 0 });
            }
          }
        } else if (twoFingerStart > 0) {
          const duration = performance.now() - twoFingerStart;
          twoFingerStart = 0;
          if (!twoFingerMoved && duration < 400) {
            fireRightClick(prevX, prevY);
          }
        }
      } else if (remaining === 1) {
        // One finger lifted after a two-finger gesture: do not treat it as a tap.
        active = false;
      }
      if (remaining === 0) {
        lastTouchRef.current = performance.now();
        longPressFired = false;
        owner = null;
      }
    };

    const onTouchCancel = () => {
      if (owner !== "touch") return;
      active = false;
      twoFingerStart = 0;
      longPressFired = false;
      clearLongPress();
      clearPendingMove();
      lastTouchRef.current = performance.now();
      owner = null;
    };

    stage.addEventListener("pointerdown", onPointerDown, { passive: false });
    stage.addEventListener("pointermove", onPointerMove, { passive: false });
    stage.addEventListener("pointerup", onPointerUp, { passive: false });
    stage.addEventListener("pointercancel", onPointerCancel, { passive: false });
    stage.addEventListener("touchstart", onTouchStart, { passive: false });
    stage.addEventListener("touchmove", onTouchMove, { passive: false });
    stage.addEventListener("touchend", onTouchEnd, { passive: false });
    stage.addEventListener("touchcancel", onTouchCancel, { passive: false });
    return () => {
      clearLongPress();
      stage.removeEventListener("pointerdown", onPointerDown);
      stage.removeEventListener("pointermove", onPointerMove);
      stage.removeEventListener("pointerup", onPointerUp);
      stage.removeEventListener("pointercancel", onPointerCancel);
      stage.removeEventListener("touchstart", onTouchStart);
      stage.removeEventListener("touchmove", onTouchMove);
      stage.removeEventListener("touchend", onTouchEnd);
      stage.removeEventListener("touchcancel", onTouchCancel);
    };
  }, [getVideoArea, sendControl]);

  const handleStageMouseMove = (event: ReactMouseEvent<HTMLButtonElement>) => {
    if (phaseRef.current !== "live") return;
    if (performance.now() - lastTouchRef.current < 700) return;

    if (mouseModeRef.current === "game") {
      if (document.pointerLockElement !== stageRef.current) return;
      const area = getVideoArea();
      if (!area || area.width <= 0 || area.height <= 0) return;
      const dx = event.movementX / area.width;
      const dy = event.movementY / area.height;
      if (dx !== 0 || dy !== 0) {
        sendControl({ t: "m", k: "mr", dx, dy });
      }
      return;
    }

    const area = getVideoArea();
    if (!area) return;
    const nx = (event.clientX - area.left) / area.width;
    const ny = (event.clientY - area.top) / area.height;
    if (nx < 0 || nx > 1 || ny < 0 || ny > 1) return;

    pendingMoveRef.current = { x: nx, y: ny };
    if (moveRafRef.current === null) {
      moveRafRef.current = requestAnimationFrame(() => {
        moveRafRef.current = null;
        const point = pendingMoveRef.current;
        pendingMoveRef.current = null;
        if (!point) return;
        sendControl({
          t: "m",
          k: "mm",
          x: Number(point.x.toFixed(4)),
          y: Number(point.y.toFixed(4)),
        });
      });
    }
  };

  const handleStageMouseDown = (event: ReactMouseEvent<HTMLButtonElement>) => {
    if (phaseRef.current !== "live" || event.button > 2) return;
    if (performance.now() - lastTouchRef.current < 700) return;

    if (mouseModeRef.current === "game") {
      event.preventDefault();
      if (document.pointerLockElement !== stageRef.current) {
        const stage = stageRef.current;
        if (!stage) return;
        try {
          const result = stage.requestPointerLock() as unknown;
          if (
            result &&
            typeof (result as Promise<void>).catch === "function"
          ) {
            void (result as Promise<void>).catch(() => undefined);
          }
        } catch {
          // Pointer lock was refused.
        }
        return;
      }
      pressedButtonsRef.current.add(event.button);
      sendControl({ t: "m", k: "md", b: event.button });
      return;
    }

    const area = getVideoArea();
    if (!area) return;
    const nx = (event.clientX - area.left) / area.width;
    const ny = (event.clientY - area.top) / area.height;
    if (nx < 0 || nx > 1 || ny < 0 || ny > 1) return;

    event.preventDefault();
    pendingMoveRef.current = null;
    if (moveRafRef.current !== null) {
      cancelAnimationFrame(moveRafRef.current);
      moveRafRef.current = null;
    }
    pressedButtonsRef.current.add(event.button);
    sendControl({
      t: "m",
      k: "md",
      b: event.button,
      x: Number(nx.toFixed(4)),
      y: Number(ny.toFixed(4)),
    });
  };

  /* ---------------------------------------------------------------- */
  /*  Toolbar actions                                                  */
  /* ---------------------------------------------------------------- */

  const changeFps = (value: number) => {
    if (value === fpsModeRef.current) return;
    fpsModeRef.current = value;
    setFpsMode(value);
    sendControl({
      t: "s",
      fps: transportRef.current === "relay" ? Math.min(value, 15) : value,
    });
  };

  const changeMouseMode = (mode: MouseMode) => {
    if (mode === mouseModeRef.current) return;
    mouseModeRef.current = mode;
    setMouseMode(mode);
    releaseAllControls();
    if (mode === "desktop" && document.pointerLockElement === stageRef.current) {
      document.exitPointerLock();
    }
  };

  const retry = () => setAttempt((value) => value + 1);

  const displayResolution = resolution ??
    frameSize ?? {
      width: device.stream.width,
      height: device.stream.height,
    };

  let cursor: string = "default";
  if (phase === "live") {
    if (mouseMode === "game") cursor = locked ? "none" : "pointer";
    else cursor = "crosshair";
  }

  return (
    <div className="session" ref={sessionRef}>
      <button
        type="button"
        className="session__stage"
        ref={stageRef}
        tabIndex={-1}
        style={{ cursor }}
        onMouseMove={handleStageMouseMove}
        onMouseDown={handleStageMouseDown}
        onContextMenu={(event) => event.preventDefault()}
        aria-label={`Remote screen of ${device.name}`}
      >
        <video
          ref={videoRef}
          className={`session__video${phase === "live" && transport === "direct" ? " is-live" : ""}`}
          autoPlay
          playsInline
          muted
          disablePictureInPicture
          onLoadedData={() => {
            if (phaseRef.current === "starting") setVideoReady(true);
          }}
          onLoadedMetadata={(event) => {
            const video = event.currentTarget;
            if (video.videoWidth > 0 && video.videoHeight > 0) {
              setResolution({
                width: video.videoWidth,
                height: video.videoHeight,
              });
            }
          }}
        />
        <img
          ref={frameRef}
          className={`session__video session__frame${phase === "live" && transport === "relay" ? " is-live" : ""}`}
          alt=""
          draggable={false}
        />
      </button>

      <header className="session-bar">
        <div className="bar__identity">
          <button
            type="button"
            className="bar__back"
            onClick={onExit}
            aria-label="Leave session"
            title="Leave session"
          >
            <ArrowLeft size={17} />
          </button>
          <div className="bar__device">
            <strong title={device.name}>{device.name}</strong>
            <span className={`bar__state${phase === "live" ? " is-live" : ""}`}>
              <i className="status-dot" />
              {phase === "live"
                ? "Live"
                : phase === "error"
                  ? "Interrupted"
                  : "Opening link"}
            </span>
          </div>
        </div>

        <div className="bar__stats" aria-label="Session quality">
          <div className="stat">
            <span>Ping</span>
            <strong>
              {ping !== null ? ping : "—"}
              <i>ms</i>
            </strong>
          </div>
          <div className="stat">
            <span>Frames</span>
            <strong>
              {fps !== null ? fps : "—"}
              <i>fps</i>
            </strong>
          </div>
          <div className="stat stat--display">
            <span>Screen</span>
            <strong>
              {displayResolution.width}×{displayResolution.height}
            </strong>
          </div>
        </div>

        <div className="bar__controls">
          <div className="seg" role="group" aria-label="Mouse mode">
            <button
              type="button"
              className={mouseMode === "desktop" ? "is-active" : ""}
              onClick={() => changeMouseMode("desktop")}
              aria-pressed={mouseMode === "desktop"}
              title="Desktop mouse: point and click"
            >
              <MousePointer2 size={13} />
              <span>Desktop</span>
            </button>
            <button
              type="button"
              className={mouseMode === "game" ? "is-active" : ""}
              onClick={() => changeMouseMode("game")}
              aria-pressed={mouseMode === "game"}
              title="Game mouse: pointer lock for relative movement"
            >
              <Gamepad2 size={13} />
              <span>Game</span>
            </button>
          </div>

          <div className="seg seg--fps" role="group" aria-label="Frame rate cap">
            <span className="seg__label">FPS</span>
            {FPS_OPTIONS.map((value) => (
              <button
                key={value}
                type="button"
                className={fpsMode === value ? "is-active" : ""}
                onClick={() => changeFps(value)}
                aria-pressed={fpsMode === value}
                title={`${value} frames per second`}
              >
                {value}
              </button>
            ))}
          </div>

          <button
            type="button"
            className="bar__icon"
            onClick={() => void toggleFullscreen()}
            aria-label={fullscreen ? "Exit fullscreen" : "Enter fullscreen"}
            title={fullscreen ? "Exit fullscreen" : "Fullscreen"}
          >
            {fullscreen ? <Minimize2 size={16} /> : <Maximize2 size={16} />}
          </button>

          <button type="button" className="bar__leave" onClick={onExit}>
            <X size={15} />
            <span>Leave</span>
          </button>
        </div>
      </header>

      {phase === "starting" ? (
        <div className="overlay overlay--connecting" role="status" aria-live="polite">
          <div className="radar" aria-hidden="true">
            <span />
            <span />
            <span />
            <div className="radar__core">
              <Monitor size={22} />
            </div>
          </div>
          <p className="mono-label">Opening a private link</p>
          <h2>Reaching {device.name}…</h2>
          <p className="overlay__detail">
            {relayStatus !== "connected"
              ? "Waiting for the relay server to come back."
              : transport === "relay"
                ? "Opening the relay stream through the server."
                : connState === "connecting"
                  ? "Your PC answered. Finishing the encrypted handshake."
                  : "Asking your PC for a live view. This can take a few seconds."}
          </p>
        </div>
      ) : null}

      {phase === "live" && mouseMode === "game" && !locked ? (
        <div className="stage-prompt" aria-hidden="true">
          <MousePointer2 size={15} />
          <strong>Click to capture mouse</strong>
          <span>· Esc releases it</span>
        </div>
      ) : null}

      {phase === "live" && showHint && mouseMode === "desktop" ? (
        <div className="stage-hint" aria-hidden="true">
          {typeof window !== "undefined" &&
          typeof window.matchMedia === "function" &&
          window.matchMedia("(pointer: coarse)").matches
            ? "Drag to move the cursor. Tap to click. Hold for right-click. Two fingers scroll."
            : "Click the screen to send mouse and keyboard input"}
        </div>
      ) : null}

      {phase === "error" ? (
        <div className="overlay overlay--error" role="alert">
          <div className="error-badge">
            <CircleAlert size={24} />
          </div>
          <p className="mono-label">Session interrupted</p>
          <h2>{errorTitle}</h2>
          <p className="overlay__detail">{errorDetail}</p>
          <div className="overlay__actions">
            <button
              type="button"
              className="btn btn--primary"
              onClick={retry}
              disabled={relayStatus !== "connected"}
            >
              {relayStatus === "connected" ? (
                <RefreshCw size={16} />
              ) : (
                <LoaderCircle size={16} className="spin" />
              )}
              {relayStatus === "connected"
                ? "Try again"
                : "Waiting for relay…"}
            </button>
            <button type="button" className="btn btn--ghost" onClick={onExit}>
              Back to computers
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
