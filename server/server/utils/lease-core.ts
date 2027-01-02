/**
 * @module utils/lease-core
 * The one lease-issuing path (plan.md §3 step 2), shared by POST /api/lease
 * (browser, user mTLS cert) and POST /api/clip/lease (rudrm-agent, device-
 * signed request). Re-checks everything from scratch on every call -
 * renewals included, there's no separate renew path - and returns segment
 * DEKs ML-KEM-wrapped to the caller's ephemeral public key.
 *
 * Kept in one place for the same reason access.ts is: two copies of these
 * checks would drift, and a clip lease must never be easier to get than a
 * browser lease for the same content.
 */
import { and, eq, inArray } from "drizzle-orm";
import { createError } from "h3";
import { db } from "../db/index.ts";
import {
  annotationLayers,
  clipGrants,
  content,
  leases,
  licenses,
  policies,
  segments,
  users,
} from "../db/schema.ts";
import { aesGcmEncrypt } from "./aes-gcm.ts";
import { accessWindowEnd } from "./extensions.ts";
import { getEffectiveAccess } from "./access.ts";
import { findLayer, keptUntil } from "./annotations.ts";
import { appendAudit } from "./audit.ts";
import { assertUuid, assertUuids } from "./ids.ts";
import {
  authenticateDevice,
  tierELeasePurpose,
  type DeviceSignedFields,
} from "./device-auth.ts";
import { unwrapKey } from "./kms.ts";
import { CLIP_FLAG } from "./policy.ts";
import {
  deriveLeaseWrapKey,
  encapsulateMlKem1024,
  importMlKem1024PublicKeyJwk,
  type MlKemJwk,
} from "./pqc.ts";

/** Who is asking for a lease: the user, their cert fingerprint (the license's cnf binding), and which channel they came in on. */
export interface LeaseCaller {
  userId: string;
  // cnf.x5t#S256 the license must be bound to: the user's mTLS cert, for
  // browser and agent (clip) leases alike. Clip leases also need the device
  // that redeemed the clip (checked by /api/clip/lease).
  fingerprint: string;
  channel: "browser" | "agent";
}

/** The lease request fields both channels send: license, ephemeral KEM key, segments, optional renewal link and Tier E device proof. */
export interface LeaseRequestFields {
  licenseId: string;
  clientKemPub: MlKemJwk;
  segmentIds: string[];
  previousLeaseId?: string;
  // Browser Tier E leases: the licensed device's signature over this request
  // (utils/device-auth.ts tierELeasePurpose).
  deviceProof?: DeviceSignedFields;
}

/** Channel-specific lease constraints (clip leases only: the grant's segment range). */
export interface LeaseOptions {
  // Clip leases: the segment indexes the clip grant covered. A clip can
  // never be re-leased wider than what was clipped.
  segmentIndexRange?: { startIndex: number; endIndex: number };
}

/**
 * Shape-checks a lease body before any DB work; malformed ids fail as 400
 * here instead of reaching a uuid column as a 500 (see utils/ids.ts).
 * Called by: api/lease.post.ts and api/clip/lease.post.ts.
 * @param body - the untrusted request body.
 * @throws 400 when required fields are missing or ids aren't UUIDs.
 */
export function validateLeaseFields(
  body: Partial<LeaseRequestFields> | undefined,
): asserts body is LeaseRequestFields {
  if (
    !body?.licenseId ||
    !body?.clientKemPub?.pub ||
    !body?.segmentIds?.length
  ) {
    throw createError({
      statusCode: 400,
      statusMessage:
        "licenseId, clientKemPub ({kty,alg,pub} JWK) and segmentIds are required",
    });
  }
  // Fail malformed ids with a 400 before they reach a uuid-column query (which
  // would otherwise surface as a 500 - see utils/ids.ts).
  assertUuid(body.licenseId, "licenseId");
  assertUuids(body.segmentIds, "segmentIds");
  if (body.previousLeaseId !== undefined)
    assertUuid(body.previousLeaseId, "previousLeaseId");
}

