import type { ServerWebSocket } from "bun";
import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, extname, resolve, sep } from "node:path";
import {
  AccountError,
  AccountsStore,
  THEMES,
  isTestingAccountName,
  userHasOwnerPermissions,
  type DeviceInfo,
  type User,
} from "./accounts";

// A compiled executable must use the folder it lives in, not Bun's virtual
// bundle path. Source runs keep using the project root.
const COMPILED = !/^bun(?:\.exe)?$/i.test(basename(process.execPath || ""));
const APP_DIR = COMPILED
  ? dirname(process.execPath)
  : resolve(import.meta.dir, "..");

// Load settings from the .env beside the executable (compiled build) or in the
// project root (source run) before reading the constants below.
try {
  const envPath = resolve(APP_DIR, ".env");
  const wanted = new Set([
    "RELAY_ACCESS_KEY",
    "RELAY_HOST",
    "RELAY_PORT",
    "RELAY_STUN_URL",
    "RELAY_TURN_URL",
    "RELAY_TURN_USERNAME",
    "RELAY_TURN_CREDENTIAL",
  ]);
  for (const rawLine of readFileSync(envPath, "utf-8").split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq <= 0) continue;
    const name = line.slice(0, eq).trim();
    if (!wanted.has(name)) continue;
    const value = line.slice(eq + 1).trim().replace(/^["']|["']$/g, "");
    if (value) process.env[name] = value;
  }
} catch {
  // Fall back to the environment if .env is unavailable.
}

const PORT = Number(process.env.RELAY_PORT ?? process.env.PORT ?? 8787);
const HOST =
  process.env.RELAY_HOST ?? (process.env.PORT ? "0.0.0.0" : "127.0.0.1");
const DIST_DIR =
  process.env.RELAY_DIST_DIR?.trim() || resolve(APP_DIR, "dist");
const DOWNLOADS_DIR =
  process.env.RELAY_DOWNLOADS_DIR?.trim() ||
  (COMPILED ? APP_DIR : resolve(APP_DIR, "release"));
const VERSION = "0.1.0";
const DATA_DIR =
  process.env.RELAY_DATA_DIR?.trim() || resolve(APP_DIR, "data");
const ACCESS_CODES_FILE =
  process.env.RELAY_ACCESS_CODES_FILE?.trim() ||
  resolve(APP_DIR, "access-codes.txt");
const DATABASE_PATH = resolve(DATA_DIR, "relay.sqlite");
const store = new AccountsStore(DATABASE_PATH);

/* ------------------------------------------------------------------ */
/*  Access key                                                         */
/* ------------------------------------------------------------------ */

const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

function generateKey(): string {
  const bytes = randomBytes(8);
  let raw = "";
  for (const byte of bytes) raw += ALPHABET[byte % ALPHABET.length];
  return `${raw.slice(0, 4)}-${raw.slice(4)}`;
}

function normalizeKey(value: unknown): string {
  return typeof value === "string"
    ? value.trim().toUpperCase().replace(/[^A-Z0-9]/g, "")
    : "";
}

const configuredKey = process.env.RELAY_ACCESS_KEY?.trim() ?? "";
let ACCESS_KEY: string;
let generatedKey: string | null = null;

if (configuredKey && normalizeKey(configuredKey)) {
  ACCESS_KEY = normalizeKey(configuredKey);
} else {
  generatedKey = generateKey();
  ACCESS_KEY = normalizeKey(generatedKey);
}

const ownerKeyForFile =
  configuredKey && normalizeKey(configuredKey)
    ? configuredKey
    : generatedKey ?? configuredKey;

// Keep a private text file on the server computer with the owner key and each
// active user's name above their access code.
function writeAccessCodesFile(): void {
  try {
    const entries: string[] = [];
    const ownerKey = ownerKeyForFile.trim();
    if (ownerKey) entries.push(`Owner\n${ownerKey}`);
    for (const user of store.listAllUsers()) {
      if (!user.disabled) entries.push(`${user.displayName}\n${user.accessCode}`);
    }
    writeFileSync(
      ACCESS_CODES_FILE,
      entries.length ? `${entries.join("\n\n")}\n` : "",
      { encoding: "utf-8", mode: 0o600 },
    );
  } catch {
    // The site still works if the private codes file cannot be written.
  }
}

// The server never seeds a fixed access code. The owner adds people from the
// Access codes panel, so no default code is embedded in a downloaded server.
writeAccessCodesFile();

function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  if (left.length !== right.length) {
    timingSafeEqual(left, left);
    return false;
  }
  return timingSafeEqual(left, right);
}

/* ------------------------------------------------------------------ */
/*  ICE configuration                                                  */
/* ------------------------------------------------------------------ */

type IceServer = {
  urls: string | string[];
  username?: string;
  credential?: string;
};

const configuredStun = process.env.RELAY_STUN_URL?.trim();
const iceServers: IceServer[] = [
  {
    urls: configuredStun
      ? configuredStun
      : ["stun:stun.l.google.com:19302", "stun:stun.cloudflare.com:3478"],
  },
];

const turnUrl = process.env.RELAY_TURN_URL?.trim();
if (turnUrl) {
  const urls = turnUrl
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean);
  if (urls.length > 0) {
    iceServers.push({
      urls,
      username: process.env.RELAY_TURN_USERNAME ?? "",
      credential: process.env.RELAY_TURN_CREDENTIAL ?? "",
    });
  }
}

