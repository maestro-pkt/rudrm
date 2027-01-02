import { createError, defineEventHandler, readBody } from "h3";
import { requireUser } from "../../utils/auth";
import { checkRecipient, normalizeEmail } from "../../utils/recipients";

/** Most people one call may ask about. */
const MAX_QUERIES = 100;

/**
 * @module api/recipients/check.post
 * POST /api/recipients/check {emails?, userNumbers?} - whether RUDRM knows each
 * person and content could be addressed to them. User cert. Reveals no more
 * than the directory and the errors of POST /api/content do.
 *
 * Called by: external editors and scripts (site/reference/scripting.md) and the MCP server.
 * @returns `{ results: [{ query, status, email?, displayName?, userNumber? }] }`, emails first, in order.
 * @throws 401 without a user certificate, 400 for no or too many queries.
 */
export default defineEventHandler(async (event) => {
  requireUser(event);
  const body =
    (await readBody<{ emails?: unknown; userNumbers?: unknown }>(event)) ?? {};
  const emails = body.emails ?? [];
  const numbers = body.userNumbers ?? [];
  /** Whether `list` is an array of non-empty strings no longer than an address can be. */
  const strings = (list: unknown): list is string[] =>
    Array.isArray(list) &&
    list.every(
      (v) => typeof v === "string" && v.trim() !== "" && v.length <= 254,
    );
  if (!strings(emails) || !strings(numbers)) {
    throw createError({
      statusCode: 400,
      statusMessage: "emails and userNumbers must be lists of strings",
    });
  }
  const total = emails.length + numbers.length;
  if (total === 0 || total > MAX_QUERIES) {
    throw createError({
      statusCode: 400,
      statusMessage: `give 1 to ${MAX_QUERIES} emails or userNumbers`,
    });
  }
  return {
    results: await Promise.all([
      ...emails.map((e) => checkRecipient("email", normalizeEmail(e))),
      ...numbers.map((n) => checkRecipient("userNumber", n.trim())),
    ]),
  };
});