/**
 * Every rule a lease must pass: license, channel, account, item, window, current access and rights,
 * and segment range. issueLease() runs it twice, so a rule added here also holds for a change made
 * while the keys were being unwrapped.
 * Called by: issueLease(), before the KMS work and again inside the transaction that writes the lease.
 * @param reader - `db`, or that transaction.
 * @throws 400/401/403/404 (h3), see issueLease().
 */
async function assertLeaseAllowed(
  reader: Pick<typeof db, "select">,
  caller: LeaseCaller,
  body: LeaseRequestFields,
  opts: LeaseOptions,
) {
  const [licenseRow] = await reader
    .select()
    .from(licenses)
    .where(eq(licenses.id, body.licenseId))
    .limit(1);
  if (!licenseRow)
    throw createError({ statusCode: 404, statusMessage: "license not found" });
  if (licenseRow.revokedAt)
    throw createError({ statusCode: 401, statusMessage: "license revoked" });
  if (licenseRow.userId !== caller.userId) {
    throw createError({
      statusCode: 403,
      statusMessage: "license does not belong to you",
    });
  }
  // Channel binding (plan.md §2/§3): the identity presenting this request
  // must be the one the license was bound to at issuance.
  if (licenseRow.certFingerprint !== caller.fingerprint) {
    throw createError({
      statusCode: 401,
      statusMessage: "license is bound to a different certificate",
    });
  }

  // A clip license is the agent's: the same person's browser can't lease it
  // (that would hand clip keys to a page outside Office's protections).
  const [clip] = await reader
    .select({ targetApp: clipGrants.targetApp })
    .from(clipGrants)
    .where(eq(clipGrants.licenseId, licenseRow.id))
    .limit(1);
  if (clip && caller.channel === "browser") {
    throw createError({
      statusCode: 403,
      statusMessage:
        "a clip license can only be leased by rudrm-agent on the device that redeemed it",
    });
  }

  const [person] = await reader
    .select({ status: users.status })
    .from(users)
    .where(eq(users.id, caller.userId))
    .limit(1);
  if (person?.status !== "active")
    throw createError({
      statusCode: 401,
      statusMessage: "your account is disabled",
    });

  const now = new Date();
  if (now > licenseRow.expiresAt) {
    throw createError({ statusCode: 401, statusMessage: "license expired" });
  }

  const [contentRow] = await reader
    .select()
    .from(content)
    .where(eq(content.id, licenseRow.contentId))
    .limit(1);
  if (!contentRow || contentRow.status !== "active") {
    throw createError({
      statusCode: 403,
      statusMessage: "content is not active",
    });
  }
  // Re-check tier/TTL/range fresh from the current addressing state - it
  // may have changed since the license was issued (CLAUDE.md "Addressing
  // is distinct from sharing": edits apply on next lease request, not
  // retroactively to an already-issued lease).
  const access = await getEffectiveAccess(contentRow, caller.userId, reader);
  // The item's window, or an extension approved for this access path (utils/extensions.ts).
  const windowEnd = await accessWindowEnd(
    contentRow,
    caller.userId,
    access,
    reader,
  );
  if (now < contentRow.notBefore || now > windowEnd) {
    throw createError({
      statusCode: 403,
      statusMessage: "content is outside its access window",
    });
  }

  if (!access || !access.allowedTiers.includes(licenseRow.tier)) {
    throw createError({
      statusCode: 403,
      statusMessage: "tier no longer allowed for this content",
    });
  }
  // The tier's View right, fresh (threat model T-02): turning it off stops
  // the next lease, like any other policy edit.
  const [policyRow] = await reader
    .select()
    .from(policies)
    .where(
      and(
        eq(policies.contentId, contentRow.id),
        eq(policies.tier, licenseRow.tier),
      ),
    )
    .limit(1);
  if (!policyRow?.canView) {
    throw createError({
      statusCode: 403,
      statusMessage: `viewing isn't allowed on tier ${licenseRow.tier}`,
    });
  }
  // A clip also needs its app's right, as fresh as View (threat model T-46).
  if (clip && !policyRow[CLIP_FLAG[clip.targetApp]]) {
    throw createError({
      statusCode: 403,
      statusMessage: `policy no longer allows clipping to ${clip.targetApp}`,
    });
  }
  let leaseTtlSeconds =
    access.leaseTtlOverrideSeconds ?? contentRow.leaseTtlDefaultSeconds;

  // Tier D leases are capped shorter than whatever the item/recipient TTL
  // says (plan.md §5: "Leases are shorter (TTL <= 5 min)") - Tier D has no
  // device-backed revocation enforcement (no rudrm-agent), so it leans on
  // leases expiring quickly instead.
  if (licenseRow.tier === "D") {
    leaseTtlSeconds = Math.min(leaseTtlSeconds, 300);
  }

  const segmentRows = await reader
    .select()
    .from(segments)
    .where(
      and(
        eq(segments.contentId, licenseRow.contentId),
        inArray(segments.id, body.segmentIds),
      ),
    );
  if (segmentRows.length !== body.segmentIds.length) {
    throw createError({
      statusCode: 400,
      statusMessage: "one or more segmentIds do not belong to this content",
    });
  }

  // A snippet share can't be re-leased wider than the range the sharer
  // themselves handed over - the sharer never gave access to the rest.
  if (access.via === "share" && access.shareRange?.kind === "range") {
    const { startIndex, endIndex } = access.shareRange;
    if (
      segmentRows.some(
        (seg) => seg.segmentIndex < startIndex || seg.segmentIndex > endIndex,
      )
    ) {
      throw createError({
        statusCode: 403,
        statusMessage: "segment is outside the shared range",
      });
    }
  }
  if (opts.segmentIndexRange) {
    const { startIndex: start, endIndex: end } = opts.segmentIndexRange;
    if (
      segmentRows.some(
        (seg) => seg.segmentIndex < start || seg.segmentIndex > end,
      )
    ) {
      throw createError({
        statusCode: 403,
        statusMessage: "segment is outside the clipped range",
      });
    }
  }

  return {
    licenseRow,
    contentRow,
    access,
    windowEnd,
    leaseTtlSeconds,
    segmentRows,
  };
}