/* ------------------------------------------------------------------ */
/*  Types                                                              */
/* ------------------------------------------------------------------ */

type Role = "web" | "agent";

type AuthKind = "legacy" | "user" | "device";

type WSData = {
  role: Role;
  id: string;
  authed: boolean;
  authKind: AuthKind;
  userId: string | null;
  deviceId: string | null;
  deviceToken: string | null;
};

type Device = {
  id: string;
  name: string;
  os: string;
  hostname: string;
  version: string;
  cpu: string;
  gpu: string;
  cores: number;
  memoryGb: number;
  screen: { width: number; height: number };
  stream: { width: number; height: number; fps: number };
};

type AgentEntry = {
  ws: ServerWebSocket<WSData>;
  device: Device;
  busy: boolean;
  ntfyTopics?: string;
};

/* ------------------------------------------------------------------ */
/*  State                                                              */
/* ------------------------------------------------------------------ */

const webClients = new Map<string, ServerWebSocket<WSData>>();
const agents = new Map<string, AgentEntry>();
const activeSessions = new Map<string, string>();
const pairingTimers = new Map<string, ReturnType<typeof setTimeout>>();
const authFailures = new Map<string, { count: number; resetAt: number }>();
const AUTH_WINDOW_MS = 10 * 60 * 1000;
const AUTH_MAX_FAILURES = 12;

function safeSend(ws: ServerWebSocket<WSData>, payload: string): void {
  try {
    ws.send(payload);
  } catch {
    // The socket is already closing. The close handler will clean up.
  }
}

/* ------------------------------------------------------------------ */
/*  Validation helpers                                                 */
/* ------------------------------------------------------------------ */

function text(value: unknown, max: number): string {
  if (typeof value !== "string") return "";
  return value.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, max);
}

function numberInRange(
  value: unknown,
  min: number,
  max: number,
  fallback: number,
): number {
  const valueAsNumber = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(valueAsNumber)) return fallback;
  return Math.min(max, Math.max(min, Math.round(valueAsNumber)));
}

function sanitizeDevice(raw: unknown): Device | null {
  if (!raw || typeof raw !== "object") return null;
  const record = raw as Record<string, unknown>;
  const id = text(record.id, 64);
  if (!/^[A-Za-z0-9_-]{6,64}$/.test(id)) return null;

  const screen = (
    record.screen && typeof record.screen === "object" ? record.screen : {}
  ) as Record<string, unknown>;
  const stream = (
    record.stream && typeof record.stream === "object" ? record.stream : {}
  ) as Record<string, unknown>;

  return {
    id,
    name: text(record.name, 48) || "Home PC",
    os: text(record.os, 40) || "Desktop",
    hostname: text(record.hostname, 48),
    version: text(record.version, 16),
    cpu: text(record.cpu, 80),
    gpu: text(record.gpu, 80),
    cores: numberInRange(record.cores, 1, 512, 1),
    memoryGb: numberInRange(record.memoryGb, 0, 4096, 0),
    screen: {
      width: numberInRange(screen.width, 1, 15360, 1920),
      height: numberInRange(screen.height, 1, 15360, 1080),
    },
    stream: {
      width: numberInRange(stream.width, 1, 15360, 1920),
      height: numberInRange(stream.height, 1, 15360, 1080),
      fps: numberInRange(stream.fps, 1, 144, 30),
    },
  };
}

function listDevices() {
  return Array.from(agents.values()).map(({ device, busy }) => ({
    ...device,
    online: true,
    busy,
    paired: true,
  }));
}

function storedDevice(
  deviceId: string,
  info: DeviceInfo,
  online: boolean,
  busy: boolean,
) {
  return {
    id: deviceId,
    name: text(info.name, 48) || "Home PC",
    os: text(info.os, 40) || "Desktop",
    hostname: text(info.hostname, 48),
    version: text(info.version, 16),
    cpu: text(info.cpu, 80),
    gpu: text(info.gpu, 80),
    cores: numberInRange(info.cores, 1, 512, 1),
    memoryGb: numberInRange(info.memoryGb, 0, 4096, 0),
    screen: {
      width: numberInRange(info.screen?.width, 1, 15360, 1920),
      height: numberInRange(info.screen?.height, 1, 15360, 1080),
    },
    stream: {
      width: numberInRange(info.stream?.width, 1, 15360, 1920),
      height: numberInRange(info.stream?.height, 1, 15360, 1080),
      fps: numberInRange(info.stream?.fps, 1, 144, 30),
    },
    online,
    busy,
    paired: true,
  };
}

function ntfyTopicForPairingCode(code: string): string | null {
  const normalized = code.trim().toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (!normalized) return null;
  const digest = createHash("sha256")
    .update(`relay-device-v1:${normalized}`)
    .digest("hex");
  return `relay-d-${digest.slice(0, 32)}`;
}

function deviceNtfyTopic(deviceId: string): string | null {
  const hostCode = store.getHostCode(deviceId);
  return hostCode ? ntfyTopicForPairingCode(hostCode) : null;
}

function ntfyTopicForAccessCode(code: string): string | null {
  const normalized = normalizeKey(code);
  if (!normalized) return null;
  const digest = createHash("sha256")
    .update(`relay-v1:${normalized}`)
    .digest("hex");
  return `relay-${digest.slice(0, 32)}`;
}

