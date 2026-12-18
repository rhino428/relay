import { beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AccountError, AccountsStore } from "./accounts";

let store: AccountsStore;

beforeEach(() => {
  store = new AccountsStore(":memory:");
});

async function ownerId(): Promise<string> {
  const owner = await store.createOwner({
    username: "owner",
    password: "strong-password",
    displayName: "Owner",
  });
  return owner.id;
}

async function memberId(invite: string, username = "friend"): Promise<string> {
  const result = await store.acceptInvite({
    code: invite,
    username,
    password: "friend-password",
  });
  return result.user.id;
}

describe("accounts", () => {
  test("creates one owner and logs in", async () => {
    const owner = await store.createOwner({
      username: "owner",
      password: "strong-password",
    });
    expect(owner.role).toBe("owner");
    await expect(
      store.createOwner({ username: "other", password: "another-password" }),
    ).rejects.toMatchObject({ code: "owner_exists" });

    await expect(store.login("owner", "wrong-password")).rejects.toMatchObject({
      code: "invalid_login",
    });
    const login = await store.login("owner", "strong-password");
    expect(store.authenticate(login.token)?.id).toBe(owner.id);
    store.logout(login.token);
    expect(store.authenticate(login.token)).toBeNull();
  });

  test("owner invites a trusted account and can disable it", async () => {
    const owner = await ownerId();
    const invite = store.createInvite(owner);
    const friend = await memberId(invite.code);
    const friendLogin = await store.login("friend", "friend-password");
    expect(friendLogin.user.role).toBe("member");

    await expect(
      store.acceptInvite({
        code: invite.code,
        username: "second",
        password: "second-password",
      }),
    ).rejects.toMatchObject({ code: "invalid_invite" });

    const users = store.listUsers(owner);
    expect(users.map((user) => user.username)).toEqual(["owner", "friend"]);

    const disabled = store.setUserDisabled(owner, friend, true);
    expect(disabled.disabled).toBe(true);
    expect(store.authenticate(friendLogin.token)).toBeNull();
    await expect(
      store.login("friend", "friend-password"),
    ).rejects.toMatchObject({ code: "invalid_login" });
  });
});

