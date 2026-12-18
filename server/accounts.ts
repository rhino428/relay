import { Database } from "bun:sqlite";
import { createHash, randomBytes } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";

export type UserRole = "owner" | "member";
export type Permission = "control" | "view";
export const THEMES = [
  "sky",
  "midnight",
  "forest",
  "sunset",
  "ocean",
  "rose",
  "grape",
  "sand",
] as const;
export type ThemeId = (typeof THEMES)[number];

// This account can turn on a temporary owner mode while the owner tests Relay.
export const TESTING_ACCOUNT_USERNAME = "testeraccount";

export function isThemeId(value: unknown): value is ThemeId {
  return typeof value === "string" && (THEMES as readonly string[]).includes(value);
}

export function isTestingAccountName(username: string): boolean {
  return (
    typeof username === "string" &&
    username.trim().toLowerCase() === TESTING_ACCOUNT_USERNAME
  );
}

export function userHasOwnerPermissions(user: {
  role: UserRole;
  username: string;
  testingMode?: boolean;
}): boolean {
  return (
    user.role === "owner" ||
    (isTestingAccountName(user.username) && Boolean(user.testingMode))
  );
}

export type User = {
  id: string;
  username: string;
  displayName: string;
  role: UserRole;
  disabled: boolean;
  createdAt: number;
  accessCode: string;
  theme: ThemeId;
  testingMode: boolean;
};

export type DeviceInfo = {
  name?: string;
  os?: string;
  hostname?: string;
  version?: string;
  cpu?: string;
  gpu?: string;
  cores?: number;
  memoryGb?: number;
  screen?: { width: number; height: number };
  stream?: { width: number; height: number; fps: number };
  [key: string]: unknown;
};

export type DeviceRecord = {
  id: string;
  ownerUserId: string | null;
  info: DeviceInfo;
  pairedAt: number | null;
  createdAt: number;
};

export type DeviceListItem = {
  id: string;
  ownerUserId: string | null;
  ownerUsername: string | null;
  permission: "owner" | Permission;
  info: DeviceInfo;
  pairedAt: number | null;
};

export type DeviceShare = {
  deviceId: string;
  userId: string;
  username: string;
  displayName: string;
  permission: Permission;
  createdAt: number;
};

export class AccountError extends Error {
  status: number;
  code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

type UserRow = {
  id: string;
  username: string;
  display_name: string;
  password_hash: string;
  role: UserRole;
  disabled: number;
  created_at: number;
  access_code: string | null;
  theme: string | null;
  testing_mode: number | null;
};

type DeviceRow = {
  id: string;
  owner_user_id: string | null;
  info_json: string;
  token_hash: string | null;
  pairing_code_hash: string | null;
  pairing_expires_at: number | null;
  paired_at: number | null;
  created_at: number;
  host_code: string | null;
};

type ShareRow = {
  device_id: string;
  user_id: string;
  permission: Permission;
  created_at: number;
  revoked_at: number | null;
  username?: string;
  display_name?: string;
};

const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const PAIRING_TTL_MS = 10 * 60 * 1000;
const USERNAME_RE = /^[A-Za-z0-9_.-]+$/;
const DEVICE_ID_RE = /^[A-Za-z0-9_-]{6,64}$/;
const ACCESS_CODE_RE = /^[A-Za-z0-9_$-]{1,64}$/;

function now(): number {
  return Date.now();
}

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function newToken(): string {
  return randomBytes(32).toString("base64url");
}

function newCode(): string {
  const bytes = randomBytes(8);
  let raw = "";
  for (const byte of bytes) raw += CODE_ALPHABET[byte % CODE_ALPHABET.length];
  return `${raw.slice(0, 4)}-${raw.slice(4)}`;
}

function normalizeCode(value: unknown): string {
  return typeof value === "string"
    ? value.trim().toUpperCase().replace(/[^A-Z0-9]/g, "")
    : "";
}

function normalizeAccessCode(value: unknown): string {
  return typeof value === "string" ? value.trim().toLowerCase() : "";
}

function validateAccessCode(value: string): string {
  const code = value.trim();
  if (!ACCESS_CODE_RE.test(code)) {
    throw new AccountError(
      400,
      "invalid_access_code",
      "Access code must be 1-64 letters, numbers, dashes, underscores or $.",
    );
  }
  return code;
}

function makeAccessCode(): string {
  const bytes = randomBytes(8);
  let raw = "";
  for (const byte of bytes) raw += CODE_ALPHABET[byte % CODE_ALPHABET.length].toLowerCase();
  return `${raw.slice(0, 4)}-${raw.slice(4)}`;
}

function makeHostCode(): string {
  const bytes = randomBytes(8);
  let raw = "";
  for (const byte of bytes) raw += CODE_ALPHABET[byte % CODE_ALPHABET.length];
  return `${raw.slice(0, 4)}-${raw.slice(4)}`;
}

function normalizeHostCode(value: unknown): string {
  const raw = normalizeCode(value);
  if (raw.length === 8) return `${raw.slice(0, 4)}-${raw.slice(4)}`;
  return raw;
}

function validateUsername(username: string): string {
  const value = username.trim();
  if (!USERNAME_RE.test(value)) {
    throw new AccountError(
      400,
      "invalid_username",
      "Username can only use letters, numbers, dots, dashes, and underscores.",
    );
  }
  return value;
}

function validatePassword(password: string): void {
  if (typeof password !== "string" || password.length < 8) {
    throw new AccountError(
      400,
      "weak_password",
      "Password must be at least 8 characters.",
    );
  }
  if (password.length > 200) {
    throw new AccountError(400, "invalid_password", "Password is too long.");
  }
}

function toUser(row: UserRow): User {
  return {
    id: row.id,
    username: row.username,
    displayName: row.display_name,
    role: row.role,
    disabled: Boolean(row.disabled),
    createdAt: row.created_at,
    accessCode: row.access_code ?? "",
    theme: isThemeId(row.theme) ? row.theme : "sky",
    testingMode:
      isTestingAccountName(row.username) && Boolean(row.testing_mode),
  };
}

function toDevice(row: DeviceRow): DeviceRecord {
  let info: DeviceInfo = {};
  try {
    const parsed = JSON.parse(row.info_json);
    if (parsed && typeof parsed === "object") info = parsed as DeviceInfo;
  } catch {
    info = {};
  }
  return {
    id: row.id,
    ownerUserId: row.owner_user_id,
    info,
    pairedAt: row.paired_at,
    createdAt: row.created_at,
  };
}

export class AccountsStore {
  readonly db: Database;

