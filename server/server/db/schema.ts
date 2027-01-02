/**
 * @module db/schema
 * The Drizzle schema: enums and tables for identity (users, devices, certs),
 * content (content, segments, policies, content_recipients), rights
 * (licenses, leases, clip_grants, shares), extensions/print requests, and
 * revocation/audit. Field-level meaning lives in the inline comments;
 * migrations under server/drizzle/ track this file (npm run db:generate).
 * Invariants enforced in app code, not just here: recipient tiers subset of
 * the item's superset, share ranges never wider than the sharer's, cert
 * fingerprints channel-bind licenses (see utils/access.ts, utils/lease-core.ts).
 *
 * Used by: db/index.ts (the typed client), every route and util that queries, and drizzle-kit
 * through drizzle.config.ts, which writes the migrations. A comment here changes no SQL.
 */
import { sql } from "drizzle-orm";
import {
  bigserial,
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

// --- enums -------------------------------------------------------------

/** The endpoint tier enum: E (enforced) or D (deterrence). */
export const tierEnum = pgEnum("tier", ["E", "D"]);
// "document" (milestone 8): text and images together, from the console editor.
/** What kind of item it is: plain text, a plain image, or a mixed document. */
export const contentTypeEnum = pgEnum("content_type", [
  "text",
  "image",
  "document",
]);
/** Item lifecycle: draft (ingesting), active (licensable), revoked. */
export const contentStatusEnum = pgEnum("content_status", [
  "draft",
  "active",
  "revoked",
]);
// rich_text: one block of a document; its plaintext is JSON {b, t, m} (block
// type, text, marks), so formatting is encrypted along with the words.
/** Segment kinds: a text paragraph, an image tile, or one rich-text document block. */
export const segmentKindEnum = pgEnum("segment_kind", [
  "text_paragraph",
  "image_tile",
  "rich_text",
  "page_text",
]);
/** Who a cert row belongs to: a person, a device or an outside service. */
export const certOwnerTypeEnum = pgEnum("cert_owner_type", [
  "user",
  "device",
  "service",
]);
/** Which CA hierarchy issued a cert: classical (ECDSA) or PQ (ML-DSA). */
export const certHierarchyEnum = pgEnum("cert_hierarchy", ["classical", "pq"]);
/** Whether a person may sign in: active or disabled. */
export const userStatusEnum = pgEnum("user_status", ["active", "disabled"]);
/** Whether a device may attest/lease: active or revoked (retired). */
export const deviceStatusEnum = pgEnum("device_status", ["active", "revoked"]);
/** Fleet-enrollment queue state: pending admin approval, approved, or rejected. */
export const enrollmentStatusEnum = pgEnum("enrollment_status", [
  "pending",
  "approved",
  "rejected",
]);
/**
 * How a device was admitted: company machine cert, admin approval, the dev seed, or TPM
 * attestation.
 */
export const deviceMethodEnum = pgEnum("device_method", [
  "machine_cert",
  "approval",
  "seed",
  "tpm",
]);
/**
 * Office apps a clip can go to: Word and PowerPoint by grant, Outlook by reference
 * (api/clip/read.post.ts).
 */
export const targetAppEnum = pgEnum("target_app", ["word", "ppt", "outlook"]);
/** Whether a share/clip covers the whole item or a segment range. */
export const rangeKindEnum = pgEnum("range_kind", ["whole", "range"]);
/** What a revocations row (utils/revoke.ts and the admin routes) killed. */
export const revocationTargetEnum = pgEnum("revocation_target", [
  "cert",
  "license",
  "lease",
  "share",
  "device",
  "clip_grant",
]);

// --- identity ------------------------------------------------------------

/** People: identity, roles (canCreate/canReceive/isAdmin), 7-digit user number, status. */
export const users = pgTable(
  "users",
  {
    id: uuid().defaultRandom().primaryKey(),
    email: text().notNull(),
    // A unique random 7-digit number per person (1000000-9999999), shown in the
    // console and in the viewer's text watermark. Not a secret and not a credential.
    // Set by utils/user-number.ts; migration 0008 backfilled existing rows.
    userNumber: text("user_number").notNull(),
    displayName: text("display_name").notNull(),
    // Milestone 8 roles. canCreate: may protect new content (POST /api/content).
    // canReceive: may be addressed or shared to, and appears in the recipient picker. One person can
    // be both.
    canCreate: boolean("can_create").notNull().default(true),
    canReceive: boolean("can_receive").notNull().default(true),
    // Milestone 8: admin pages (users, revocations, audit). Set by the seed for alice.
    isAdmin: boolean("is_admin").notNull().default(false),
    status: userStatusEnum().notNull().default("active"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    uniqueIndex("users_email_idx").on(table.email),
    uniqueIndex("users_user_number_idx").on(table.userNumber),
    check(
      "users_user_number_check",
      sql`${table.userNumber} ~ '^[1-9][0-9]{6}$'`,
    ),
  ],
);

// What is known about a device's TPM (utils/attestation.ts). `exempt` is only
// ever set by an administrator.
/** What is known about a device's TPM: unverified, verified by attestation, or admin-exempt. */
export const hardwareStatusEnum = pgEnum("hardware_status", [
  "unverified",
  "verified",
  "exempt",
]);

// A machine running rudrm-agent. It belongs to no one: any enrolled person can
// use it, and is proven separately by their own certificate. This row is the
// authority on the device's keys - there is no device certificate.
/** Enrolled machines (no owner): ML-DSA + TPM keys, fingerprint, admission method/identity. */
export const devices = pgTable(
  "devices",
  {
    id: uuid().defaultRandom().primaryKey(),
    name: text().notNull(),
    // ML-DSA-87 public key, base64 SPKI DER, and the SHA-256 of that DER
    // (utils/device-keys.ts). Null: not enrolled.
    mldsaSpkiDer: text("mldsa_spki_der"),
    keyFingerprint: text("key_fingerprint"),
    // The TPM half of the device key (ECDSA P-256, base64 SPKI); null for a
    // software device (utils/device-auth.ts).
    tpmPublicKeySpkiDer: text("tpm_public_key_spki_der"),
    method: deviceMethodEnum().notNull().default("seed"),
    // DNS name from the company machine certificate, when it enrolled with one.
    machineIdentity: text("machine_identity"),
    verifiedAt: timestamp("verified_at", { withTimezone: true }),
    approvedBy: uuid("approved_by").references(() => users.id),
    status: deviceStatusEnum().notNull().default("active"),
    enrolledAt: timestamp("enrolled_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    lastAttestationAt: timestamp("last_attestation_at", { withTimezone: true }),
    hardware: hardwareStatusEnum().notNull().default("unverified"),
    akPublic: text("ak_public"), // TPMT_PUBLIC of the attestation key, base64
    ekHash: text("ek_hash"),
    ekMaker: text("ek_maker"),
    // The last boot this device reported (api/attest/boot.post.ts). `bootProblems`
    // empty means it passed.
    bootPcrDigest: text("boot_pcr_digest"),
    bootProblems: text("boot_problems"),
    bootReportedAt: timestamp("boot_reported_at", { withTimezone: true }),
  },
  (table) => [
    uniqueIndex("devices_key_fingerprint_idx").on(table.keyFingerprint),
  ],
);

// A machine that asked to be enrolled and has not been admitted yet (POST
// /api/enroll, utils/enrollment.ts). Approved requests keep their row and name the device.
/** Machines awaiting admin admission (or decided): keys, reason, and the linking device once approved. */
export const deviceEnrollments = pgTable(
  "device_enrollments",
  {
    id: uuid().defaultRandom().primaryKey(),
    name: text().notNull(),
    mldsaSpkiDer: text("mldsa_spki_der").notNull(),
    // Null: a PC without a TPM 2.0. Only an administrator can admit it.
    tpmSpkiDer: text("tpm_spki_der"),
    // Its first failed TPM attestation is in the audit log (once per request is enough).
    attestationFailed: boolean("attestation_failed").notNull().default(false),
    keyFingerprint: text("key_fingerprint").notNull(),
    machineIdentity: text("machine_identity"),
    reason: text(),
    status: enrollmentStatusEnum().notNull().default("pending"),
    deviceId: uuid("device_id").references(() => devices.id),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
    decidedBy: uuid("decided_by").references(() => users.id),
    hardware: hardwareStatusEnum().notNull().default("unverified"),
    akPublic: text("ak_public"), // TPMT_PUBLIC of the attestation key, base64
    ekHash: text("ek_hash"),
    ekMaker: text("ek_maker"),
  },
  (table) => [
    uniqueIndex("device_enrollments_key_fingerprint_idx").on(
      table.keyFingerprint,
    ),
  ],
);

// Polymorphic: a cert belongs to either a user (browser client cert) or a
// device (agent/service cert). ownerId is not FK-constrained across both
// tables; ownerType disambiguates and the app layer enforces the join.
/** Enrolled certificates by fingerprint (users and legacy devices); the mTLS lookup table. */
export const certs = pgTable(
  "certs",
  {
    id: uuid().defaultRandom().primaryKey(),
    ownerType: certOwnerTypeEnum("owner_type").notNull(),
    ownerId: uuid("owner_id").notNull(),
    hierarchy: certHierarchyEnum().notNull(),
    // Which CA: a generation id from the trust directory, or "pq".
    issuer: text().notNull(),
    serialNumber: text("serial_number").notNull(),
    subject: text().notNull(),
    // cnf.x5t#S256 channel-binding value used on every license/lease check.
    fingerprintSha256: text("fingerprint_sha256").notNull(),
    // Base64 SPKI DER of the public key - needed to verify an application-
    // layer signature (device attestation, milestone 6) without an active
    // mTLS connection to read it off the live socket. See CLAUDE.md "Tier E
    // device attestation" for why this is app-layer, not TLS-layer, for
    // device/PQ certs specifically.
    publicKeySpkiDer: text("public_key_spki_der"),
    notBefore: timestamp("not_before", { withTimezone: true }).notNull(),
    notAfter: timestamp("not_after", { withTimezone: true }).notNull(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    // Serials are only unique within one issuing CA, not globally.
    uniqueIndex("certs_issuer_serial_idx").on(
      table.hierarchy,
      table.issuer,
      table.serialNumber,
    ),
    uniqueIndex("certs_fingerprint_idx").on(table.fingerprintSha256),
  ],
);

// --- content ---------------------------------------------------------------

// --- outside services (OAuth 2, utils/oauth.ts) ----------------------------

/** A service an administrator registered. Its certificates are `certs` rows of owner type "service". */
export const services = pgTable("services", {
  id: uuid().defaultRandom().primaryKey(),
  name: text().notNull(),
  description: text().notNull().default(""),
  contact: text().notNull().default(""),
  redirectUris: text("redirect_uris").array().notNull(),
  allowedScopes: text("allowed_scopes").array().notNull(),
  status: userStatusEnum().notNull().default("active"),
  createdBy: uuid("created_by")
    .notNull()
    .references(() => users.id),
  createdAt: timestamp("created_at", { withTimezone: true })
    .defaultNow()
    .notNull(),
});

/** One person's permission for one service. `lastUsedAt` stays null until its code is exchanged. */
export const oauthGrants = pgTable("oauth_grants", {
  id: uuid().defaultRandom().primaryKey(),
  serviceId: uuid("service_id")
    .notNull()
    .references(() => services.id),
  userId: uuid("user_id")
    .notNull()
    .references(() => users.id),
  scopes: text().array().notNull(),
  createdAt: timestamp("created_at", { withTimezone: true })
    .defaultNow()
    .notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
  revokedAt: timestamp("revoked_at", { withTimezone: true }),
  revokedBy: uuid("revoked_by").references(() => users.id),
});

/** An authorization code, by its SHA-256: good once, for a minute. */
export const oauthCodes = pgTable("oauth_codes", {
  hash: text().primaryKey(),
  grantId: uuid("grant_id")
    .notNull()
    .references(() => oauthGrants.id),
  redirectUri: text("redirect_uri").notNull(),
  codeChallenge: text("code_challenge").notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  usedAt: timestamp("used_at", { withTimezone: true }),
});

/** An access or refresh token, by its SHA-256, bound to one certificate. */
export const oauthTokens = pgTable("oauth_tokens", {
  hash: text().primaryKey(),
  grantId: uuid("grant_id")
    .notNull()
    .references(() => oauthGrants.id),
  kind: text({ enum: ["access", "refresh"] }).notNull(),
  certFingerprint: text("cert_fingerprint").notNull(),
  scopes: text().array().notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  usedAt: timestamp("used_at", { withTimezone: true }),
});

/** Content items: creator, window/TTL defaults, tier superset, type/size, tombstone (deleted_at). */
/**
 * A draft co-written before Protect (utils/drafts.ts). `state` is the merged Yjs update, encrypted
 * with `wrappedDek`, base64; "" until the first change. Deleted by Protect.
 */
export const drafts = pgTable("drafts", {
  id: uuid().defaultRandom().primaryKey(),
  ownerId: uuid("owner_id")
    .notNull()
    .references(() => users.id),
  title: text().notNull(),
  state: text().notNull(),
  wrappedDek: text("wrapped_dek").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

/** Who the owner invited to a draft. */
export const draftMembers = pgTable(
  "draft_members",
  {
    draftId: uuid("draft_id")
      .notNull()
      .references(() => drafts.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id),
    // null until they first open the draft: the badge on My content
    openedAt: timestamp("opened_at", { withTimezone: true }),
  },
  (t) => [primaryKey({ columns: [t.draftId, t.userId] })],
);

/** A remark on a draft (api/drafts/[id]/comments). `body` is encrypted with the draft's key. */
export const draftComments = pgTable("draft_comments", {
  id: uuid().defaultRandom().primaryKey(),
  draftId: uuid("draft_id")
    .notNull()
    .references(() => drafts.id, { onDelete: "cascade" }),
  // the mark in the document these belong to
  threadId: uuid("thread_id").notNull(),
  userId: uuid("user_id")
    .notNull()
    .references(() => users.id),
  body: text().notNull(),
  resolvedAt: timestamp("resolved_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

export const content = pgTable(
  "content",
  {
    // Counts up when the body is replaced (api/content/[id]/body.put.ts); only the latest is kept.
    version: integer().notNull().default(1),
    replacedAt: timestamp("replaced_at", { withTimezone: true }),
    // A document's page size and margins (shared/page.ts); null = one continuous column.
    pageSetup: jsonb("page_setup"),
    id: uuid().defaultRandom().primaryKey(),
    title: text().notNull(),
    contentType: contentTypeEnum("content_type").notNull(),
    createdBy: uuid("created_by")
      .notNull()
      .references(() => users.id),
    notBefore: timestamp("not_before", { withTimezone: true }).notNull(),
    notAfter: timestamp("not_after", { withTimezone: true }).notNull(),
    // Item default; a content_recipients row may override this per user. 1-60 min range.
    leaseTtlDefaultSeconds: integer("lease_ttl_default_seconds")
      .notNull()
      .default(600),
    // Office-only; 0 unless the creator raises it.
    maxOfflineGraceSeconds: integer("max_offline_grace_seconds")
      .notNull()
      .default(0),
    // Superset of tiers allowed on this item; each content_recipients row must be a subset.
    allowedTiers: tierEnum("allowed_tiers").array().notNull(),
    // Original pixel dimensions, image content only - the viewer needs these
    // to size the <canvas> and place tiles (milestone 4).
    imageWidth: integer("image_width"),
    imageHeight: integer("image_height"),
    // Creator's tag:value notes, shown to everyone who can open the item.
    metadata: jsonb()
      .$type<{ tag: string; value: string }[]>()
      .notNull()
      .default([]),
    status: contentStatusEnum().notNull().default("draft"),
    /** The sender's own reference (an editor, a script): a create that repeats it returns this item. */
    externalRef: text("external_ref"),
    /** The outside service that submitted it, and the last one that changed it (utils/oauth.ts). */
    serviceId: uuid("service_id").references(() => services.id),
    changedByServiceId: uuid("changed_by_service_id").references(
      () => services.id,
    ),
    // Creator-deleted (DELETE /api/content/:id): the row stays as a tombstone
    // because the append-only audit log and licenses point at it, but the item
    // is revoked, its blobs are removed and no list or access path shows it.
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    // Secret behind the hidden marks, wrapped like a DEK (utils/item-mark-key.ts); null until first shown.
    wrappedMarkKey: text("wrapped_mark_key"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    // A service's references are its own: they never meet the person's, or another service's.
    uniqueIndex("content_creator_external_ref_idx")
      .on(table.createdBy, table.externalRef)
      .where(sql`${table.deletedAt} is null and ${table.serviceId} is null`),
    uniqueIndex("content_service_external_ref_idx")
      .on(table.createdBy, table.serviceId, table.externalRef)
      .where(
        sql`${table.deletedAt} is null and ${table.serviceId} is not null`,
      ),
  ],
);

/** Encrypted segments: object-store key, KMS-wrapped DEK, tile position, reading order. */
export const segments = pgTable(
  "segments",
  {
    id: uuid().defaultRandom().primaryKey(),
    contentId: uuid("content_id")
      .notNull()
      .references(() => content.id),
    segmentIndex: integer("segment_index").notNull(),
    kind: segmentKindEnum().notNull(),
    // Pointer into the encrypted blob object store (not the plaintext).
    objectKey: text("object_key").notNull(),
    // DEK wrapped by the KMS KEK, base64.
    wrappedDek: text("wrapped_dek").notNull(),
    sizeBytes: integer("size_bytes").notNull(),
    // image_tile only - position within the original image (milestone 4's
    // canvas reassembly needs this; text_paragraph rows leave these null).
    tileLeft: integer("tile_left"),
    tileTop: integer("tile_top"),
    tileWidth: integer("tile_width"),
    tileHeight: integer("tile_height"),
    // Documents: the block a segment belongs to, in reading order. Each text
    // block is one segment; an image's tiles share one block (tile_left/top
    // are relative to that image). Null for plain text/image items.
    blockIndex: integer("block_index"),
    // A document block in a column layout: [layout number, column, how many columns]. Layout only.
    place: jsonb().$type<[number, number, number]>(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    uniqueIndex("segments_content_index_idx").on(
      table.contentId,
      table.segmentIndex,
    ),
  ],
);

/**
 * Per-tier rights of an item: view, clip (Word/PowerPoint/Outlook), share, print request, annotate.
 * Licenses snapshot them.
 */
export const policies = pgTable(
  "policies",
  {
    id: uuid().defaultRandom().primaryKey(),
    contentId: uuid("content_id")
      .notNull()
      .references(() => content.id),
    tier: tierEnum().notNull(),
    canView: boolean("can_view").notNull().default(true),
    canClipWord: boolean("can_clip_word").notNull().default(false),
    canClipPpt: boolean("can_clip_ppt").notNull().default(false),
    canClipOutlook: boolean("can_clip_outlook").notNull().default(false),
    canShare: boolean("can_share").notNull().default(false),
    canShareWhole: boolean("can_share_whole").notNull().default(false),
    // Printing is off by default; with this on, a viewer may ask the creator for a one-time print.
    canRequestPrint: boolean("can_request_print").notNull().default(false),
    // On by default, unlike the rights above: annotations are private to whoever makes them
    // and let nothing out. Off makes existing ones read-only (utils/annotations.ts).
    canAnnotate: boolean("can_annotate").notNull().default(true),
  },
  (table) => [
    uniqueIndex("policies_content_tier_idx").on(table.contentId, table.tier),
  ],
);

// Addressing: the creator's per-recipient tier + lease TTL assignment, set at
// (or edited after) content creation. Distinct from `shares`, which is a
// recipient extending access to someone new.
/** Addressing: the creator's per-recipient tiers and optional lease-TTL override. */
export const contentRecipients = pgTable(
  "content_recipients",
  {
    id: uuid().defaultRandom().primaryKey(),
    contentId: uuid("content_id")
      .notNull()
      .references(() => content.id),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id),
    // Must be a subset of content.allowedTiers; enforced at the app layer.
    allowedTiers: tierEnum("allowed_tiers").array().notNull(),
    // Overrides content.leaseTtlDefaultSeconds for this user only; null = use item default.
    leaseTtlOverrideSeconds: integer("lease_ttl_override_seconds"),
    addressedBy: uuid("addressed_by")
      .notNull()
      .references(() => users.id),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    uniqueIndex("content_recipients_content_user_idx").on(
      table.contentId,
      table.userId,
    ),
  ],
);

// --- groups ------------------------------------------------------------------

// A creator's own list of people, for addressing many at once. It is copied into
// content_recipients when used (utils/groups.ts), so changing it changes no item.
/** A personal list of recipients; only its owner sees it. */
export const recipientGroups = pgTable(
  "recipient_groups",
  {
    id: uuid().defaultRandom().primaryKey(),
    ownerId: uuid("owner_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    name: text().notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    uniqueIndex("recipient_groups_owner_name_idx").on(
      table.ownerId,
      sql`lower(${table.name})`,
    ),
  ],
);

/** One person on a group. */
export const recipientGroupMembers = pgTable(
  "recipient_group_members",
  {
    groupId: uuid("group_id")
      .notNull()
      .references(() => recipientGroups.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
  },
  (table) => [primaryKey({ columns: [table.groupId, table.userId] })],
);

// --- invitations -------------------------------------------------------------

// An email asking someone with a certificate, but no account, to start using RUDRM
// (utils/invitations.ts). One row per inviter and address.
/** An invitation, and whether it is still waiting. */
export const invitations = pgTable(
  "invitations",
  {
    id: uuid().defaultRandom().primaryKey(),
    email: text().notNull(),
    invitedBy: uuid("invited_by")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    sentAt: timestamp("sent_at", { withTimezone: true }).defaultNow().notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    acceptedAt: timestamp("accepted_at", { withTimezone: true }),
    cancelledAt: timestamp("cancelled_at", { withTimezone: true }),
  },
  (table) => [
    uniqueIndex("invitations_open_idx")
      .on(table.invitedBy, table.email)
      .where(sql`accepted_at is null and cancelled_at is null`),
  ],
);

/** An item to address to the person when they arrive. */
export const invitationItems = pgTable(
  "invitation_items",
  {
    invitationId: uuid("invitation_id")
      .notNull()
      .references(() => invitations.id, { onDelete: "cascade" }),
    contentId: uuid("content_id")
      .notNull()
      .references(() => content.id, { onDelete: "cascade" }),
    allowedTiers: tierEnum("allowed_tiers").array().notNull(),
  },
  (table) => [primaryKey({ columns: [table.invitationId, table.contentId] })],
);

// --- licenses / leases -------------------------------------------------------

/** Issued licenses: cert-bound signed token, rights snapshot, expiry, attested device (Tier E). */
export const licenses = pgTable("licenses", {
  id: uuid().defaultRandom().primaryKey(),
  contentId: uuid("content_id")
    .notNull()
    .references(() => content.id),
  userId: uuid("user_id")
    .notNull()
    .references(() => users.id),
  // Bound to the cert presented at issuance (cnf.x5t#S256); re-checked on every lease call.
  certFingerprint: text("cert_fingerprint").notNull(),
  tier: tierEnum().notNull(),
  // Snapshot of the rights this license carries, taken from the tier's policies row.
  rightsSnapshot: jsonb("rights_snapshot").notNull(),
  issuedAt: timestamp("issued_at", { withTimezone: true })
    .defaultNow()
    .notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  revokedAt: timestamp("revoked_at", { withTimezone: true }),
  // ML-DSA-87 signature over the license, compact JWS-style (alg: ML-DSA-87).
  signature: text().notNull(),
  // Tier E browser licenses: the device whose attestation token was presented
  // (threat model T-01). Its leases need a signed proof from the same device.
  attestedDeviceId: uuid("attested_device_id").references(() => devices.id),
  // Six random digits shown with the user number in the visible marks: they stand for this one
  // opening, so a made-up mark can be told from ours. Never log it or show it to anyone else.
  // Null for clip licenses and those from before 2026-12-29.
  viewCode: text("view_code"),
});

/**
 * Leases: short-lived key deliveries. A renewal revokes the lease it replaces and counts one up
 * (utils/lease-core.ts).
 */
export const leases = pgTable("leases", {
  id: uuid().defaultRandom().primaryKey(),
  licenseId: uuid("license_id")
    .notNull()
    .references(() => licenses.id),
  segmentIds: jsonb("segment_ids").notNull(),
  clientKemPub: text("client_kem_pub").notNull(),
  issuedAt: timestamp("issued_at", { withTimezone: true })
    .defaultNow()
    .notNull(),
  // min(now + leaseTtl, license.expiresAt, content.notAfter) at issuance time.
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  renewalCount: integer("renewal_count").notNull().default(0),
  revokedAt: timestamp("revoked_at", { withTimezone: true }),
});

// --- clipping / sharing -------------------------------------------------------

/** Single-use ML-DSA clip grants: range/offsets, cert binding, redeem-by device + license. */
export const clipGrants = pgTable(
  "clip_grants",
  {
    id: uuid().defaultRandom().primaryKey(),
    contentId: uuid("content_id")
      .notNull()
      .references(() => content.id),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id),
    targetApp: targetAppEnum("target_app").notNull(),
    // The tier the user was viewing under when they clipped; the clip's own
    // license carries this tier, so every later lease re-checks it against
    // the user's current addressing exactly like a browser lease does.
    tier: tierEnum().notNull(),
    // The item's version the range was chosen on: a paragraph number means nothing on another.
    contentVersion: integer("content_version").notNull().default(1),
    rangeKind: rangeKindEnum("range_kind").notNull(),
    rangeStart: integer("range_start"),
    rangeEnd: integer("range_end"),
    // A snippet: UTF-16 code units into the first / last segment's text (end
    // exclusive). Null: whole segments. rudrm-agent trims the decrypted text to
    // these, from the clip lease response - never from the add-in's package.
    rangeStartOffset: integer("range_start_offset"),
    rangeEndOffset: integer("range_end_offset"),
    // cnf.x5t#S256 of the *user* cert that requested the grant (signed into it).
    certFingerprint: text("cert_fingerprint").notNull(),
    // Single-use; redemption must check and set redeemedAt atomically.
    nonce: text().notNull(),
    // Redemption deadline (<= the content's notAfter). After redemption the
    // clip's lifetime is governed by its license + leases, not this.
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    // ML-DSA-signed ClipGrant (user, cert binding, target app, range, expiry, nonce);
    // for an Outlook read, which has no grant, the clip license itself.
    signature: text().notNull(),
    redeemedAt: timestamp("redeemed_at", { withTimezone: true }),
    // Set on redemption: the agent device that redeemed it, and the clip
    // license, bound to the person's cert and to that device's key.
    redeemedByDeviceId: uuid("redeemed_by_device_id").references(
      () => devices.id,
    ),
    licenseId: uuid("license_id").references(() => licenses.id),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [uniqueIndex("clip_grants_nonce_idx").on(table.nonce)],
);

/** Shares: sharer-bounded tier/range/expiry grants from one person to another. */
export const shares = pgTable("shares", {
  id: uuid().defaultRandom().primaryKey(),
  contentId: uuid("content_id")
    .notNull()
    .references(() => content.id),
  sourceRangeKind: rangeKindEnum("source_range_kind").notNull(),
  sourceRangeStart: integer("source_range_start"),
  sourceRangeEnd: integer("source_range_end"),
  sharedBy: uuid("shared_by")
    .notNull()
    .references(() => users.id),
  sharedTo: uuid("shared_to")
    .notNull()
    .references(() => users.id),
  contextNote: text("context_note"),
  tier: tierEnum().notNull(),
  // Narrower of the sharer's own expiry and the content window; never wider.
  notAfter: timestamp("not_after", { withTimezone: true }).notNull(),
  revokedAt: timestamp("revoked_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true })
    .defaultNow()
    .notNull(),
});

// Extension requests (2026-12-12): someone whose access timed out - an item
// addressed to them whose window closed ("recipient"), or a share that
// expired ("share") - asks the item's creator for more time. Approving gives
// that one person a later end date (extendedUntil) without moving the item's
// window for anyone else: utils/extensions.ts accessWindowEnd() is the one
// place that applies it. "ended": the creator took an approval back early.
/** Extension request kind: addressed ("recipient") access or one share. */
export const extensionKindEnum = pgEnum("extension_kind", [
  "recipient",
  "share",
]);
/** Extension lifecycle: awaiting the creator, approved, declined, or ended early. */
export const extensionStatusEnum = pgEnum("extension_status", [
  "pending",
  "approved",
  "declined",
  "ended",
]);
/** Per-person extension asks: one open request per person/item (partial unique index). */
export const extensionRequests = pgTable(
  "extension_requests",
  {
    id: uuid().defaultRandom().primaryKey(),
    contentId: uuid("content_id")
      .notNull()
      .references(() => content.id),
    requestedBy: uuid("requested_by")
      .notNull()
      .references(() => users.id),
    kind: extensionKindEnum().notNull(),
    // kind "share": the expired share being extended. Null for "recipient".
    shareId: uuid("share_id").references(() => shares.id),
    message: text(),
    status: extensionStatusEnum().notNull().default("pending"),
    // Set on approval: the requester's own access end for this item.
    extendedUntil: timestamp("extended_until", { withTimezone: true }),
    decidedBy: uuid("decided_by").references(() => users.id),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    // One open request per person and item.
    uniqueIndex("extension_requests_pending_idx")
      .on(table.contentId, table.requestedBy)
      .where(sql`status = 'pending'`),
  ],
);

// --- annotations ---------------------------------------------------------------

/** Where each reader was in an item when they last looked, so that it opens there again. */
export const readingPositions = pgTable(
  "reading_positions",
  {
    contentId: uuid("content_id")
      .notNull()
      .references(() => content.id),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id),
    segmentIndex: integer("segment_index").notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [primaryKey({ columns: [table.contentId, table.userId] })],
);

/** One person's private annotations on one item: the layer's KMS-wrapped key and when it was last used (utils/annotations.ts). */
export const annotationLayers = pgTable(
  "annotation_layers",
  {
    id: uuid().defaultRandom().primaryKey(),
    contentId: uuid("content_id")
      .notNull()
      .references(() => content.id),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id),
    // DEK wrapped by the KMS KEK, like segments.wrapped_dek (db/rewrap-keys.ts moves both).
    wrappedDek: text("wrapped_dek").notNull(),
    // The author's latest lease on the item: the layer is deleted ANNOTATION_RETENTION_DAYS after it.
    lastAccessedAt: timestamp("last_accessed_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    uniqueIndex("annotation_layers_content_user_idx").on(
      table.contentId,
      table.userId,
    ),
    index("annotation_layers_last_accessed_idx").on(table.lastAccessedAt),
  ],
);

/** One annotation: encrypted JSON (shared/annotations.ts), position included. The id is the client's, unique within the layer. */
export const annotations = pgTable(
  "annotations",
  {
    id: uuid().notNull(),
    layerId: uuid("layer_id")
      .notNull()
      .references(() => annotationLayers.id, { onDelete: "cascade" }),
    // Order they were made in, kept through edits: later ones are drawn on top.
    seq: bigserial({ mode: "number" }).notNull(),
    rev: integer().notNull().default(1),
    ciphertext: text().notNull(), // base64 of iv || tag || ciphertext, under the layer's DEK
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [primaryKey({ columns: [table.layerId, table.id] })],
);

// --- revocation / audit -------------------------------------------------------

// A viewer's request to print once (2026-12-16). "clean" asks for the print
// without visible watermarks. The creator decides; an approval is spent by one print
// (status "used", usedAt) - /api/print-requests/:id/use. Clean tiles are served
// only for a short while after that (utils/print-requests.ts).
/** Print-request lifecycle: pending, approved (one print), declined, used. */
export const printStatusEnum = pgEnum("print_status", [
  "pending",
  "approved",
  "declined",
  "used",
]);

/** One-print asks: justification, clean flag, one open request per person/item/kind. */
export const printRequests = pgTable(
  "print_requests",
  {
    id: uuid().defaultRandom().primaryKey(),
    contentId: uuid("content_id")
      .notNull()
      .references(() => content.id),
    requestedBy: uuid("requested_by")
      .notNull()
      .references(() => users.id),
    clean: boolean().notNull().default(false),
    justification: text().notNull(),
    status: printStatusEnum().notNull().default("pending"),
    decidedBy: uuid("decided_by").references(() => users.id),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
    usedAt: timestamp("used_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    // One open request per person, item and kind.
    uniqueIndex("print_requests_pending_idx")
      .on(table.contentId, table.requestedBy, table.clean)
      .where(sql`status = 'pending'`),
  ],
);

/** Revocation ledger: one row per killed cert/license/lease/share/device/clip grant. */
/** One outstanding device nonce (utils/attestation-nonces.ts). Short-lived rows, shared by every server process. */
export const deviceNonces = pgTable("device_nonces", {
  nonce: text("nonce").primaryKey(),
  deviceId: text("device_id").notNull(),
  pool: text("pool").notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
});

/**
 * A live push on its way between server processes (utils/events.ts). NOTIFY carries only the
 * id: any database account can send one, but only rudrm_app can write a row. Kept a minute.
 */
export const drmEvents = pgTable("drm_events", {
  id: uuid().defaultRandom().primaryKey(),
  notice: jsonb("notice").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true })
    .defaultNow()
    .notNull(),
});

export const revocations = pgTable("revocations", {
  id: uuid().defaultRandom().primaryKey(),
  targetType: revocationTargetEnum("target_type").notNull(),
  targetId: uuid("target_id").notNull(),
  reason: text(),
  revokedBy: uuid("revoked_by").references(() => users.id),
  createdAt: timestamp("created_at", { withTimezone: true })
    .defaultNow()
    .notNull(),
});

// Append-only, hash-chained: each row's hash covers its own fields plus the
// previous row's hash, so the chain (not just a row) must be rewritten to
// forge history. The id only gives the order: a rolled-back append leaves a gap,
// so a missing number alone isn't a sign of tampering.
/** Append-only hash-chained audit log (utils/audit.ts); bigserial id keeps append order strict. */
export const auditLog = pgTable("audit_log", {
  id: bigserial({ mode: "number" }).primaryKey(),
  eventType: text("event_type").notNull(),
  actorUserId: uuid("actor_user_id").references(() => users.id),
  contentId: uuid("content_id").references(() => content.id),
  detail: jsonb()
    .notNull()
    .default(sql`'{}'::jsonb`),
  prevHash: text("prev_hash").notNull(),
  hash: text().notNull(),
  createdAt: timestamp("created_at", { withTimezone: true })
    .defaultNow()
    .notNull(),
});

/**
 * How long someone has had each part of an item on screen, as their viewer reported it
 * (utils/reading.ts). Self-reported, so it can be faked.
 */
export const readingActivity = pgTable(
  "reading_activity",
  {
    contentId: uuid("content_id")
      .notNull()
      .references(() => content.id),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id),
    segmentIndex: integer("segment_index").notNull(),
    version: integer().notNull().default(1),
    seconds: integer().notNull(),
    firstSeenAt: timestamp("first_seen_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.contentId, t.userId, t.version, t.segmentIndex] }),
  ],
);

/** One person's time on one item: not the sum of the parts, which are on screen together. */
export const readingTotals = pgTable(
  "reading_totals",
  {
    contentId: uuid("content_id")
      .notNull()
      .references(() => content.id),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id),
    version: integer().notNull().default(1),
    seconds: integer().notNull().default(0),
    lastReportAt: timestamp("last_report_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (t) => [primaryKey({ columns: [t.contentId, t.userId, t.version] })],
);