function addOnlineAgents(devices: Array<Record<string, unknown>>) {
  const byId = new Map<string, Record<string, unknown>>();
  for (const device of devices) {
    if (typeof device.id === "string") byId.set(device.id, device);
  }
  for (const { device, busy } of agents.values()) {
    const existing = byId.get(device.id);
    byId.set(
      device.id,
      existing
        ? {
            ...existing,
            ...device,
            online: true,
            busy,
            ntfyTopic: existing.ntfyTopic ?? deviceNtfyTopic(device.id),
          }
        : {
            ...storedDevice(
              device.id,
              device as unknown as DeviceInfo,
              true,
              busy,
            ),
            permission: "owner",
            ntfyTopic: deviceNtfyTopic(device.id),
          },
    );
  }
  return Array.from(byId.values());
}

function storedDevicesForAuth(auth: { master: boolean; user: User | null }) {
  const items = auth.user
    ? store.listDevicesForUser(auth.user.id)
    : auth.master
      ? store.listOwnerDevices()
      : [];
  const devices = items.map((item) => ({
    ...storedDevice(item.id, item.info, false, false),
    ntfyTopic: deviceNtfyTopic(item.id),
    permission: item.permission,
  }));
  const seesEveryHost =
    auth.master || Boolean(auth.user && userHasOwnerPermissions(auth.user));
  return seesEveryHost ? addOnlineAgents(devices) : devices;
}

// Hosts listen on the ntfy topics of the signed-in users who can access them.
// This lets a Chromebook find a shared PC even when the relay API is blocked.
function agentNtfyTopics(
  ws: ServerWebSocket<WSData>,
  deviceId: string,
): string[] {
  let authorized =
    ws.data.authKind === "legacy" || ws.data.authKind === "device";
  if (!authorized && ws.data.authKind === "user" && ws.data.userId) {
    authorized = store.getDeviceAccess(ws.data.userId, deviceId) !== null;
  }
  if (!authorized) return [];
  const topics = new Set<string>();
  for (const code of store.listAccessCodesForDevice(deviceId)) {
    const topic = ntfyTopicForAccessCode(code);
    if (topic) topics.add(topic);
  }
  return Array.from(topics);
}

function syncAgentNtfyTopics(
  entry: AgentEntry,
  ws: ServerWebSocket<WSData>,
  deviceId: string,
): void {
  const topics = agentNtfyTopics(ws, deviceId);
  const signature = JSON.stringify(topics);
  if (entry.ntfyTopics === signature) return;
  entry.ntfyTopics = signature;
  safeSend(ws, JSON.stringify({ type: "ntfyTopics", topics }));
}

function devicesForClient(ws: ServerWebSocket<WSData>): unknown[] {
  if (ws.data.authKind === "user" && ws.data.userId) {
    const devices = store.listDevicesForUser(ws.data.userId).map((item) => {
      const entry = agents.get(item.id);
      return {
        ...storedDevice(item.id, item.info, Boolean(entry), entry?.busy ?? false),
        permission: item.permission,
      };
    });
    const user = store.getUser(ws.data.userId);
    return user && userHasOwnerPermissions(user)
      ? addOnlineAgents(devices)
      : devices;
  }
  const online = listDevices();
  if (ws.data.authKind !== "legacy") return online;
  const saved = store.listOwnerDevices();
  if (saved.length === 0) return online;
  const byId = new Map<string, unknown>();
  for (const device of online) {
    const entry = device as { id?: unknown };
    if (typeof entry.id === "string") byId.set(entry.id, device);
  }
  for (const item of saved) {
    if (byId.has(item.id)) continue;
    const entry = agents.get(item.id);
    byId.set(item.id, {
      ...storedDevice(item.id, item.info, Boolean(entry), entry?.busy ?? false),
      permission: item.permission,
    });
  }
  return Array.from(byId.values());
}

function broadcastDevices(): void {
  for (const client of webClients.values()) {
    safeSend(
      client,
      JSON.stringify({ type: "devices", devices: devicesForClient(client) }),
    );
  }
}

function endUnauthorizedSessionsForUser(userId: string): void {
  for (const [deviceId, clientId] of Array.from(activeSessions.entries())) {
    const ws = webClients.get(clientId);
    if (ws?.data.userId !== userId) continue;
    if (!store.getDeviceAccess(userId, deviceId)) {
      endActiveSession(deviceId, "Access removed.", clientId);
    }
  }
}

function broadcastAccount(userId: string): void {
  const user = store.getUser(userId);
  if (!user) return;
  endUnauthorizedSessionsForUser(userId);
  for (const client of webClients.values()) {
    if (client.data.userId !== userId) continue;
    safeSend(
      client,
      JSON.stringify({
        type: "account",
        user: publicUser(user),
        isOwner: userHasOwnerPermissions(user),
        devices: devicesForClient(client),
      }),
    );
  }
  broadcastDevices();
}

function clearPairingTimer(deviceId: string): void {
  const timer = pairingTimers.get(deviceId);
  if (timer) {
    clearTimeout(timer);
    pairingTimers.delete(deviceId);
  }
}

