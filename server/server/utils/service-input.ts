/**
 * @module utils/service-input
 * Checking what an administrator types about an outside service.
 * Used by: api/admin/services/index.post.ts and [id].patch.ts.
 */
import { createError } from "h3";
import { SCOPE_NAMES } from "../../shared/oauth.ts";

const bad = (reason: string) =>
  createError({ statusCode: 400, statusMessage: reason });

/** https, no wildcard and no fragment; compared later character for character. */
function redirectUri(value: unknown): string {
  if (
    typeof value === "string" &&
    value.length <= 500 &&
    !value.includes("*") &&
    !value.includes("#")
  ) {
    try {
      if (new URL(value).protocol === "https:") return value;
    } catch {
      /* refused below */
    }
  }
  throw bad(
    "a redirect address must be a full https:// address, without * or #",
  );
}

function text(
  value: unknown,
  field: string,
  max: number,
  required = false,
): string {
  if (
    typeof value !== "string" ||
    value.length > max ||
    (required && !value.trim())
  ) {
    throw bad(
      `${field} must be ${required ? "1 to" : "at most"} ${max} characters`,
    );
  }
  return value.trim();
}

/** The fields given, checked. `all`: every field of a new service is read. */
export function serviceInput(body: Record<string, unknown>, all: boolean) {
  const given = (name: string) => all || body[name] !== undefined;
  const list = (value: unknown, field: string) => {
    if (!Array.isArray(value) || !value.length || value.length > 20)
      throw bad(`give 1 to 20 ${field}`);
    return [...new Set(value)];
  };
  const out: {
    name?: string;
    description?: string;
    contact?: string;
    redirectUris?: string[];
    allowedScopes?: string[];
  } = {};
  if (given("name")) out.name = text(body.name, "name", 100, true);
  if (given("description"))
    out.description = text(body.description ?? "", "description", 500);
  if (given("contact")) out.contact = text(body.contact ?? "", "contact", 200);
  if (given("redirectUris"))
    out.redirectUris = list(body.redirectUris, "redirect addresses").map(
      redirectUri,
    );
  if (given("allowedScopes")) {
    const scopes = list(body.allowedScopes, "scopes");
    if (scopes.some((s) => !(SCOPE_NAMES as unknown[]).includes(s)))
      throw bad("unknown scope");
    out.allowedScopes = SCOPE_NAMES.filter((s) => scopes.includes(s));
  }
  return out;
}