/**
 * Issues one lease (async): re-validates the license, channel binding,
 * current access/window/tier rights, segment range and Tier E device proof
 * from the DB on every call (renewals included), unwraps the DEKs, then -
 * in one transaction - supersedes the previous lease, writes the lease row
 * and its audit entry. Returns the ML-KEM ciphertext and per-segment DEKs
 * wrapped under an HKDF key bound to the new leaseId; never returns plaintext
 * or segment ciphertext. Tier D TTLs are capped at 5 minutes.
 * Called by: api/lease.post.ts (channel "browser") and api/clip/lease.post.ts (channel "agent").
 * @param caller - user id + cert fingerprint + channel from the authenticated request.
 * @param body - validated lease fields (see validateLeaseFields).
 * @param opts - channel constraints (clip segment range).
 * @throws 401/403/404 (h3) for a revoked/expired/misbound license, no current access, or out-of-range segments.
 */
export async function issueLease(
  caller: LeaseCaller,
  body: LeaseRequestFields,
  opts: LeaseOptions = {},
) {
  let allowed = await assertLeaseAllowed(db, caller, body, opts);
  const { licenseRow, contentRow, segmentRows } = allowed;

  // A browser Tier E lease needs the device that got the license to sign for
  // the key it will be wrapped to, every time (threat model T-01): nothing
  // replayable, and no keys for anyone but whoever that device signed for.
  // Agent (clip) leases are device-signed already.
  if (caller.channel === "browser" && licenseRow.tier === "E") {
    if (!body.deviceProof)
      throw createError({
        statusCode: 403,
        statusMessage: "tier E lease needs a device proof",
      });
    const { device } = await authenticateDevice(
      body.deviceProof,
      tierELeasePurpose(body),
    );
    if (device.id !== licenseRow.attestedDeviceId) {
      throw createError({
        statusCode: 403,
        statusMessage: "this license was issued to a different device",
      });
    }
  }

  const now = new Date();
  let renewalCount = 0;
  let supersedes: string | undefined;
  if (body.previousLeaseId) {
    const [prevLease] = await db
      .select()
      .from(leases)
      .where(eq(leases.id, body.previousLeaseId))
      .limit(1);
    // A previous lease of another license is ignored, not an error: this is then a first lease.
    if (prevLease && prevLease.licenseId === body.licenseId) {
      renewalCount = prevLease.renewalCount + 1;
      supersedes = prevLease.id;
    }
  }

  let clientPub;
  try {
    clientPub = importMlKem1024PublicKeyJwk(body.clientKemPub);
  } catch {
    throw createError({
      statusCode: 400,
      statusMessage: "clientKemPub must be an ML-KEM-1024 public key",
    });
  }
  const { sharedKey, ciphertext: kemCiphertext } =
    encapsulateMlKem1024(clientPub);

  // Unwrap the DEKs before anything is written: if the KMS is unreachable
  // the request fails without leaving a lease row behind.
  const deks = await Promise.all(
    segmentRows.map((seg) => unwrapKey(seg.wrappedDek)),
  );
  // The person's own annotations, for the viewer only: a clip has none.
  const layer =
    caller.channel === "browser"
      ? await findLayer(contentRow.id, caller.userId)
      : undefined;
  const layerDek = layer && (await unwrapKey(layer.wrappedDek));

  // The superseded lease, the new lease row and its audit entry commit
  // together (threat model T-13).
  const leaseRow = await db.transaction(async (tx) => {
    // The KMS work above took time, and access may have ended meanwhile (threat model T-61). Lock
    // the rows an ending writes to, then check again: a removal, new version, revocation or disabling
    // has either committed, and is seen, or waits for this lease and then revokes its license. Items
    // before licenses, as revokeForNewVersion() takes them. Extension "End now" writes neither item
    // nor account, but revokes the license, which is locked here.
    await tx
      .select({ id: content.id })
      .from(content)
      .where(eq(content.id, licenseRow.contentId))
      .for("share");
    await tx
      .select({ id: users.id })
      .from(users)
      .where(eq(users.id, caller.userId))
      .for("share");
    await tx
      .select({ id: licenses.id })
      .from(licenses)
      .where(eq(licenses.id, licenseRow.id))
      .for("share");
    allowed = await assertLeaseAllowed(tx, caller, body, opts);
    // No lease outlives the access window, its license or the share.
    const hardCap = Math.min(
      allowed.windowEnd.getTime(),
      allowed.licenseRow.expiresAt.getTime(),
      allowed.access.shareNotAfter?.getTime() ?? Infinity,
    );
    const leaseExpiresAt = new Date(
      Math.min(now.getTime() + allowed.leaseTtlSeconds * 1000, hardCap),
    );
    // Opening the item is what keeps the layer (utils/annotations.ts).
    if (layer)
      await tx
        .update(annotationLayers)
        .set({ lastAccessedAt: now })
        .where(eq(annotationLayers.id, layer.id));
    if (supersedes)
      await tx
        .update(leases)
        .set({ revokedAt: now })
        .where(eq(leases.id, supersedes));
    const [row] = await tx
      .insert(leases)
      .values({
        licenseId: body.licenseId,
        segmentIds: body.segmentIds,
        clientKemPub: JSON.stringify(body.clientKemPub),
        issuedAt: now,
        expiresAt: leaseExpiresAt,
        renewalCount,
      })
      .returning();
    await appendAudit(
      "lease.granted",
      caller.userId,
      licenseRow.contentId,
      {
        leaseId: row.id,
        licenseId: body.licenseId,
        via: allowed.access.via,
        channel: caller.channel,
        segmentCount: segmentRows.length,
      },
      tx,
    );
    return row;
  });

  // Bind the derived wrap key to this specific lease so two leases never
  // derive the same key even if a shared secret were somehow reused.
  const wrapKey = deriveLeaseWrapKey(
    sharedKey,
    Buffer.from(leaseRow.id, "utf8"),
  );

  const wrappedSegments = segmentRows.map((seg, i) => ({
    segmentId: seg.id,
    wrappedKey: aesGcmEncrypt(wrapKey, deks[i]).toString("base64"),
  }));

  return {
    leaseId: leaseRow.id,
    kemCiphertext: kemCiphertext.toString("base64"),
    expiresAt: leaseRow.expiresAt,
    segments: wrappedSegments,
    ...(layer && layerDek
      ? {
          annotations: {
            layerId: layer.id,
            wrappedKey: aesGcmEncrypt(wrapKey, layerDek).toString("base64"),
            keptUntil: keptUntil(now),
          },
        }
      : {}),
  };
}