function schedulePairingRefresh(
  deviceId: string,
  ws: ServerWebSocket<WSData>,
): void {
  clearPairingTimer(deviceId);
  const timer = setTimeout(() => {
    pairingTimers.delete(deviceId);
    const current = agents.get(deviceId);
    if (
      current?.ws === ws &&
      !store.getDevice(deviceId)?.ownerUserId
    ) {
      sendPairingCode(deviceId, ws);
    }
  }, 9 * 60 * 1000);
  pairingTimers.set(deviceId, timer);
}

function sendPairingCode(
  deviceId: string,
  ws: ServerWebSocket<WSData>,
): void {
  try {
    const { code, expiresAt } = store.createPairingCode(deviceId);
    safeSend(ws, JSON.stringify({ type: "pairingCode", code, expiresAt }));
    schedulePairingRefresh(deviceId, ws);
  } catch {
    // The device was paired or removed.
  }
}

function endActiveSession(
  deviceId: string,
  reason: string,
  onlyClientId?: string,
): void {
  const clientId = activeSessions.get(deviceId);
  if (!clientId) return;
  if (onlyClientId && clientId !== onlyClientId) return;
  activeSessions.delete(deviceId);
  const web = webClients.get(clientId);
  if (web) {
    safeSend(
      web,
      JSON.stringify({
        type: "signal",
        from: deviceId,
        data: { type: "bye", reason },
      }),
    );
  }
  const agent = agents.get(deviceId);
  if (agent) {
    safeSend(
      agent.ws,
      JSON.stringify({
        type: "signal",
        from: clientId,
        data: { type: "bye" },
      }),
    );
  }
}

function disconnectUser(userId: string, exceptClientId?: string): void {
  for (const [clientId, ws] of Array.from(webClients.entries())) {
    if (ws.data.userId !== userId) continue;
    if (exceptClientId && clientId === exceptClientId) continue;
    for (const [deviceId, activeClient] of Array.from(activeSessions.entries())) {
      if (activeClient === clientId) {
        endActiveSession(deviceId, "Access removed.", clientId);
      }
    }
    safeSend(
      ws,
      JSON.stringify({
        type: "error",
        code: "unauthorized",
        message: "Account is not active.",
      }),
    );
    try {
      ws.close(4001, "unauthorized");
    } catch {
      // Already closed.
    }
    webClients.delete(clientId);
  }
  broadcastDevices();
}

function endSessionsForRemovedShare(deviceId: string, userId: string): void {
  const clientId = activeSessions.get(deviceId);
  if (!clientId) return;
  const ws = webClients.get(clientId);
  if (ws?.data.userId === userId) {
    endActiveSession(deviceId, "Access removed.", clientId);
  }
}

/* ------------------------------------------------------------------ */
/*  WebSocket handlers                                                 */
/* ------------------------------------------------------------------ */

function handleWebMessage(ws: ServerWebSocket<WSData>, message: any): void {
  if (message.type !== "signal") return;
  const target = text(message.target, 64);
  const data = message.data;
  if (!target || !data || typeof data !== "object") return;

  const agent = agents.get(target);
  if (!agent) {
    safeSend(
      ws,
      JSON.stringify({
        type: "signal-error",
        target,
        reason: "offline",
      }),
    );
    return;
  }

  if (ws.data.authKind === "user" && ws.data.userId) {
    const access = store.getDeviceAccess(ws.data.userId, target);
    if (!access) {
      safeSend(
        ws,
        JSON.stringify({
          type: "signal-error",
          target,
          reason: "forbidden",
        }),
      );
      return;
    }
    const inputType = typeof data.t === "string" ? data.t : "";
    if (
      access === "view" &&
      data.type === "control" &&
      !["p", "ack", "diag"].includes(inputType)
    ) {
      safeSend(
        ws,
        JSON.stringify({
          type: "signal-error",
          target,
          reason: "forbidden",
        }),
      );
      return;
    }
  }

  if (data.type === "offer" || data.type === "stream") {
    activeSessions.set(target, ws.data.id);
  } else if (
    data.type === "bye" &&
    activeSessions.get(target) === ws.data.id
  ) {
    activeSessions.delete(target);
  }

  safeSend(
    agent.ws,
    JSON.stringify({ type: "signal", from: ws.data.id, data }),
  );
}

