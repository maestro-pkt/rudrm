// Public (see PUBLIC_PATHS in middleware/mtls.ts): tells the landing page
// whether this connection presented a usable client cert, and whose. Never
// returns content or anything beyond the caller's own identity.
import { defineEventHandler } from "h3";
import { eq } from "drizzle-orm";
import { db } from "../db";
import { certs, users } from "../db/schema";
import type { MtlsContext } from "../middleware/mtls";
import { outgoing } from "../utils/rekey";
import { sampleButton } from "../utils/samples";
import { issuers } from "../utils/trust";

/**
 * @module api/session.get
 * GET /api/session (public, middleware/mtls.ts PUBLIC_PATHS) - who this
 * connection's cert says we are, and why not if it failed; reports only the
 * caller's own identity, never content. The landing page's sign-in state.
 * `outdated`: this certificate's CA is being replaced (utils/rekey.ts).
 *
 * Called by: useSession() in app/composables/useSession.ts, onMounted in app/pages/viewer/[id].vue, and
 * DeviceApi::signed_in() in agent/src/device_api.rs.
 * @returns `{ signedIn: false, reason }`, or `{ signedIn: true, outdated, email, userNumber,
 *   displayName,
 *   isAdmin, canCreate, samples }`. Never throws for a missing or refused certificate.
 */
export default defineEventHandler(async (event) => {
  const mtls = event.context.mtls as MtlsContext | undefined;
  if (!mtls) {
    return {
      signedIn: false,
      reason:
        (event.context.mtlsFailure as string | undefined) ??
        "client certificate required",
    };
  }
  if (mtls.ownerType !== "user") {
    return {
      signedIn: false,
      reason: "this is a device certificate, not a user certificate",
    };
  }
  const [user] = await db
    .select({
      email: users.email,
      userNumber: users.userNumber,
      displayName: users.displayName,
      isAdmin: users.isAdmin,
      canCreate: users.canCreate,
    })
    .from(users)
    .where(eq(users.id, mtls.userId))
    .limit(1);
  const [cert] = await db
    .select({ issuer: certs.issuer })
    .from(certs)
    .where(eq(certs.fingerprintSha256, mtls.fingerprint))
    .limit(1);
  const outdated =
    mtls.hierarchy === "classical" && outgoing(cert?.issuer ?? "", issuers());
  return {
    signedIn: true,
    outdated,
    email: user?.email,
    userNumber: user?.userNumber,
    displayName: user?.displayName,
    isAdmin: user?.isAdmin === true,
    canCreate: user?.canCreate === true,
    samples: sampleButton(),
  };
});
