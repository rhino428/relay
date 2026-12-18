import { relayApiUrl } from "./relay";
import type { Device, DownloadFile, IceServer, ThemeId, UserInfo } from "../types";

type ApiOptions = {
  method?: "GET" | "POST" | "PUT" | "DELETE";
  key?: string | null;
  body?: Record<string, unknown>;
  clientId?: string;
  timeoutMs?: number;
};

export class ApiError extends Error {
  status: number;
  code?: string;

  constructor(message: string, status: number, code?: string) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
  }
}

async function apiRequest<T>(path: string, options: ApiOptions = {}): Promise<T> {
  const headers: Record<string, string> = {};
  if (options.body) headers["Content-Type"] = "application/json";
  if (options.key) headers.Authorization = `Bearer ${options.key}`;
  if (options.clientId) headers["X-Relay-Client"] = options.clientId;
  const controller = options.timeoutMs ? new AbortController() : null;
  const timer = controller
    ? window.setTimeout(() => controller.abort(), options.timeoutMs)
    : undefined;
  let response: Response;
  try {
    response = await fetch(`${relayApiUrl()}${path}`, {
      method: options.method ?? "GET",
      headers,
      body: options.body ? JSON.stringify(options.body) : undefined,
      signal: controller?.signal,
    });
  } catch {
    throw new Error("Cannot reach the relay server. Check your connection.");
  } finally {
    if (timer !== undefined) window.clearTimeout(timer);
  }
  let data: Record<string, unknown> = {};
  try {
    data = (await response.json()) as Record<string, unknown>;
  } catch {
    data = {};
  }
  if (!response.ok) {
    throw new ApiError(
      typeof data.error === "string" ? data.error : "The relay refused that request.",
      response.status,
      typeof data.code === "string" ? data.code : undefined,
    );
  }
  return data as T;
}

export function getMe(
  key: string,
): Promise<{ user: UserInfo | null; isOwner: boolean; iceServers?: IceServer[] }> {
  return apiRequest("/api/me", { key, timeoutMs: 5000 });
}

export function listDevices(key: string): Promise<{ devices: Device[] }> {
  return apiRequest("/api/devices", { key, timeoutMs: 5000 });
}

export function pairWithCode(
  key: string,
  code: string,
): Promise<{ ok: boolean; device: Device }> {
  return apiRequest("/api/pair", { method: "POST", key, body: { code } });
}

export function saveThemePreference(
  key: string,
  theme: ThemeId,
): Promise<{ user: UserInfo }> {
  return apiRequest("/api/me/theme", { method: "PUT", key, body: { theme } });
}

export function setTestingMode(
  key: string,
  enabled: boolean,
): Promise<{ user: UserInfo; isOwner: boolean }> {
  return apiRequest("/api/me/testing-mode", {
    method: "POST",
    key,
    body: { enabled },
  });
}

export function changeOwnAccessCode(
  key: string,
  accessCode: string,
  clientId?: string,
): Promise<{ user: UserInfo }> {
  return apiRequest("/api/me/access-code", {
    method: "POST",
    key,
    clientId,
    body: { accessCode },
  });
}

export function listUsers(key: string): Promise<{ users: UserInfo[] }> {
  return apiRequest("/api/users", { key });
}

export function createUser(
  key: string,
  input: { displayName: string; username?: string; accessCode?: string },
): Promise<{ user: UserInfo }> {
  return apiRequest("/api/users", { method: "POST", key, body: input });
}

export function setUserAccessCode(
  key: string,
  userId: string,
  accessCode: string,
): Promise<{ user: UserInfo }> {
  return apiRequest(`/api/users/${encodeURIComponent(userId)}/access-code`, {
    method: "POST",
    key,
    body: { accessCode },
  });
}

export function deleteUser(
  key: string,
  userId: string,
): Promise<{ ok: boolean; user: UserInfo }> {
  return apiRequest(`/api/users/${encodeURIComponent(userId)}`, {
    method: "DELETE",
    key,
  });
}

export function listDownloads(key: string): Promise<{ files: DownloadFile[] }> {
  return apiRequest("/api/downloads", { key });
}

export async function downloadFile(key: string, name: string): Promise<Blob> {
  let response: Response;
  try {
    response = await fetch(
      `${relayApiUrl()}/api/downloads/${encodeURIComponent(name)}`,
      { headers: { Authorization: `Bearer ${key}` } },
    );
  } catch {
    throw new Error("Cannot reach the relay server. Check your connection.");
  }
  if (!response.ok) {
    let message = "The relay refused that download.";
    try {
      const data = (await response.json()) as { error?: unknown };
      if (typeof data.error === "string") message = data.error;
    } catch {
      // The error response was not JSON.
    }
    throw new Error(message);
  }
  return response.blob();
}