function handleAgentMessage(ws: ServerWebSocket<WSData>, message: any): void {
  if (message.type === "register") {
    const device = sanitizeDevice(message.device);
    if (!device) return;

    if (
      ws.data.authKind === "device" &&
      ws.data.deviceId &&
      ws.data.deviceId !== device.id
    ) {
      safeSend(
        ws,
        JSON.stringify({
          type: "error",
          code: "invalid_device",
          message: "Device token does not match this PC.",
        }),
      );
      ws.close(4001, "invalid_device");
      return;
    }

    let saved: ReturnType<AccountsStore["registerDevice"]>;
    try {
      saved = store.registerDevice({
        deviceId: device.id,
        info: device as unknown as DeviceInfo,
        deviceToken:
          ws.data.authKind === "device"
            ? ws.data.deviceToken ?? undefined
            : undefined,
      });
    } catch (err) {
      const messageText =
        err instanceof AccountError ? err.message : "Device registration failed.";
      const code = err instanceof AccountError ? err.code : "device_error";
      safeSend(
        ws,
        JSON.stringify({ type: "error", code, message: messageText }),
      );
      ws.close(4001, "unauthorized");
      return;
    }

    const existing = agents.get(device.id);
    if (existing && existing.ws !== ws) {
      existing.ws.close(4002, "replaced");
    }

    ws.data.deviceId = device.id;
    agents.set(device.id, { ws, device, busy: false });

    if (saved.issuedToken) {
      safeSend(
        ws,
        JSON.stringify({ type: "deviceToken", token: saved.issuedToken }),
      );
    }
    try {
      const hostCode = store.ensureHostCode(device.id);
      safeSend(ws, JSON.stringify({ type: "pairingCode", code: hostCode }));
    } catch {
      // Pairing stays unavailable until the device registers again.
    }
    const registered = agents.get(device.id);
    if (registered && registered.ws === ws) {
      syncAgentNtfyTopics(registered, ws, device.id);
    }

    broadcastDevices();
    return;
  }

  if (message.type === "pairingCodeRequest") {
    const deviceId = ws.data.deviceId;
    if (!deviceId) return;
    const entry = agents.get(deviceId);
    if (!entry || entry.ws !== ws) return;
    try {
      const code = store.rotateHostCode(deviceId);
      endActiveSession(deviceId, "The host randomized the pairing code.");
      safeSend(ws, JSON.stringify({ type: "pairingCode", code }));
      broadcastDevices();
    } catch {
      // Keep the current code if rotation failed.
    }
    return;
  }

  if (message.type === "stopSession") {
    const deviceId = ws.data.deviceId;
    if (!deviceId) return;
    const entry = agents.get(deviceId);
    if (!entry || entry.ws !== ws) return;
    endActiveSession(deviceId, "The session ended on the host.");
    return;
  }

  if (message.type === "presence") {
    const deviceId = ws.data.deviceId;
    if (!deviceId) return;
    const entry = agents.get(deviceId);
    if (!entry || entry.ws !== ws) return;
    const busy = Boolean(message.busy);
    if (entry.busy === busy) return;
    entry.busy = busy;
    broadcastDevices();
    return;
  }

  if (message.type === "signal") {
    const deviceId = ws.data.deviceId;
    if (!deviceId) return;
    const target = text(message.target, 64);
    const data = message.data;
    if (!target || !data || typeof data !== "object") return;
    const client = webClients.get(target);
    if (!client) return;
    if (client.data.authKind === "user" && client.data.userId) {
      if (!store.getDeviceAccess(client.data.userId, deviceId)) return;
    }
    if (data.type === "bye" && activeSessions.get(deviceId) === target) {
      activeSessions.delete(deviceId);
    }
    safeSend(
      client,
      JSON.stringify({ type: "signal", from: deviceId, data }),
    );
  }
}

function handleMessage(ws: ServerWebSocket<WSData>, raw: unknown): void {
  if (typeof raw !== "string") return;
  let message: any;
  try {
    message = JSON.parse(raw);
  } catch {
    return;
  }
  if (!message || typeof message !== "object" || typeof message.type !== "string") {
    return;
  }

  if (ws.data.role === "web") handleWebMessage(ws, message);
  else handleAgentMessage(ws, message);
}

function recordAuthFailure(ip: string): void {
  const now = Date.now();
  const current = authFailures.get(ip);
  if (!current || current.resetAt <= now) {
    authFailures.set(ip, { count: 1, resetAt: now + AUTH_WINDOW_MS });
  } else {
    current.count += 1;
  }
}

function isRateLimited(ip: string): boolean {
  const current = authFailures.get(ip);
  if (!current) return false;
  if (current.resetAt <= Date.now()) {
    authFailures.delete(ip);
    return false;
  }
  return current.count >= AUTH_MAX_FAILURES;
}

/* ------------------------------------------------------------------ */
/*  Static files                                                       */
/* ------------------------------------------------------------------ */

const MIME_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".map": "application/json; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
};

const SECURITY_HEADERS: Record<string, string> = {
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "X-Frame-Options": "DENY",
};

async function serveStatic(pathname: string): Promise<Response> {
  const decoded = decodeURIComponent(pathname);
  const relative = decoded === "/" ? "/index.html" : decoded;
  const filePath = resolve(DIST_DIR, `.${relative}`);

  if (filePath !== DIST_DIR && !filePath.startsWith(`${DIST_DIR}${sep}`)) {
    return new Response("Forbidden", { status: 403 });
  }

  let file = Bun.file(filePath);
  let exists = await file.exists();

  if (!exists && !extname(relative)) {
    file = Bun.file(resolve(DIST_DIR, "index.html"));
    exists = await file.exists();
  }

  if (!exists) {
    return new Response("Not found", {
      status: 404,
      headers: { "Content-Type": "text/plain; charset=utf-8" },
    });
  }

  const extension = extname(file.name ?? "").toLowerCase();
  const isHashedAsset = relative.startsWith("/assets/");
  return new Response(file, {
    headers: {
      ...SECURITY_HEADERS,
      "Content-Type": MIME_TYPES[extension] ?? "application/octet-stream",
      "Cache-Control": isHashedAsset
        ? "public, max-age=31536000, immutable"
        : "no-cache",
    },
  });
}

/* ------------------------------------------------------------------ */
/*  HTTP API                                                           */
/* ------------------------------------------------------------------ */

const API_HEADERS: Record<string, string> = {
  ...SECURITY_HEADERS,
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Authorization, Content-Type, Client-Id, X-Relay-Client, X-Relay-Key",
  "Cache-Control": "no-store",
};