describe("device pairing and sharing", () => {
  test("pairs a PC with a one-time code and issues a device token", async () => {
    const owner = await ownerId();
    const first = store.registerDevice({
      deviceId: "pc-home-123",
      info: { name: "Home PC" },
    });
    expect(first.pairingCode).toMatch(/^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    expect(first.device.ownerUserId).toBeNull();

    const claim = store.claimPairingCode(first.pairingCode ?? "", owner);
    expect(claim.device.ownerUserId).toBe(owner);
    expect(claim.token.length).toBeGreaterThan(20);
    expect(store.getDevice("pc-home-123")?.ownerUserId).toBe(owner);

    expect(() => store.claimPairingCode(first.pairingCode ?? "", owner)).toThrow(
      AccountError,
    );

    const reconnect = store.registerDevice({
      deviceId: "pc-home-123",
      info: { name: "Home PC 2" },
      deviceToken: claim.token,
    });
    expect(reconnect.device.info.name).toBe("Home PC 2");
    expect(() =>
      store.registerDevice({
        deviceId: "pc-other-123",
        info: {},
        deviceToken: claim.token,
      }),
    ).toThrow(AccountError);
  });

  test("shares full control with a trusted account and revokes it", async () => {
    const owner = await ownerId();
    const friend = await memberId(store.createInvite(owner).code);
    const code = store.registerDevice({ deviceId: "pc-home-123", info: {} })
      .pairingCode;
    store.claimPairingCode(code ?? "", owner);

    const share = store.shareDevice(owner, "pc-home-123", { username: "friend" });
    expect(share.permission).toBe("control");
    expect(store.getDeviceAccess(friend, "pc-home-123")).toBe("control");
    expect(store.listDevicesForUser(friend).map((device) => device.id)).toEqual([
      "pc-home-123",
    ]);
    expect(store.listDeviceShares(owner, "pc-home-123")).toHaveLength(1);

    expect(store.revokeShare(owner, "pc-home-123", friend)).toBe(true);
    expect(store.getDeviceAccess(friend, "pc-home-123")).toBeNull();
    expect(store.listDevicesForUser(friend)).toEqual([]);
    expect(store.listDeviceShares(owner, "pc-home-123")).toEqual([]);
    expect(store.revokeShare(owner, "pc-home-123", friend)).toBe(false);
  });

  test("a member cannot manage devices owned by someone else", async () => {
    const owner = await ownerId();
    const friend = await memberId(store.createInvite(owner).code);
    const code = store.registerDevice({ deviceId: "pc-home-123", info: {} })
      .pairingCode;
    store.claimPairingCode(code ?? "", owner);

    expect(() =>
      store.shareDevice(friend, "pc-home-123", { username: "owner" }),
    ).toThrow(AccountError);
    expect(() => store.revokeShare(friend, "pc-home-123", owner)).toThrow(
      AccountError,
    );
  });
});

describe("personal access codes and themes", () => {
  test("seeds Theo with theo123 and finds codes without case sensitivity", async () => {
    const theo = await store.ensureSeedUser({
      username: "theo",
      displayName: "Theo",
      accessCode: "theo123",
    });
    expect(theo.accessCode).toBe("theo123");
    expect(store.findUserByAccessCode("theo123")?.id).toBe(theo.id);
    expect(store.findUserByAccessCode("THEO123")?.id).toBe(theo.id);
    expect(store.findUserByAccessCode("wrongcode")).toBeNull();

    // Seeding again does not reset a code that was changed later.
    store.setAccessCode(theo.id, "new-code-1");
    const again = await store.ensureSeedUser({
      username: "theo",
      displayName: "Theo",
      accessCode: "theo123",
    });
    expect(again.accessCode).toBe("new-code-1");
    expect(store.findUserByAccessCode("theo123")).toBeNull();
    expect(store.findUserByAccessCode("new-code-1")?.id).toBe(theo.id);
  });

  test("accepts a single-character $ access code", async () => {
    const gage = await store.createAccessUser({
      displayName: "Gage",
      username: "gage",
      accessCode: "$",
    });
    expect(gage.accessCode).toBe("$");
    expect(store.findUserByAccessCode("$")?.id).toBe(gage.id);
    expect(store.findUserByAccessCode(" $ ")?.id).toBe(gage.id);
    expect(() => store.changeOwnAccessCode(gage.id, "bad code")).toThrow(
      AccountError,
    );
    expect(store.changeOwnAccessCode(gage.id, "$").accessCode).toBe("$");
  });

  test("creates users, changes codes, and saves a theme per user", async () => {
    const theo = await store.ensureSeedUser({
      username: "theo",
      displayName: "Theo",
      accessCode: "theo123",
    });
    const bob = await store.createAccessUser({
      displayName: "Bob",
      username: "bob",
      accessCode: "bob12345",
    });
    expect(store.findUserByAccessCode("bob12345")?.id).toBe(bob.id);
    expect(store.listAllUsers().map((user) => user.username)).toEqual([
      "theo",
      "bob",
    ]);

    await expect(
      store.createAccessUser({ displayName: "Copy", accessCode: "bob12345" }),
    ).rejects.toMatchObject({ code: "access_code_taken" });
    expect(() => store.changeOwnAccessCode(bob.id, "bad code")).toThrow(AccountError);

    const changed = store.changeOwnAccessCode(bob.id, "bob-new-1");
    expect(changed.accessCode).toBe("bob-new-1");
    expect(store.findUserByAccessCode("bob12345")).toBeNull();
    expect(store.findUserByAccessCode("bob-new-1")?.id).toBe(bob.id);

    expect(() => store.setUserTheme(theo.id, "neon")).toThrow(AccountError);
    const themed = store.setUserTheme(theo.id, "midnight");
    expect(themed.theme).toBe("midnight");
    expect(store.getUser(theo.id)?.theme).toBe("midnight");
    expect(store.getUser(bob.id)?.theme).toBe("sky");
    for (const theme of ["ocean", "rose", "grape", "sand"] as const) {
      expect(store.setUserTheme(bob.id, theme).theme).toBe(theme);
    }
  });

  test("deletes a user, signs them out, and removes their access", async () => {
    const owner = await ownerId();
    const invite = store.createInvite(owner);
    const joined = await store.acceptInvite({
      code: invite.code,
      username: "friend",
      password: "friend-password",
    });
    expect(store.authenticate(joined.token)?.id).toBe(joined.user.id);

    const bob = await store.createAccessUser({
      displayName: "Bob",
      username: "bob",
      accessCode: "bob12345",
    });
    store.registerDevice({ deviceId: "pc-bob-own123", info: {} });
    const pairing = store.createPairingCode("pc-bob-own123");
    const claimed = store.claimPairingCode(pairing.code, bob.id);
    expect(store.getDevice("pc-bob-own123")?.ownerUserId).toBe(bob.id);
    store.shareDevice(bob.id, "pc-bob-own123", { userId: joined.user.id });
    expect(store.getDeviceAccess(joined.user.id, "pc-bob-own123")).toBe(
      "control",
    );

    store.registerDevice({ deviceId: "pc-shared-123", info: {} });
    store.redeemHostCode(store.ensureHostCode("pc-shared-123"), bob.id);
    expect(store.getDeviceAccess(bob.id, "pc-shared-123")).toBe("control");

    const deleted = store.deleteAccessUser(bob.id);
    expect(deleted.id).toBe(bob.id);
    expect(store.findUserByAccessCode("bob12345")).toBeNull();
    expect(store.listAllUsers().some((user) => user.id === bob.id)).toBe(false);
    expect(store.getDeviceAccess(bob.id, "pc-shared-123")).toBeNull();
    expect(store.getDeviceAccess(joined.user.id, "pc-bob-own123")).toBeNull();
    expect(store.getDevice("pc-bob-own123")?.ownerUserId).toBeNull();
    expect(store.getDevice("pc-bob-own123")?.pairedAt).toBeNull();
    expect(store.getDevice("pc-shared-123")).not.toBeNull();

    // The host PC keeps its device token and stays registered after the user
    // who paired it loses access.
    const reconnect = store.registerDevice({
      deviceId: "pc-bob-own123",
      info: {},
      deviceToken: claimed.token,
    });
    expect(reconnect.device.ownerUserId).toBeNull();

    const signedOut = store.deleteAccessUser(joined.user.id);
    expect(signedOut.id).toBe(joined.user.id);
    expect(store.authenticate(joined.token)).toBeNull();
    expect(store.listAllUsers().map((user) => user.username)).toEqual(["owner"]);

    expect(() => store.deleteAccessUser("usr-missing")).toThrow(AccountError);
    expect(() => store.deleteAccessUser(owner)).toThrow(AccountError);
  });
});

describe("testing account mode", () => {
  test("only the testing account can turn temporary owner permissions on and off", async () => {
    const owner = await ownerId();
    const testing = await store.createAccessUser({
      displayName: "Test",
      username: "testeraccount",
      accessCode: "test-code-1",
    });
    const friend = await store.createAccessUser({
      displayName: "Friend",
      username: "friend-1",
      accessCode: "friend-code-1",
    });

    store.registerDevice({ deviceId: "pc-owner-123", info: { name: "Owner PC" } });
    store.redeemHostCode(store.ensureHostCode("pc-owner-123"), owner);
    store.registerDevice({ deviceId: "pc-master-123", info: { name: "Master PC" } });
    store.redeemHostCodeForOwner(store.ensureHostCode("pc-master-123"));
    store.registerDevice({ deviceId: "pc-free-1234", info: { name: "Free PC" } });

    expect(testing.role).toBe("member");
    expect(testing.testingMode).toBe(false);
    expect(() => store.listUsers(testing.id)).toThrow(AccountError);
    expect(store.getDeviceAccess(testing.id, "pc-owner-123")).toBeNull();
    expect(store.listDevicesForUser(testing.id)).toEqual([]);
    expect(() => store.setTestingMode(friend.id, true)).toThrow(AccountError);

    const enabled = store.setTestingMode(testing.id, true);
    expect(enabled.role).toBe("member");
    expect(enabled.testingMode).toBe(true);
    expect(store.listUsers(testing.id).map((user) => user.username)).toEqual([
      "owner",
      "testeraccount",
      "friend-1",
    ]);
    expect(store.getDeviceAccess(testing.id, "pc-owner-123")).toBe("owner");
    expect(store.getDeviceAccess(testing.id, "pc-master-123")).toBe("owner");
    expect(
      store.listDevicesForUser(testing.id).map((device) => device.id),
    ).toEqual(["pc-owner-123", "pc-master-123"]);
    expect(
      store.shareDevice(testing.id, "pc-owner-123", { username: "friend-1" })
        .permission,
    ).toBe("control");

    const disabled = store.setTestingMode(testing.id, false);
    expect(disabled.role).toBe("member");
    expect(disabled.testingMode).toBe(false);
    expect(() => store.listUsers(testing.id)).toThrow(AccountError);
    expect(store.getDeviceAccess(testing.id, "pc-owner-123")).toBeNull();
    expect(store.listDevicesForUser(testing.id)).toEqual([]);
    expect(() => store.listDeviceShares(testing.id, "pc-owner-123")).toThrow(
      AccountError,
    );
  });
});

describe("access usernames", () => {
  test("allows short and very long usernames with the allowed characters", async () => {
    const short = await store.createAccessUser({
      displayName: "JJ",
      username: "jj",
    });
    expect(short.username).toBe("jj");

    const one = await store.createAccessUser({
      displayName: "One",
      username: "J",
    });
    expect(one.username).toBe("J");

    const longName = `${"a".repeat(200)}.dots-dashes_underscores`;
    const long = await store.createAccessUser({
      displayName: "Long Name",
      username: longName,
    });
    expect(long.username).toBe(longName);

    const generated = await store.createAccessUser({ displayName: "Auto Name" });
    expect(generated.username.length).toBeGreaterThan(0);

    for (const bad of ["has space", "bad!", "caf\u00e9"]) {
      await expect(
        store.createAccessUser({ displayName: "Bad", username: bad }),
      ).rejects.toMatchObject({
        code: "invalid_username",
        message:
          "Username can only use letters, numbers, dots, dashes, and underscores.",
      });
    }
  });
});

describe("host pairing codes", () => {
  test("a host code pairs a user and a new code revokes old pairings", async () => {
    const theo = await store.ensureSeedUser({
      username: "theo",
      displayName: "Theo",
      accessCode: "theo123",
    });
    const bob = await store.createAccessUser({
      displayName: "Bob",
      accessCode: "bob12345",
    });
    store.registerDevice({ deviceId: "pc-fin-123", info: { name: "fin" } });
    const first = store.ensureHostCode("pc-fin-123");
    expect(first).toMatch(/^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    expect(store.ensureHostCode("pc-fin-123")).toBe(first);

    const paired = store.redeemHostCode(first, bob.id);
    expect(paired.id).toBe("pc-fin-123");
    expect(store.getDeviceAccess(bob.id, "pc-fin-123")).toBe("control");
    expect(store.listDevicesForUser(bob.id).map((item) => item.id)).toEqual([
      "pc-fin-123",
    ]);
    expect(store.getDeviceAccess(theo.id, "pc-fin-123")).toBeNull();

    expect(() => store.redeemHostCode("ZZZZ-9999", bob.id)).toThrow(
      AccountError,
    );

    const rotated = store.rotateHostCode("pc-fin-123");
    expect(rotated).not.toBe(first);
    expect(store.getDeviceAccess(bob.id, "pc-fin-123")).toBeNull();
    expect(() => store.redeemHostCode(first, bob.id)).toThrow(AccountError);
    expect(store.redeemHostCode(rotated, theo.id).id).toBe("pc-fin-123");
    expect(store.getDeviceAccess(theo.id, "pc-fin-123")).toBe("control");
  });

  test("the relay owner can pair a PC and the pairing is cleared by a new host code", async () => {
    store.registerDevice({ deviceId: "pc-friend-123", info: { name: "Gage PC" } });
    const code = store.ensureHostCode("pc-friend-123");
    expect(store.redeemHostCodeForOwner(code).id).toBe("pc-friend-123");
    expect(store.listOwnerDevices().map((item) => item.id)).toEqual([
      "pc-friend-123",
    ]);
    expect(store.listOwnerDevices()[0]?.permission).toBe("owner");
    expect(() => store.redeemHostCodeForOwner("ZZZZ-9999")).toThrow(
      AccountError,
    );
    const rotated = store.rotateHostCode("pc-friend-123");
    expect(rotated).not.toBe(code);
    expect(store.listOwnerDevices()).toEqual([]);
    expect(store.redeemHostCodeForOwner(rotated).id).toBe("pc-friend-123");
  });

  test("a paired PC is remembered for that personal access code after a restart", async () => {
    const dir = mkdtempSync(join(tmpdir(), "relay-pair-remember-"));
    const dbPath = join(dir, "relay.sqlite");
    let first: AccountsStore | null = null;
    let second: AccountsStore | null = null;
    try {
      first = new AccountsStore(dbPath);
      const theo = await first.ensureSeedUser({
        username: "theo",
        displayName: "Theo",
        accessCode: "theo123",
      });
      const bob = await first.createAccessUser({
        displayName: "Bob",
        accessCode: "bob12345",
      });
      first.registerDevice({ deviceId: "pc-fin-remember", info: { name: "fin" } });
      const code = first.ensureHostCode("pc-fin-remember");
      first.redeemHostCode(code, bob.id);
      first.close();
      first = null;

      // Reopen the database to simulate a server restart or a new browser.
      second = new AccountsStore(dbPath);
      const bobAgain = second.findUserByAccessCode("bob12345");
      expect(bobAgain?.id).toBe(bob.id);
      expect(second.listDevicesForUser(bobAgain!.id).map((item) => item.id)).toEqual([
        "pc-fin-remember",
      ]);
      // Another person's access code must not see Bob's paired PC.
      const theoAgain = second.findUserByAccessCode("theo123");
      expect(second.listDevicesForUser(theoAgain!.id)).toEqual([]);
    } finally {
      first?.close();
      second?.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("Chromebook discovery topics", () => {
  test("lists the access codes of users who can see a device", async () => {
    const owner = await ownerId();
    const ownerCode = store.getUser(owner)?.accessCode ?? "";
    const bob = await store.createAccessUser({
      displayName: "Bob",
      accessCode: "bob12345",
    });
    const cara = await store.createAccessUser({
      displayName: "Cara",
      accessCode: "cara12345",
    });
    store.registerDevice({ deviceId: "pc-ntfy-123", info: { name: "PC" } });
    expect(store.listAccessCodesForDevice("pc-ntfy-123")).toEqual([]);
    expect(store.listAccessCodesForDevice("pc-missing-123")).toEqual([]);

    const hostCode = store.ensureHostCode("pc-ntfy-123");
    store.redeemHostCode(hostCode, bob.id);
    expect(
      new Set(store.listAccessCodesForDevice("pc-ntfy-123")),
    ).toEqual(new Set([bob.accessCode, ownerCode]));

    store.shareDevice(owner, "pc-ntfy-123", { userId: cara.id });
    expect(
      new Set(store.listAccessCodesForDevice("pc-ntfy-123")),
    ).toEqual(new Set([bob.accessCode, cara.accessCode, ownerCode]));

    store.revokeShare(owner, "pc-ntfy-123", cara.id);
    expect(store.listAccessCodesForDevice("pc-ntfy-123")).not.toContain(
      cara.accessCode,
    );
    store.setUserDisabled(owner, bob.id, true);
    expect(store.listAccessCodesForDevice("pc-ntfy-123")).not.toContain(
      bob.accessCode,
    );
  });
});
