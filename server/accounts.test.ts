import { beforeEach, describe, expect, test } from "bun:test";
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
