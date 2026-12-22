/**
 * @module utils/clip-caller
 * The clip routes rudrm-agent calls for Word and PowerPoint (/api/clip/
 * pending, /redeem, /lease) need two identities (2026-12-10):
 *   - the person: their own client cert over mTLS, which rudrm-agent takes from
 *     the Windows certificate store (CurrentUser\My), so Office acts as
 *     whoever is signed in to Windows;
 *   - the machine: rudrm-agent's device key, signing a single-use nonce plus a
 *     purpose naming the action (utils/device-auth.ts).
 * The device is the machine's, not the person's: any enrolled, active person
 * can clip on any enrolled, active device. A clip license is bound to both
 * (the person's cert in licenses.cert_fingerprint, the device in
 * clip_grants.redeemed_by_device_id), so it can't be leased from a browser
 * or from another machine.
 */
// The clip routes rudrm-agent calls for Word and PowerPoint (/api/clip/
// pending, /redeem, /lease) need two identities (2026-12-10):
//   - the person: their own client cert over mTLS, which rudrm-agent takes from
//     the Windows certificate store (CurrentUser\My), so Office acts as
//     whoever is signed in to Windows;
//   - the machine: rudrm-agent's device key, signing a single-use nonce plus a
//     purpose naming the action (utils/device-auth.ts).
// The device is the machine's, not the person's: any enrolled, active person
// can clip on any enrolled, active device. A clip license is bound to both
// (the person's cert in licenses.cert_fingerprint, the device in
// clip_grants.redeemed_by_device_id), so it can't be leased from a browser
// or from another machine.
import { createError, type H3Event } from "h3";
import type { MtlsContext } from "../middleware/mtls";
import { authenticateDevice, type AuthenticatedDevice, type DeviceSignedFields } from "./device-auth";

/** Both clip identities: the person's mTLS context plus the authenticated device. */
export interface ClipCaller extends AuthenticatedDevice {
  user: MtlsContext;
}

/**
 * Authenticates a clip caller (async): requires a user client cert (401
 * otherwise), then verifies the device signature for `purpose`.
 * @param event - the current request, carrying the mTLS context.
 * @param fields - the device-signed fields from the body (may be undefined/incomplete).
 * @param purpose - the exact action string the device must have signed (e.g. `clip-redeem\n<grantId>`).
 * @returns the person + device identities.
 * @throws 401 when unauthenticated; the device errors from utils/device-auth.ts otherwise.
 */
export async function authenticateClipCaller(
  event: H3Event,
  fields: Partial<DeviceSignedFields> | undefined,
  purpose: string,
): Promise<ClipCaller> {
  const mtls = event.context.mtls as MtlsContext | undefined;
  if (!mtls || mtls.ownerType !== "user") {
    throw createError({ statusCode: 401, statusMessage: "a user client certificate is required" });
  }
  return { user: mtls, ...(await authenticateDevice(fields, purpose)) };
}