const PUBLIC_DOWNLOADS = [
  "Relay-unsigned.ipa",
  "Relay-android.apk",
  "Relay-Share.zip",
] as const;

const DOWNLOAD_CONTENT_TYPES: Record<string, string> = {
  ".zip": "application/zip",
  ".exe": "application/octet-stream",
  ".ipa": "application/octet-stream",
  ".apk": "application/vnd.android.package-archive",
};

function apiJson(data: unknown, status = 200): Response {
  return Response.json(data, { status, headers: API_HEADERS });
}

function apiError(err: unknown): Response {
  if (err instanceof AccountError) {
    return apiJson({ error: err.message, code: err.code }, err.status);
  }
  return apiJson({ error: "Something went wrong.", code: "server_error" }, 500);
}

function publicUser(user: User) {
  return {
    id: user.id,
    username: user.username,
    displayName: user.displayName,
    role: user.role,
    accessCode: user.accessCode,
    theme: user.theme,
    testingMode: user.testingMode,
    canUseTestingMode: isTestingAccountName(user.username),
  };
}

function httpAuth(request: Request): { master: boolean; user: User | null } {
  const authHeader = request.headers.get("authorization") ?? "";
  let code = authHeader.toLowerCase().startsWith("bearer ")
    ? authHeader.slice(7).trim()
    : "";
  if (!code) code = (request.headers.get("x-relay-key") ?? "").trim();
  if (!code) return { master: false, user: null };
  if (safeEqual(normalizeKey(code), ACCESS_KEY)) {
    return { master: true, user: null };
  }
  return { master: false, user: store.findUserByAccessCode(code) };
}

async function readJsonBody(request: Request): Promise<Record<string, unknown>> {
  try {
    const value = await request.json();
    if (value && typeof value === "object") return value as Record<string, unknown>;
  } catch {
    // Treat a missing or invalid body as an empty object.
  }
  return {};
}

