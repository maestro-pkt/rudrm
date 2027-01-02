/**
 * @module plugins/refusals
 * Audits "access.refused": a signed-in person was told no (401/403) when
 * opening, sharing, clipping or printing. One hook on thrown errors, so no
 * route has to remember it. It runs beside the response, which it never
 * changes or delays. Requests with no accepted certificate aren't here (they
 * name nobody; mtls refusals are a metric), and neither are cross-site ones.
 */
import { eq } from "drizzle-orm";
import { readBody, type H3Event } from "h3";
import { db } from "../db";
import { clipGrants, content, licenses, printRequests } from "../db/schema";
import type { MtlsContext } from "../middleware/mtls";
import { appendAudit } from "../utils/audit";
import { parseClipRef } from "../utils/clip-ref";
import { isUuid } from "../utils/ids";
import {
  refusalLimiter,
  refusedRoute,
  type ItemSource,
} from "../utils/refusals";

/**
 * The item the refused request was about, or null when it names none that
 * exists. The route has already read the body, so this reads h3's copy.
 * Called by: the hook below.
 */
async function itemOf(
  event: H3Event,
  source: ItemSource,
): Promise<string | null> {
  const body =
    source === "printId"
      ? undefined
      : await readBody<Record<string, unknown>>(event);
  const value =
    source === "printId"
      ? event.path.split("/")[3]
      : source === "ref"
        ? parseClipRef(body?.ref).contentId
        : body?.[source];
  if (typeof value !== "string" || !isUuid(value)) return null;
  const table = {
    licenseId: licenses,
    grantId: clipGrants,
    printId: printRequests,
  }[source as "licenseId"];
  const [row] = table
    ? await db
        .select({ id: table.contentId })
        .from(table)
        .where(eq(table.id, value))
        .limit(1)
    : await db
        .select({ id: content.id })
        .from(content)
        .where(eq(content.id, value))
        .limit(1);
  return row?.id ?? null;
}

export default defineNitroPlugin((nitroApp) => {
  const allow = refusalLimiter();
  nitroApp.hooks.hook("error", async (error: any, { event }) => {
    const status = error?.statusCode;
    if (
      !event ||
      (status !== 401 && status !== 403) ||
      event.context.crossSiteBlocked
    )
      return;
    const mtls = event.context.mtls as MtlsContext | undefined;
    const route = refusedRoute(event.method, event.path);
    if (!route || mtls?.ownerType !== "user") return;
    try {
      const contentId = await itemOf(event, route.source).catch(() => null);
      const reason = String(error.statusMessage ?? "refused");
      const verdict = allow(
        mtls.userId,
        `${route.action}|${contentId}|${reason}`,
      );
      if (verdict === "drop") return;
      // "full": this one and any more in the window go unrecorded, so say that.
      await (verdict === "full"
        ? appendAudit("access.refused", mtls.userId, null, {
            action: route.action,
            reason: "refusal limit reached",
            status,
          })
        : appendAudit("access.refused", mtls.userId, contentId, {
            action: route.action,
            reason,
            status,
          }));
    } catch (e) {
      console.error("could not audit a refusal", e);
    }
  });
});
