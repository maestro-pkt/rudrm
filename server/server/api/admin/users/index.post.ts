// POST /api/admin/users - {email, displayName, canCreate?, canReceive?, isAdmin?}. Admin only.
// Adds a person and gives them a unique random 7-digit user number. They
// can't sign in until the PKI issues them a certificate and an admin
// enrolls it (POST /api/admin/users/:id/certs): the server holds no CA key.
// See site/configure/people.md.
import { eq } from "drizzle-orm";
import { createError, defineEventHandler, readBody } from "h3";
import { db } from "../../../db";
import { users } from "../../../db/schema";
import { appendAudit } from "../../../utils/audit";
import { requireAdmin } from "../../../utils/auth";
import { EMAIL_RE } from "../../../utils/user-certs";
import { insertUserWithNumber } from "../../../utils/user-number";

/** The POST body, untyped until checked. */
interface Body {
  email?: unknown;
  displayName?: unknown;
  canCreate?: unknown;
  canReceive?: unknown;
  isAdmin?: unknown;
}

/**
 * Refuses the request with a 400.
 * Called by: the handler below.
 * @param message - what is wrong, shown to the admin.
 */
function bad(message: string): never {
  throw createError({ statusCode: 400, statusMessage: message });
}

/**
 * @module api/admin/users/index.post
 * POST /api/admin/users {email, displayName, canCreate?, canReceive?,
 * isAdmin?} - add a person with a unique random 7-digit user number
 * (utils/user-number.ts). Admin cert only. They cannot sign in until a cert
 * is issued by the PKI (the server holds no CA key) and enrolled via
 * POST /api/admin/users/:id/certs. 400 invalid field, 409 duplicate email.
 *
 * Called by: submitAdd() in app/pages/admin.vue.
 * @returns the new person's row, and `portalUrl` (PKI_PORTAL_URL, null when unset).
 * @throws 401 without a user certificate, 403 for a non-admin, 400, 409 (see above).
 */
export default defineEventHandler(async (event) => {
  const caller = await requireAdmin(event);
  const body = (await readBody<Body>(event)) ?? {};
  const unknown = Object.keys(body).filter(
    (k) =>
      !["email", "displayName", "canCreate", "canReceive", "isAdmin"].includes(
        k,
      ),
  );
  if (unknown.length) bad(`unknown field(s): ${unknown.join(", ")}`);

  if (typeof body.email !== "string" || !EMAIL_RE.test(body.email.trim())) {
    bad(
      "email must be an address made of letters, digits and . _ + - (it becomes the certificate's name)",
    );
  }
  const email = body.email.trim().toLowerCase();
  if (
    typeof body.displayName !== "string" ||
    !body.displayName.trim() ||
    body.displayName.trim().length > 100
  ) {
    bad("displayName must be 1 to 100 characters");
  }
  const displayName = body.displayName.trim();
  for (const k of ["canCreate", "canReceive", "isAdmin"] as const) {
    if (body[k] !== undefined && typeof body[k] !== "boolean")
      bad(`${k} must be a boolean`);
  }

  const [existing] = await db
    .select({ id: users.id })
    .from(users)
    .where(eq(users.email, email))
    .limit(1);
  if (existing)
    throw createError({
      statusCode: 409,
      statusMessage: `${email} already exists`,
    });

  const row = await db.transaction(async (tx) => {
    const created = await insertUserWithNumber(
      {
        email,
        displayName,
        canCreate: (body.canCreate as boolean | undefined) ?? true,
        canReceive: (body.canReceive as boolean | undefined) ?? true,
        isAdmin: (body.isAdmin as boolean | undefined) ?? false,
      },
      tx,
    );
    await appendAudit(
      "user.created",
      caller.userId,
      null,
      {
        userId: created.id,
        email,
        userNumber: created.userNumber,
        canCreate: created.canCreate,
        canReceive: created.canReceive,
        isAdmin: created.isAdmin,
      },
      tx,
    );
    return created;
  });
  return {
    id: row.id,
    email: row.email,
    displayName: row.displayName,
    userNumber: row.userNumber,
    status: row.status,
    canCreate: row.canCreate,
    canReceive: row.canReceive,
    isAdmin: row.isAdmin,
    portalUrl: process.env.PKI_PORTAL_URL || null,
  };
});