async function handleApi(request: Request, url: URL, ip: string): Promise<Response> {
  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: API_HEADERS });
  }

  if (isRateLimited(ip)) {
    return apiJson(
      { error: "Too many attempts. Try again later.", code: "rate_limited" },
      429,
    );
  }

  const path = url.pathname.replace(/\/+$/, "") || "/";
  const auth = httpAuth(request);
  if (!auth.master && !auth.user) {
    recordAuthFailure(ip);
    return apiError(
      new AccountError(401, "unauthorized", "Access code not accepted."),
    );
  }
  authFailures.delete(ip);
  const isOwner =
    auth.master || (auth.user ? userHasOwnerPermissions(auth.user) : false);

  if (path === "/api/me" && request.method === "GET") {
    if (!auth.master && !auth.user) {
      return apiError(new AccountError(401, "unauthorized", "Access code not accepted."));
    }
    return apiJson({
      user: auth.user ? publicUser(auth.user) : null,
      isOwner,
      themes: THEMES,
      iceServers,
    });
  }

  if (path === "/api/devices" && request.method === "GET") {
    return apiJson({ devices: storedDevicesForAuth(auth) });
  }

  if (
    path === "/api/me/testing-mode" &&
    (request.method === "PUT" || request.method === "POST")
  ) {
    if (!auth.user) {
      return apiError(
        new AccountError(401, "unauthorized", "Sign in with the testing account first."),
      );
    }
    try {
      const body = await readJsonBody(request);
      if (typeof body.enabled !== "boolean") {
        return apiError(
          new AccountError(400, "invalid_testing_mode", "Choose whether testing mode is on or off."),
        );
      }
      const updated = store.setTestingMode(auth.user.id, body.enabled);
      broadcastAccount(updated.id);
      return apiJson({
        user: publicUser(updated),
        isOwner: userHasOwnerPermissions(updated),
      });
    } catch (err) {
      return apiError(err);
    }
  }

  if (path === "/api/me/theme" && (request.method === "PUT" || request.method === "POST")) {
    if (!auth.user) {
      return apiError(new AccountError(401, "unauthorized", "Sign in with a personal access code first."));
    }
    try {
      const body = await readJsonBody(request);
      const updated = store.setUserTheme(auth.user.id, body.theme);
      return apiJson({ user: publicUser(updated) });
    } catch (err) {
      return apiError(err);
    }
  }

  if (path === "/api/me/access-code" && request.method === "POST") {
    if (!auth.user) {
      return apiError(new AccountError(401, "unauthorized", "Sign in with a personal access code first."));
    }
    try {
      const body = await readJsonBody(request);
      const next = body.accessCode ?? body.code;
      const updated = store.changeOwnAccessCode(auth.user.id, typeof next === "string" ? next : "");
      // Keep only the tab that made this change connected; it immediately
      // reconnects with the new code. Every other socket is signed out.
      const currentClient =
        request.headers.get("x-relay-client") ??
        request.headers.get("client-id") ??
        undefined;
      disconnectUser(updated.id, currentClient);
      writeAccessCodesFile();
      return apiJson({ user: publicUser(updated) });
    } catch (err) {
      return apiError(err);
    }
  }

  if (path === "/api/pair" && request.method === "POST") {
    if (!auth.master && !auth.user) {
      return apiError(
        new AccountError(401, "unauthorized", "Sign in with an access code to pair a PC."),
      );
    }
    try {
      const body = await readJsonBody(request);
      const code = typeof body.code === "string" ? body.code : "";
      const device = auth.master
        ? store.redeemHostCodeForOwner(code)
        : store.redeemHostCode(code, auth.user!.id);
      broadcastDevices();
      const entry = agents.get(device.id);
      return apiJson({
        ok: true,
        device: {
          ...storedDevice(device.id, device.info, Boolean(entry), entry?.busy ?? false),
          ntfyTopic: deviceNtfyTopic(device.id),
        },
      });
    } catch (err) {
      return apiError(err);
    }
  }

  if (path === "/api/users" && request.method === "GET") {
    if (!isOwner) {
      return apiError(new AccountError(403, "forbidden", "Only the owner can manage access codes."));
    }
    return apiJson({ users: store.listAllUsers().map(publicUser) });
  }

  if (path === "/api/users" && request.method === "POST") {
    if (!isOwner) {
      return apiError(new AccountError(403, "forbidden", "Only the owner can add users."));
    }
    try {
      const body = await readJsonBody(request);
      const created = await store.createAccessUser({
        username: typeof body.username === "string" ? body.username : undefined,
        displayName: typeof body.displayName === "string" ? body.displayName : undefined,
        accessCode: typeof body.accessCode === "string" ? body.accessCode : undefined,
      });
      writeAccessCodesFile();
      return apiJson({ user: publicUser(created) }, 201);
    } catch (err) {
      return apiError(err);
    }
  }

  const codeMatch = path.match(/^\/api\/users\/([^/]+)\/access-code$/);
  if (codeMatch && (request.method === "POST" || request.method === "PUT")) {
    if (!isOwner) {
      return apiError(new AccountError(403, "forbidden", "Only the owner can change other access codes."));
    }
    try {
      const body = await readJsonBody(request);
      const next = body.accessCode ?? body.code;
      const updated = store.setAccessCode(
        decodeURIComponent(codeMatch[1]),
        typeof next === "string" ? next : "",
      );
      disconnectUser(updated.id);
      writeAccessCodesFile();
      return apiJson({ user: publicUser(updated) });
    } catch (err) {
      return apiError(err);
    }
  }

  const userMatch = path.match(/^\/api\/users\/([^/]+)$/);
  if (userMatch && request.method === "DELETE") {
    if (!isOwner) {
      return apiError(
        new AccountError(403, "forbidden", "Only the owner can delete access."),
      );
    }
    try {
      const targetId = decodeURIComponent(userMatch[1]);
      if (auth.user?.id === targetId) {
        return apiError(
          new AccountError(
            400,
            "cannot_delete_self",
            "You cannot delete your own access.",
          ),
        );
      }
      const deleted = store.deleteAccessUser(targetId);
      disconnectUser(deleted.id);
      writeAccessCodesFile();
      return apiJson({ ok: true, user: publicUser(deleted) });
    } catch (err) {
      return apiError(err);
    }
  }

  if (path === "/api/downloads" && request.method === "GET") {
    const files: { name: string; size: number }[] = [];
    for (const name of PUBLIC_DOWNLOADS) {
      const file = Bun.file(resolve(DOWNLOADS_DIR, name));
      if (!(await file.exists())) continue;
      files.push({ name, size: file.size });
    }
    return apiJson({ files });
  }

  const downloadMatch = path.match(/^\/api\/downloads\/([^/]+)$/);
  if (downloadMatch && request.method === "GET") {
    let name: string;
    try {
      name = decodeURIComponent(downloadMatch[1]);
    } catch {
      return apiJson({ error: "Download not found.", code: "not_found" }, 404);
    }
    if (!(PUBLIC_DOWNLOADS as readonly string[]).includes(name)) {
      return apiJson({ error: "Download not found.", code: "not_found" }, 404);
    }
    const file = Bun.file(resolve(DOWNLOADS_DIR, name));
    if (!(await file.exists())) {
      return apiJson(
        { error: "That download is not on this relay server.", code: "not_found" },
        404,
      );
    }
    const extension = extname(name).toLowerCase();
    return new Response(file, {
      headers: {
        ...SECURITY_HEADERS,
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Expose-Headers": "Content-Disposition, Content-Length",
        "Content-Type":
          DOWNLOAD_CONTENT_TYPES[extension] ?? "application/octet-stream",
        "Content-Disposition": `attachment; filename="${name}"`,
        "Content-Length": String(file.size),
        "Cache-Control": "no-store",
      },
    });
  }

  return apiJson({ error: "Not found.", code: "not_found" }, 404);
}

/* ------------------------------------------------------------------ */
/*  Server                                                             */
/* ------------------------------------------------------------------ */

