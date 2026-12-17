import type { ServerWebSocket } from "bun";
import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { extname, resolve, sep } from "node:path";

const PORT = Number(process.env.RELAY_PORT ?? 8787);
const HOST = process.env.RELAY_HOST ?? "127.0.0.1";
const DIST_DIR = resolve(import.meta.dir, "../dist");
const VERSION = "0.1.0";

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

type WSData = {
  role: Role;
  id: string;
  authed: boolean;
  deviceId: string | null;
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
};

/* ------------------------------------------------------------------ */
/*  State                                                              */
/* ------------------------------------------------------------------ */

const webClients = new Map<string, ServerWebSocket<WSData>>();
const agents = new Map<string, AgentEntry>();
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
  }));
}

function broadcastDevices(): void {
  const payload = JSON.stringify({ type: "devices", devices: listDevices() });
  for (const client of webClients.values()) safeSend(client, payload);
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

  safeSend(
    agent.ws,
    JSON.stringify({ type: "signal", from: ws.data.id, data }),
  );
}

function handleAgentMessage(ws: ServerWebSocket<WSData>, message: any): void {
  if (message.type === "register") {
    const device = sanitizeDevice(message.device);
    if (!device) return;

    const existing = agents.get(device.id);
    if (existing && existing.ws !== ws) {
      existing.ws.close(4002, "replaced");
    }

    ws.data.deviceId = device.id;
    agents.set(device.id, { ws, device, busy: false });
    broadcastDevices();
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
/*  Server                                                             */
/* ------------------------------------------------------------------ */

const server = Bun.serve<WSData>({
  hostname: HOST,
  port: PORT,
  maxRequestBodySize: 1024 * 1024,
  async fetch(request, serverInstance) {
    const url = new URL(request.url);

    if (url.pathname === "/ws") {
      const ip =
        serverInstance.requestIP(request)?.address ?? "unknown";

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

      const providedKey = normalizeKey(url.searchParams.get("key"));
      const authed = safeEqual(providedKey, ACCESS_KEY);
      if (authed) authFailures.delete(ip);
      else recordAuthFailure(ip);

      const data: WSData = {
        role: roleParam,
        id: randomUUID(),
        authed,
        deviceId: null,
      };

      if (serverInstance.upgrade(request, { data })) return;
      return new Response("WebSocket upgrade failed.", { status: 400 });
    }

    if (url.pathname === "/api/health") {
      return Response.json(
        {
          ok: true,
          version: VERSION,
          devicesOnline: agents.size,
        },
        { headers: { ...SECURITY_HEADERS, "Cache-Control": "no-store" } },
      );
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
        ws.close(4001, "unauthorized");
        return;
      }

      if (ws.data.role === "web") {
        webClients.set(ws.data.id, ws);
        safeSend(
          ws,
          JSON.stringify({
            type: "welcome",
            clientId: ws.data.id,
            iceServers,
            devices: listDevices(),
            version: VERSION,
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
      handleMessage(ws, raw);
    },
    close(ws) {
      if (ws.data.role === "web") {
        webClients.delete(ws.data.id);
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
  for (const agent of agents.values()) safeSend(agent.ws, payload);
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
