/**
 * @module routes/oauth/revoke.post
 * POST /oauth/revoke (RFC 7009) - a refresh token ends its grant, an access token only itself.
 * 200 whether or not the token was known.
 */
import { eq } from "drizzle-orm";
import { db } from "../../db";
import { oauthGrants, oauthTokens } from "../../db/schema";
import { endGrant, hashSecret } from "../../utils/oauth";
import { oauthEndpoint } from "../../utils/oauth-endpoint";

export default oauthEndpoint(async ({ service, form }) => {
  const [row] = await db
    .select({ token: oauthTokens, grant: oauthGrants })
    .from(oauthTokens)
    .innerJoin(oauthGrants, eq(oauthGrants.id, oauthTokens.grantId))
    .where(eq(oauthTokens.hash, hashSecret(String(form.token))));
  if (row && row.grant.serviceId === service.id) {
    if (row.token.kind === "refresh")
      await endGrant(row.grant, null, "revoked by the service");
    else
      await db.delete(oauthTokens).where(eq(oauthTokens.hash, row.token.hash));
  }
  return {};
});