const server = Bun.serve<WSData>({
  hostname: HOST,
  port: PORT,
  maxRequestBodySize: 1024 * 1024,
  async fetch(request, serverInstance) {
    const url = new URL(request.url);
    const forwarded =
      request.headers.get("cf-connecting-ip")?.trim() ||
      request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
      "";
    const ip =
      forwarded || serverInstance.requestIP(request)?.address || "unknown";

    if (url.pathname === "/ws") {

      if (isRateLimited(ip)) {
        return new Response("Too many attempts. Try again later.", {
          status: 429,
          headers: { "Content-Type": "text/plain; charset=utf-8" },
        });
      }

      const roleParam = url.searchParams.get("role");
      if (roleParam !== "web" && roleParam !== "agent") {
        return new Response("Unknown role.", { status: 400 });
      }

      const rawKey = url.searchParams.get("key") ?? "";
      const providedKey = normalizeKey(rawKey);
      let authed = safeEqual(providedKey, ACCESS_KEY);
      let authKind: AuthKind = "legacy";
      let userId: string | null = null;
      if (!authed) {
        const user = store.findUserByAccessCode(rawKey);
        if (user) {
          authed = true;
          authKind = "user";
          userId = user.id;
        }
      }
      if (authed) authFailures.delete(ip);
      else recordAuthFailure(ip);

      const data: WSData = {
        role: roleParam,
        id: randomUUID(),
        authed,
        authKind,
        userId,
        deviceId: null,
        deviceToken: null,
      };

      if (serverInstance.upgrade(request, { data })) return;
      return new Response("WebSocket upgrade failed.", { status: 400 });
    }

    if (url.pathname.startsWith("/api/")) {
      if (url.pathname === "/api/health") {
        if (request.method === "OPTIONS") {
          return new Response(null, {
            status: 204,
            headers: {
              ...SECURITY_HEADERS,
              "Access-Control-Allow-Origin": "*",
              "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
              "Access-Control-Allow-Headers": "Cache-Control",
              "Cache-Control": "no-store",
            },
          });
        }
        return Response.json(
          {
            ok: true,
            version: VERSION,
            devicesOnline: agents.size,
          },
          {
            headers: {
              ...SECURITY_HEADERS,
              "Access-Control-Allow-Origin": "*",
              "Cache-Control": "no-store",
            },
          },
        );
      }
      return handleApi(request, url, ip);
    }

    if (request.method !== "GET" && request.method !== "HEAD") {
      return new Response("Method not allowed.", {
        status: 405,
        headers: { "Content-Type": "text/plain; charset=utf-8" },
      });
    }

    const indexFile = Bun.file(resolve(DIST_DIR, "index.html"));
    if (url.pathname === "/" && !(await indexFile.exists())) {
      return new Response(
        "Relay API is running. Start the web app with: bun run dev",
        {
          status: 200,
          headers: { "Content-Type": "text/plain; charset=utf-8" },
        },
      );
    }

    try {
      return await serveStatic(url.pathname);
    } catch {
      return new Response("Bad request.", { status: 400 });
    }
  },
  websocket: {
    maxPayloadLength: 1024 * 1024,
    idleTimeout: 120,
    open(ws) {
      if (!ws.data.authed) {
        safeSend(
          ws,
          JSON.stringify({
            type: "error",
            code: "unauthorized",
            message: "Access key not accepted.",
          }),
        );
        // Let the rejection reach clients through tunnels before closing.
        setTimeout(() => {
          try {
            ws.close(4001, "unauthorized");
          } catch {
            // The client already closed the socket.
          }
        }, 250);
        return;
      }

      if (ws.data.role === "web") {
        webClients.set(ws.data.id, ws);
        const user = ws.data.userId ? store.getUser(ws.data.userId) : null;
        safeSend(
          ws,
          JSON.stringify({
            type: "welcome",
            clientId: ws.data.id,
            iceServers,
            devices: devicesForClient(ws),
            version: VERSION,
            user: user ? publicUser(user) : null,
            isOwner:
              ws.data.authKind === "legacy" ||
              (user ? userHasOwnerPermissions(user) : false),
          }),
        );
      } else {
        safeSend(
          ws,
          JSON.stringify({
            type: "welcome",
            clientId: ws.data.id,
            iceServers,
            version: VERSION,
          }),
        );
      }
    },
    message(ws, raw) {
      if (!ws.data.authed) return;
      handleMessage(ws, raw);
    },
    close(ws) {
      if (ws.data.role === "web") {
        webClients.delete(ws.data.id);
        for (const [deviceId, clientId] of Array.from(activeSessions.entries())) {
          if (clientId === ws.data.id) {
            endActiveSession(deviceId, "The browser disconnected.", ws.data.id);
          }
        }
        return;
      }

      const deviceId = ws.data.deviceId;
      if (deviceId && agents.get(deviceId)?.ws === ws) {
        agents.delete(deviceId);
        broadcastDevices();
      }
    },
  },
});

const heartbeat = setInterval(() => {
  const payload = JSON.stringify({ type: "heartbeat" });
  for (const client of webClients.values()) safeSend(client, payload);
  for (const [deviceId, agent] of agents) {
    syncAgentNtfyTopics(agent, agent.ws, deviceId);
    safeSend(agent.ws, payload);
  }
}, 25_000);

function shutdown(): void {
  clearInterval(heartbeat);
  server.stop(true);
  process.exit(0);
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

const localUrl = `http://localhost:${PORT}`;
console.log("");
console.log(`  RELAY  v${VERSION}  relay server`);
console.log(`  Local      ${localUrl}`);
console.log(
  generatedKey
    ? `  Access key ${generatedKey}   (temporary - set RELAY_ACCESS_KEY to keep it)`
    : "  Access key from RELAY_ACCESS_KEY",
);
console.log(
  `  Network    ${HOST === "127.0.0.1" ? "local only (set RELAY_HOST=0.0.0.0 to share on your network)" : HOST}`,
);
console.log(
  `  ICE        ${turnUrl ? "STUN + TURN configured" : "STUN only (set RELAY_TURN_URL for hard networks)"}`,
);
console.log("");
