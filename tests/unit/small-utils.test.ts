/** Small request helpers: the proxied client address and the two clip identities. */
import { describe, expect, it, vi } from "vitest";

const authenticateDevice = vi.fn();
vi.mock("../../server/server/utils/device-auth.ts", () => ({
  authenticateDevice,
}));

const { clientAddress } =
  await import("../../server/server/utils/client-address.ts");
const { authenticateClipCaller } =
  await import("../../server/server/utils/clip-caller.ts");

describe("clientAddress", () => {
  it("uses the address the trusted proxy recorded, else the socket's, else a placeholder", () => {
    const socket = { remoteAddress: "10.0.0.2", remotePort: 1234 };
    expect(clientAddress({ node: { req: { socket } } } as never)).toBe(
      "10.0.0.2",
    );
    vi.stubGlobal(
      "__rudrmProxiedClients",
      new Map([["10.0.0.2:1234", "203.0.113.5"]]),
    );
    expect(clientAddress({ node: { req: { socket } } } as never)).toBe(
      "203.0.113.5",
    );
    expect(
      clientAddress({
        node: { req: { socket: { remoteAddress: "10.0.0.2", remotePort: 9 } } },
      } as never),
    ).toBe("10.0.0.2");
    expect(
      clientAddress({ node: { req: { socket: { remotePort: 9 } } } } as never),
    ).toBe("?");
    vi.unstubAllGlobals();
  });
});

describe("authenticateClipCaller", () => {
  const user = { ownerType: "user", userId: "u1", fingerprint: "F".repeat(64) };

  it("needs a user certificate before checking the device", async () => {
    authenticateDevice.mockReset();
    for (const mtls of [
      undefined,
      { ownerType: "device" },
      { ownerType: "service" },
    ]) {
      await expect(
        authenticateClipCaller(
          { context: { mtls } } as never,
          {},
          "clip-redeem\nx",
        ),
      ).rejects.toEqual(
        expect.objectContaining({
          statusCode: 401,
          statusMessage: expect.stringMatching(/user client certificate/),
        }),
      );
    }
    expect(authenticateDevice).not.toHaveBeenCalled();
  });

  it("returns both identities, passing the signed fields and purpose through", async () => {
    const device = { device: { id: "d1" }, keyFingerprint: "K".repeat(64) };
    authenticateDevice.mockResolvedValueOnce(device);
    const fields = { nonce: "n", signature: "s", deviceId: "d1" };
    const out = await authenticateClipCaller(
      { context: { mtls: user } } as never,
      fields,
      "clip-lease\nL\nabc",
    );
    expect(authenticateDevice).toHaveBeenCalledWith(
      fields,
      "clip-lease\nL\nabc",
    );
    expect(out).toEqual({ user, ...device });
  });
});
