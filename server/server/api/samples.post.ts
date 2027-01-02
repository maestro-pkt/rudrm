/**
 * @module api/samples.post
 * POST /api/samples: sends the caller the sample items (utils/samples.ts), for the "Add sample
 * content" button of "Shared with me". 404 unless SAMPLE_CONTENT_BUTTON=1.
 */
import { eq } from "drizzle-orm";
import { db } from "../db";
import { users } from "../db/schema";
import { requireUser } from "../utils/auth";
import { publish } from "../utils/events";
import { addressSamples, ensureSamples, sampleButton } from "../utils/samples";

export default defineEventHandler(async (event) => {
  if (!sampleButton())
    throw createError({
      statusCode: 404,
      statusMessage: "sample content is turned off",
    });
  const caller = requireUser(event);
  const [user] = await db
    .select({ canReceive: users.canReceive })
    .from(users)
    .where(eq(users.id, caller.userId))
    .limit(1);
  if (!user?.canReceive)
    throw createError({
      statusCode: 403,
      statusMessage: "your account can't receive content",
    });
  await ensureSamples();
  const { open, added } = await db.transaction((tx) =>
    addressSamples(caller.userId, tx),
  );
  if (!open)
    throw createError({
      statusCode: 409,
      statusMessage: "sample content was removed from this server",
    });
  for (const contentId of added)
    publish(caller.userId, { type: "new-content", contentId });
  return { added: added.length };
});