  constructor(path: string) {
    if (path !== ":memory:") {
      mkdirSync(dirname(path), { recursive: true });
    }
    this.db = new Database(path);
    this.db.exec("PRAGMA foreign_keys = ON;");
    try {
      this.db.exec("PRAGMA journal_mode = WAL;");
    } catch {
      // In-memory databases do not use WAL.
    }
    this.migrate();
  }

  close(): void {
    this.db.close();
  }

  private migrate(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS users (
        id TEXT PRIMARY KEY,
        username TEXT NOT NULL UNIQUE COLLATE NOCASE,
        display_name TEXT NOT NULL,
        password_hash TEXT NOT NULL,
        role TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('owner', 'member')),
        disabled INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS sessions (
        token_hash TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        created_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS invites (
        code_hash TEXT PRIMARY KEY,
        created_by TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        created_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL,
        used_by TEXT REFERENCES users(id),
        used_at INTEGER
      );

      CREATE TABLE IF NOT EXISTS devices (
        id TEXT PRIMARY KEY,
        owner_user_id TEXT REFERENCES users(id),
        info_json TEXT NOT NULL DEFAULT '{}',
        token_hash TEXT UNIQUE,
        pairing_code_hash TEXT UNIQUE,
        pairing_expires_at INTEGER,
        paired_at INTEGER,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS device_shares (
        device_id TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        permission TEXT NOT NULL DEFAULT 'control'
          CHECK (permission IN ('control', 'view')),
        created_at INTEGER NOT NULL,
        revoked_at INTEGER,
        PRIMARY KEY (device_id, user_id)
      );

      CREATE TABLE IF NOT EXISTS owner_devices (
        device_id TEXT PRIMARY KEY REFERENCES devices(id) ON DELETE CASCADE,
        paired_at INTEGER NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
      CREATE INDEX IF NOT EXISTS idx_shares_user ON device_shares(user_id);
    `);

    this.ensureColumn("users", "access_code", "TEXT");
    this.ensureColumn("users", "theme", "TEXT NOT NULL DEFAULT 'sky'");
    this.ensureColumn("users", "testing_mode", "INTEGER NOT NULL DEFAULT 0");
    this.ensureColumn("devices", "host_code", "TEXT");
    this.db.exec(`
      CREATE UNIQUE INDEX IF NOT EXISTS idx_users_access_code
        ON users(access_code COLLATE NOCASE) WHERE access_code IS NOT NULL;
      CREATE UNIQUE INDEX IF NOT EXISTS idx_devices_host_code
        ON devices(host_code) WHERE host_code IS NOT NULL;
    `);

    const missing = this.db
      .query("SELECT id FROM users WHERE access_code IS NULL OR access_code = ''")
      .all() as { id: string }[];
    for (const row of missing) {
      this.db
        .query("UPDATE users SET access_code = ? WHERE id = ?")
        .run(this.uniqueAccessCode(), row.id);
    }
  }

  private ensureColumn(table: string, column: string, definition: string): void {
    const columns = this.db
      .query(`PRAGMA table_info(${table})`)
      .all() as { name: string }[];
    if (!columns.some((item) => item.name === column)) {
      this.db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
    }
  }

  private uniqueAccessCode(): string {
    for (let attempt = 0; attempt < 20; attempt += 1) {
      const code = makeAccessCode();
      const exists = this.db
        .query("SELECT 1 AS present FROM users WHERE access_code = ? COLLATE NOCASE")
        .get(code);
      if (!exists) return code;
    }
    return `${makeAccessCode()}-${randomBytes(2).toString("hex")}`;
  }

  private uniqueHostCode(): string {
    for (let attempt = 0; attempt < 20; attempt += 1) {
      const code = makeHostCode();
      const exists = this.db
        .query("SELECT 1 AS present FROM devices WHERE host_code = ?")
        .get(code);
      if (!exists) return code;
    }
    return `${makeHostCode()}-${randomBytes(1).toString("hex").toUpperCase()}`;
  }

  private ensureAccessCodeFree(code: string, exceptUserId?: string): void {
    const row = this.db
      .query("SELECT id FROM users WHERE access_code = ? COLLATE NOCASE")
      .get(code) as { id: string } | null;
    if (row && row.id !== exceptUserId) {
      throw new AccountError(409, "access_code_taken", "That access code is already used.");
    }
  }

  private getUserRow(id: string): UserRow | null {
    return (
      (this.db
        .query("SELECT * FROM users WHERE id = ?")
        .get(id) as UserRow | null) ?? null
    );
  }

  private getUserRowByName(username: string): UserRow | null {
    return (
      (this.db
        .query("SELECT * FROM users WHERE username = ? COLLATE NOCASE")
        .get(username.trim()) as UserRow | null) ?? null
    );
  }

  private requireActiveUser(userId: string): UserRow {
    const row = this.getUserRow(userId);
    if (!row || row.disabled) {
      throw new AccountError(401, "unauthorized", "Account is not active.");
    }
    return row;
  }

  private hasOwnerPermissions(row: UserRow): boolean {
    return userHasOwnerPermissions({
      role: row.role,
      username: row.username,
      testingMode: Boolean(row.testing_mode),
    });
  }

  private requireOwner(actorUserId: string): UserRow {
    const row = this.requireActiveUser(actorUserId);
    if (!this.hasOwnerPermissions(row)) {
      throw new AccountError(403, "forbidden", "Only the owner can do this.");
    }
    return row;
  }

  private getDeviceRow(deviceId: string): DeviceRow | null {
    return (
      (this.db
        .query("SELECT * FROM devices WHERE id = ?")
        .get(deviceId) as DeviceRow | null) ?? null
    );
  }

  private requireManagedDevice(actorUserId: string, deviceId: string): DeviceRow {
    const actor = this.requireActiveUser(actorUserId);
    const device = this.getDeviceRow(deviceId);
    if (!device) {
      throw new AccountError(404, "device_not_found", "Device not found.");
    }
    if (!this.hasOwnerPermissions(actor) && device.owner_user_id !== actor.id) {
      throw new AccountError(403, "forbidden", "You cannot manage this device.");
    }
    return device;
  }

  private async createSession(userId: string): Promise<{
    token: string;
    expiresAt: number;
  }> {
    const token = newToken();
    const createdAt = now();
    const expiresAt = createdAt + SESSION_TTL_MS;
    this.db
      .query(
        "INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)",
      )
      .run(sha256(token), userId, createdAt, expiresAt);
    return { token, expiresAt };
  }

  private issueDeviceToken(deviceId: string): string {
    const token = newToken();
    this.db
      .query(
        "UPDATE devices SET token_hash = ?, updated_at = ? WHERE id = ?",
      )
      .run(sha256(token), now(), deviceId);
    return token;
  }

  /* ---------------------------------------------------------------- */
  /*  Accounts                                                         */
  /* ---------------------------------------------------------------- */

  hasOwner(): boolean {
    const row = this.db
      .query("SELECT 1 AS present FROM users WHERE role = 'owner' LIMIT 1")
      .get() as { present: number } | null;
    return Boolean(row);
  }

  async createOwner(input: {
    username: string;
    password: string;
    displayName?: string;
  }): Promise<User> {
    if (this.hasOwner()) {
      throw new AccountError(409, "owner_exists", "The owner account already exists.");
    }
    const username = validateUsername(input.username);
    validatePassword(input.password);
    if (this.getUserRowByName(username)) {
      throw new AccountError(409, "username_taken", "That username is already used.");
    }
    const id = `usr-${randomBytes(8).toString("hex")}`;
    const passwordHash = await Bun.password.hash(input.password);
    const createdAt = now();
    const displayName =
      (input.displayName ?? "").trim().slice(0, 48) || username;
    const accessCode = this.uniqueAccessCode();
    this.db
      .query(
        "INSERT INTO users (id, username, display_name, password_hash, role, disabled, created_at, access_code, theme) VALUES (?, ?, ?, ?, 'owner', 0, ?, ?, 'sky')",
      )
      .run(id, username, displayName, passwordHash, createdAt, accessCode);
    return {
      id,
      username,
      displayName,
      role: "owner",
      disabled: false,
      createdAt,
      accessCode,
      theme: "sky",
      testingMode: false,
    };
  }

  async login(
    username: string,
    password: string,
  ): Promise<{ token: string; expiresAt: number; user: User }> {
    const row = this.getUserRowByName(username);
    if (!row || row.disabled) {
      throw new AccountError(401, "invalid_login", "Wrong username or password.");
    }
    let valid = false;
    try {
      valid = await Bun.password.verify(password, row.password_hash);
    } catch {
      valid = false;
    }
    if (!valid) {
      throw new AccountError(401, "invalid_login", "Wrong username or password.");
    }
    const session = await this.createSession(row.id);
    return { ...session, user: toUser(row) };
  }

  authenticate(token: string): User | null {
    if (typeof token !== "string" || token.length < 16) return null;
    const row = this.db
      .query(
        `SELECT u.* FROM sessions s
         JOIN users u ON u.id = s.user_id
         WHERE s.token_hash = ? AND s.expires_at > ? AND u.disabled = 0`,
      )
      .get(sha256(token), now()) as UserRow | null;
    return row ? toUser(row) : null;
  }

  logout(token: string): void {
    if (typeof token !== "string" || !token) return;
    this.db.query("DELETE FROM sessions WHERE token_hash = ?").run(sha256(token));
  }

  getUser(userId: string): User | null {
    const row = this.getUserRow(userId);
    return row ? toUser(row) : null;
  }

  listUsers(actorUserId: string): User[] {
    this.requireOwner(actorUserId);
    const rows = this.db
      .query("SELECT * FROM users ORDER BY created_at ASC")
      .all() as UserRow[];
    return rows.map(toUser);
  }

  setUserDisabled(
    actorUserId: string,
    targetUserId: string,
    disabled: boolean,
  ): User {
    this.requireOwner(actorUserId);
    if (actorUserId === targetUserId) {
      throw new AccountError(400, "cannot_disable_self", "You cannot disable your own account.");
    }
    const target = this.getUserRow(targetUserId);
    if (!target) {
      throw new AccountError(404, "user_not_found", "User not found.");
    }
    this.db
      .query("UPDATE users SET disabled = ? WHERE id = ?")
      .run(disabled ? 1 : 0, targetUserId);
    if (disabled) {
      this.db.query("DELETE FROM sessions WHERE user_id = ?").run(targetUserId);
    }
    return toUser({ ...target, disabled: disabled ? 1 : 0 });
  }

  createInvite(actorUserId: string): { code: string; expiresAt: number } {
    this.requireOwner(actorUserId);
    const code = newCode();
    const createdAt = now();
    const expiresAt = createdAt + INVITE_TTL_MS;
    this.db
      .query(
        "INSERT INTO invites (code_hash, created_by, created_at, expires_at) VALUES (?, ?, ?, ?)",
      )
      .run(sha256(normalizeCode(code)), actorUserId, createdAt, expiresAt);
    return { code, expiresAt };
  }

  async acceptInvite(input: {
    code: string;
    username: string;
    password: string;
    displayName?: string;
  }): Promise<{ user: User; token: string; expiresAt: number }> {
    const normalized = normalizeCode(input.code);
    const invite = normalized
      ? (this.db
          .query("SELECT * FROM invites WHERE code_hash = ?")
          .get(sha256(normalized)) as {
          code_hash: string;
          expires_at: number;
          used_at: number | null;
        } | null)
      : null;
    if (!invite || invite.used_at || invite.expires_at <= now()) {
      throw new AccountError(
        400,
        "invalid_invite",
        "That invite code is not valid or has expired.",
      );
    }
    const username = validateUsername(input.username);
    validatePassword(input.password);
    if (this.getUserRowByName(username)) {
      throw new AccountError(409, "username_taken", "That username is already used.");
    }
    const id = `usr-${randomBytes(8).toString("hex")}`;
    const passwordHash = await Bun.password.hash(input.password);
    const createdAt = now();
    const displayName =
      (input.displayName ?? "").trim().slice(0, 48) || username;
    const accessCode = this.uniqueAccessCode();
    this.db
      .query(
        "INSERT INTO users (id, username, display_name, password_hash, role, disabled, created_at, access_code, theme) VALUES (?, ?, ?, ?, 'member', 0, ?, ?, 'sky')",
      )
      .run(id, username, displayName, passwordHash, createdAt, accessCode);
    this.db
      .query("UPDATE invites SET used_by = ?, used_at = ? WHERE code_hash = ?")
      .run(id, createdAt, invite.code_hash);
    const session = await this.createSession(id);
    return {
      user: {
        id,
        username,
        displayName,
        role: "member",
        disabled: false,
        createdAt,
        accessCode,
        theme: "sky",
        testingMode: false,
      },
      ...session,
    };
  }

  /* ---------------------------------------------------------------- */
  /*  Personal access codes and themes                                 */
  /* ---------------------------------------------------------------- */

  findUserByAccessCode(input: string): User | null {
    const code = normalizeAccessCode(input);
    if (!code) return null;
    const row = this.db
      .query(
        "SELECT * FROM users WHERE lower(access_code) = ? AND disabled = 0",
      )
      .get(code) as UserRow | null;
    return row ? toUser(row) : null;
  }

  listAllUsers(): User[] {
    const rows = this.db
      .query("SELECT * FROM users ORDER BY created_at ASC")
      .all() as UserRow[];
    return rows.map(toUser);
  }

  async ensureSeedUser(input: {
    username: string;
    displayName: string;
    accessCode: string;
    role?: UserRole;
  }): Promise<User> {
    const existing = this.getUserRowByName(input.username);
    if (existing) return toUser(existing);
    const username = validateUsername(input.username);
    const accessCode = validateAccessCode(input.accessCode);
    this.ensureAccessCodeFree(accessCode);
    const id = `usr-${randomBytes(8).toString("hex")}`;
    const passwordHash = await Bun.password.hash(newToken());
    const createdAt = now();
    const displayName =
      (input.displayName ?? "").trim().slice(0, 48) || username;
    this.db
      .query(
        "INSERT INTO users (id, username, display_name, password_hash, role, disabled, created_at, access_code, theme) VALUES (?, ?, ?, ?, ?, 0, ?, ?, 'sky')",
      )
      .run(
        id,
        username,
        displayName,
        passwordHash,
        input.role ?? "member",
        createdAt,
        accessCode,
      );
    return toUser(this.getUserRow(id)!);
  }

  async createAccessUser(input: {
    username?: string;
    displayName?: string;
    accessCode?: string;
  }): Promise<User> {
    let username = (input.username ?? "").trim();
    if (!username) {
      const base =
        (input.displayName ?? "user")
          .trim()
          .toLowerCase()
          .replace(/[^a-z0-9_.-]/g, "")
          .slice(0, 20) || "user";
      username = `${base}-${randomBytes(2).toString("hex")}`;
    }
    username = validateUsername(username);
    if (this.getUserRowByName(username)) {
      throw new AccountError(409, "username_taken", "That username is already used.");
    }
    const rawCode = (input.accessCode ?? "").trim();
    const accessCode = rawCode ? validateAccessCode(rawCode) : this.uniqueAccessCode();
    this.ensureAccessCodeFree(accessCode);
    const id = `usr-${randomBytes(8).toString("hex")}`;
    const passwordHash = await Bun.password.hash(newToken());
    const createdAt = now();
    const displayName =
      (input.displayName ?? "").trim().slice(0, 48) || username;
    this.db
      .query(
        "INSERT INTO users (id, username, display_name, password_hash, role, disabled, created_at, access_code, theme) VALUES (?, ?, ?, ?, 'member', 0, ?, ?, 'sky')",
      )
      .run(id, username, displayName, passwordHash, createdAt, accessCode);
    return toUser(this.getUserRow(id)!);
  }

  deleteAccessUser(targetUserId: string): User {
    const target = this.getUserRow(targetUserId);
    if (!target) {
      throw new AccountError(404, "user_not_found", "User not found.");
    }
    if (target.role === "owner") {
      throw new AccountError(
        400,
        "cannot_delete_owner",
        "The owner account cannot be deleted.",
      );
    }
    const removeShares = this.db.prepare(
      `DELETE FROM device_shares
       WHERE user_id = ?
          OR device_id IN (SELECT id FROM devices WHERE owner_user_id = ?)`,
    );
    const detachDevices = this.db.prepare(
      `UPDATE devices
       SET owner_user_id = NULL, paired_at = NULL, updated_at = ?
       WHERE owner_user_id = ?`,
    );
    const clearInviteUses = this.db.prepare(
      "UPDATE invites SET used_by = NULL WHERE used_by = ?",
    );
    const removeSessions = this.db.prepare(
      "DELETE FROM sessions WHERE user_id = ?",
    );
    const removeUser = this.db.prepare("DELETE FROM users WHERE id = ?");
    this.db.transaction(() => {
      removeShares.run(targetUserId, targetUserId);
      detachDevices.run(now(), targetUserId);
      clearInviteUses.run(targetUserId);
      removeSessions.run(targetUserId);
      removeUser.run(targetUserId);
    })();
    return toUser(target);
  }

  setAccessCode(targetUserId: string, input: string): User {
    const target = this.getUserRow(targetUserId);
    if (!target) {
      throw new AccountError(404, "user_not_found", "User not found.");
    }
    const accessCode = validateAccessCode(input);
    this.ensureAccessCodeFree(accessCode, targetUserId);
    this.db
      .query("UPDATE users SET access_code = ? WHERE id = ?")
      .run(accessCode, targetUserId);
    return toUser({ ...target, access_code: accessCode });
  }

  changeOwnAccessCode(userId: string, input: string): User {
    this.requireActiveUser(userId);
    return this.setAccessCode(userId, input);
  }

  setUserTheme(userId: string, theme: unknown): User {
    const row = this.requireActiveUser(userId);
    if (!isThemeId(theme)) {
      throw new AccountError(400, "invalid_theme", "That theme is not available.");
    }
    this.db.query("UPDATE users SET theme = ? WHERE id = ?").run(theme, userId);
    return toUser({ ...row, theme });
  }

  setTestingMode(userId: string, enabled: boolean): User {
    const row = this.requireActiveUser(userId);
    if (!isTestingAccountName(row.username)) {
      throw new AccountError(
        403,
        "forbidden",
        "Testing mode is only available on the testing account.",
      );
    }
    this.db
      .query("UPDATE users SET testing_mode = ? WHERE id = ?")
      .run(enabled ? 1 : 0, userId);
    return toUser({
      ...row,
      theme: row.theme ?? "sky",
      testing_mode: enabled ? 1 : 0,
    });
  }

  /* ---------------------------------------------------------------- */
  /*  Host pairing codes                                               */
  /* ---------------------------------------------------------------- */

  ensureHostCode(deviceId: string): string {
    const row = this.getDeviceRow(deviceId);
    if (!row) {
      throw new AccountError(404, "device_not_found", "Device not found.");
    }
    if (row.host_code) return row.host_code;
    const code = this.uniqueHostCode();
    this.db
      .query("UPDATE devices SET host_code = ?, updated_at = ? WHERE id = ?")
      .run(code, now(), deviceId);
    return code;
  }

  rotateHostCode(deviceId: string): string {
    const row = this.getDeviceRow(deviceId);
    if (!row) {
      throw new AccountError(404, "device_not_found", "Device not found.");
    }
    const code = this.uniqueHostCode();
    const timestamp = now();
    this.db
      .query("UPDATE devices SET host_code = ?, updated_at = ? WHERE id = ?")
      .run(code, timestamp, deviceId);
    this.db
      .query(
        "UPDATE device_shares SET revoked_at = ? WHERE device_id = ? AND revoked_at IS NULL",
      )
      .run(timestamp, deviceId);
    this.db
      .query("DELETE FROM owner_devices WHERE device_id = ?")
      .run(deviceId);
    return code;
  }

  getHostCode(deviceId: string): string | null {
    return this.getDeviceRow(deviceId)?.host_code ?? null;
  }

  private requireDeviceByHostCode(codeInput: string): DeviceRow {
    const code = normalizeHostCode(codeInput);
    if (!code) {
      throw new AccountError(400, "invalid_pairing_code", "Enter a pairing code.");
    }
    const row = this.db
      .query("SELECT * FROM devices WHERE host_code = ?")
      .get(code) as DeviceRow | null;
    if (!row) {
      throw new AccountError(
        400,
        "invalid_pairing_code",
        "That pairing code is not valid. Check the code on the host PC.",
      );
    }
    return row;
  }

  redeemHostCode(codeInput: string, userId: string): DeviceRecord {
    this.requireActiveUser(userId);
    const row = this.requireDeviceByHostCode(codeInput);
    const timestamp = now();
    this.db
      .query(
        `INSERT INTO device_shares (device_id, user_id, permission, created_at, revoked_at)
         VALUES (?, ?, 'control', ?, NULL)
         ON CONFLICT(device_id, user_id) DO UPDATE SET
           permission = 'control',
           revoked_at = NULL`,
      )
      .run(row.id, userId, timestamp);
    return toDevice(row);
  }

  redeemHostCodeForOwner(codeInput: string): DeviceRecord {
    const row = this.requireDeviceByHostCode(codeInput);
    this.db
      .query(
        `INSERT INTO owner_devices (device_id, paired_at) VALUES (?, ?)
         ON CONFLICT(device_id) DO UPDATE SET paired_at = excluded.paired_at`,
      )
      .run(row.id, now());
    return toDevice(row);
  }

  /* ---------------------------------------------------------------- */
  /*  Devices, pairing, and access                                     */
  /* ---------------------------------------------------------------- */

  registerDevice(input: {
    deviceId: string;
    info: DeviceInfo;
    deviceToken?: string;
  }): {
    device: DeviceRecord;
    pairingCode?: string;
    issuedToken?: string;
  } {
    const deviceId = input.deviceId.trim();
    if (!DEVICE_ID_RE.test(deviceId)) {
      throw new AccountError(400, "invalid_device", "Invalid device id.");
    }
    const infoJson = JSON.stringify(input.info ?? {});

    if (input.deviceToken) {
      const row = this.db
        .query("SELECT * FROM devices WHERE token_hash = ?")
        .get(sha256(input.deviceToken)) as DeviceRow | null;
      if (!row || row.id !== deviceId) {
        throw new AccountError(
          401,
          "invalid_device_token",
          "Device token was not accepted.",
        );
      }
      this.db
        .query("UPDATE devices SET info_json = ?, updated_at = ? WHERE id = ?")
        .run(infoJson, now(), deviceId);
      return { device: toDevice({ ...row, info_json: infoJson }) };
    }

    let row = this.getDeviceRow(deviceId);
    if (!row) {
      const createdAt = now();
      this.db
        .query(
          "INSERT INTO devices (id, info_json, created_at, updated_at) VALUES (?, ?, ?, ?)",
        )
        .run(deviceId, infoJson, createdAt, createdAt);
      row = this.getDeviceRow(deviceId);
    } else {
      this.db
        .query("UPDATE devices SET info_json = ?, updated_at = ? WHERE id = ?")
        .run(infoJson, now(), deviceId);
      row = this.getDeviceRow(deviceId);
    }
    if (!row) {
      throw new AccountError(500, "device_error", "Could not save device.");
    }

    if (row.owner_user_id) {
      let issuedToken: string | undefined;
      if (!row.token_hash) {
        issuedToken = this.issueDeviceToken(deviceId);
      }
      const refreshed = this.getDeviceRow(deviceId) ?? row;
      return {
        device: toDevice(refreshed),
        ...(issuedToken ? { issuedToken } : {}),
      };
    }

    if (
      row.pairing_code_hash &&
      row.pairing_expires_at &&
      row.pairing_expires_at > now()
    ) {
      return { device: toDevice(row) };
    }

    const code = newCode();
    const expiresAt = now() + PAIRING_TTL_MS;
    this.db
      .query(
        "UPDATE devices SET pairing_code_hash = ?, pairing_expires_at = ?, updated_at = ? WHERE id = ?",
      )
      .run(sha256(normalizeCode(code)), expiresAt, now(), deviceId);
    return {
      device: toDevice(this.getDeviceRow(deviceId) ?? row),
      pairingCode: code,
    };
  }

  createPairingCode(deviceId: string): { code: string; expiresAt: number } {
    const row = this.getDeviceRow(deviceId);
    if (!row) {
      throw new AccountError(404, "device_not_found", "Device not found.");
    }
    if (row.owner_user_id) {
      throw new AccountError(409, "already_paired", "This PC is already paired.");
    }
    const code = newCode();
    const expiresAt = now() + PAIRING_TTL_MS;
    this.db
      .query(
        "UPDATE devices SET pairing_code_hash = ?, pairing_expires_at = ?, updated_at = ? WHERE id = ?",
      )
      .run(sha256(normalizeCode(code)), expiresAt, now(), deviceId);
    return { code, expiresAt };
  }

  claimPairingCode(
    codeInput: string,
    userId: string,
  ): { device: DeviceRecord; token: string } {
    this.requireActiveUser(userId);
    const normalized = normalizeCode(codeInput);
    if (!normalized) {
      throw new AccountError(400, "invalid_pairing_code", "Enter a pairing code.");
    }
    const row = this.db
      .query("SELECT * FROM devices WHERE pairing_code_hash = ?")
      .get(sha256(normalized)) as DeviceRow | null;
    if (
      !row ||
      row.owner_user_id ||
      !row.pairing_expires_at ||
      row.pairing_expires_at <= now()
    ) {
      throw new AccountError(
        400,
        "invalid_pairing_code",
        "That pairing code is not valid or has expired.",
      );
    }
    const token = newToken();
    const timestamp = now();
    this.db
      .query(
        `UPDATE devices
         SET owner_user_id = ?, token_hash = ?, paired_at = ?,
             pairing_code_hash = NULL, pairing_expires_at = NULL, updated_at = ?
         WHERE id = ?`,
      )
      .run(userId, sha256(token), timestamp, timestamp, row.id);
    return {
      device: toDevice({
        ...row,
        owner_user_id: userId,
        pairing_code_hash: null,
        pairing_expires_at: null,
        paired_at: timestamp,
      }),
      token,
    };
  }

  getDevice(deviceId: string): DeviceRecord | null {
    const row = this.getDeviceRow(deviceId);
    return row ? toDevice(row) : null;
  }

  getDeviceByToken(token: string): DeviceRecord | null {
    if (!token) return null;
    const row = this.db
      .query("SELECT * FROM devices WHERE token_hash = ?")
      .get(sha256(token)) as DeviceRow | null;
    return row ? toDevice(row) : null;
  }

  getDeviceAccess(
    userId: string,
    deviceId: string,
  ): "owner" | Permission | null {
    const user = this.getUserRow(userId);
    if (!user || user.disabled) return null;
    const device = this.getDeviceRow(deviceId);
    if (!device) return null;
    if (this.hasOwnerPermissions(user)) return "owner";
    if (device.owner_user_id === userId) return "owner";
    const share = this.db
      .query(
        `SELECT permission FROM device_shares
         WHERE device_id = ? AND user_id = ? AND revoked_at IS NULL`,
      )
      .get(deviceId, userId) as { permission: Permission } | null;
    return share ? share.permission : null;
  }

  listDevicesForUser(userId: string): DeviceListItem[] {
    const user = this.getUserRow(userId);
    if (!user || user.disabled) return [];
    if (this.hasOwnerPermissions(user)) {
      const allRows = this.db
        .query(
          `SELECT d.*, owner.username AS owner_username, 'owner' AS permission
           FROM devices d
           LEFT JOIN users owner ON owner.id = d.owner_user_id
           WHERE d.owner_user_id IS NOT NULL
              OR EXISTS (SELECT 1 FROM owner_devices o WHERE o.device_id = d.id)
              OR EXISTS (
                SELECT 1 FROM device_shares s
                WHERE s.device_id = d.id AND s.revoked_at IS NULL
              )
           ORDER BY d.created_at ASC`,
        )
        .all() as (DeviceRow & {
        owner_username: string | null;
        permission: "owner";
      })[];
      return allRows.map((row) => ({
        id: row.id,
        ownerUserId: row.owner_user_id,
        ownerUsername: row.owner_username,
        permission: row.permission,
        info: toDevice(row).info,
        pairedAt: row.paired_at,
      }));
    }
    const rows = this.db
      .query(
        `SELECT d.*, owner.username AS owner_username,
                CASE WHEN d.owner_user_id = ? THEN 'owner' ELSE s.permission END AS permission
         FROM devices d
         LEFT JOIN users owner ON owner.id = d.owner_user_id
         LEFT JOIN device_shares s
           ON s.device_id = d.id AND s.user_id = ? AND s.revoked_at IS NULL
         WHERE d.owner_user_id = ?
            OR (s.user_id IS NOT NULL AND s.revoked_at IS NULL)
         ORDER BY d.created_at ASC`,
      )
      .all(userId, userId, userId) as (DeviceRow & {
      owner_username: string | null;
      permission: "owner" | Permission;
    })[];
    return rows.map((row) => ({
      id: row.id,
      ownerUserId: row.owner_user_id,
      ownerUsername: row.owner_username,
      permission: row.permission,
      info: toDevice(row).info,
      pairedAt: row.paired_at,
    }));
  }

  listAccessCodesForDevice(deviceId: string): string[] {
    const device = this.getDeviceRow(deviceId);
    if (!device) return [];
    const visibleToOwners = Boolean(
      device.owner_user_id ||
        this.db
          .query("SELECT 1 AS present FROM owner_devices WHERE device_id = ?")
          .get(deviceId) ||
        this.db
          .query(
            "SELECT 1 AS present FROM device_shares WHERE device_id = ? AND revoked_at IS NULL",
          )
          .get(deviceId),
    );
    const rows = this.db
      .query("SELECT * FROM users ORDER BY created_at ASC")
      .all() as UserRow[];
    const codes: string[] = [];
    for (const row of rows) {
      if (row.disabled || !row.access_code) continue;
      let allowed = false;
      if (this.hasOwnerPermissions(row)) {
        allowed = visibleToOwners;
      } else if (device.owner_user_id && device.owner_user_id === row.id) {
        allowed = true;
      } else {
        allowed = Boolean(
          this.db
            .query(
              `SELECT 1 AS present FROM device_shares
               WHERE device_id = ? AND user_id = ? AND revoked_at IS NULL`,
            )
            .get(deviceId, row.id),
        );
      }
      if (allowed) codes.push(row.access_code);
    }
    return codes;
  }

  listOwnerDevices(): DeviceListItem[] {
    const rows = this.db
      .query(
        `SELECT d.*, NULL AS owner_username, 'owner' AS permission
         FROM devices d
         JOIN owner_devices o ON o.device_id = d.id
         ORDER BY o.paired_at ASC`,
      )
      .all() as (DeviceRow & {
      owner_username: string | null;
      permission: "owner";
    })[];
    return rows.map((row) => ({
      id: row.id,
      ownerUserId: row.owner_user_id,
      ownerUsername: row.owner_username,
      permission: row.permission,
      info: toDevice(row).info,
      pairedAt: row.paired_at,
    }));
  }

  shareDevice(
    actorUserId: string,
    deviceId: string,
    target: { userId?: string; username?: string },
    permission: Permission = "control",
  ): DeviceShare {
    this.requireManagedDevice(actorUserId, deviceId);
    if (permission !== "control" && permission !== "view") {
      throw new AccountError(400, "invalid_permission", "Invalid permission.");
    }
    const targetRow =
      (target.userId ? this.getUserRow(target.userId) : null) ??
      (target.username ? this.getUserRowByName(target.username) : null);
    if (!targetRow) {
      throw new AccountError(404, "user_not_found", "User not found.");
    }
    if (targetRow.disabled) {
      throw new AccountError(409, "user_disabled", "That account is disabled.");
    }
    if (targetRow.id === actorUserId) {
      throw new AccountError(400, "self_share", "You already have access.");
    }
    const timestamp = now();
    this.db
      .query(
        `INSERT INTO device_shares (device_id, user_id, permission, created_at, revoked_at)
         VALUES (?, ?, ?, ?, NULL)
         ON CONFLICT(device_id, user_id) DO UPDATE SET
           permission = excluded.permission,
           revoked_at = NULL`,
      )
      .run(deviceId, targetRow.id, permission, timestamp);
    return {
      deviceId,
      userId: targetRow.id,
      username: targetRow.username,
      displayName: targetRow.display_name,
      permission,
      createdAt: timestamp,
    };
  }

  listDeviceShares(actorUserId: string, deviceId: string): DeviceShare[] {
    this.requireManagedDevice(actorUserId, deviceId);
    const rows = this.db
      .query(
        `SELECT s.*, u.username, u.display_name
         FROM device_shares s
         JOIN users u ON u.id = s.user_id
         WHERE s.device_id = ? AND s.revoked_at IS NULL
         ORDER BY s.created_at ASC`,
      )
      .all(deviceId) as ShareRow[];
    return rows.map((row) => ({
      deviceId: row.device_id,
      userId: row.user_id,
      username: row.username ?? "",
      displayName: row.display_name ?? "",
      permission: row.permission,
      createdAt: row.created_at,
    }));
  }

  setSharePermission(
    actorUserId: string,
    deviceId: string,
    targetUserId: string,
    permission: Permission,
  ): void {
    this.requireManagedDevice(actorUserId, deviceId);
    if (permission !== "control" && permission !== "view") {
      throw new AccountError(400, "invalid_permission", "Invalid permission.");
    }
    this.db
      .query(
        `UPDATE device_shares SET permission = ?
         WHERE device_id = ? AND user_id = ? AND revoked_at IS NULL`,
      )
      .run(permission, deviceId, targetUserId);
  }

  revokeShare(
    actorUserId: string,
    deviceId: string,
    targetUserId: string,
  ): boolean {
    this.requireManagedDevice(actorUserId, deviceId);
    const result = this.db
      .query(
        `UPDATE device_shares SET revoked_at = ?
         WHERE device_id = ? AND user_id = ? AND revoked_at IS NULL`,
      )
      .run(now(), deviceId, targetUserId);
    return result.changes > 0;
  }
}
