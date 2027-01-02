/**
 * @module utils/oauth-endpoint
 * What /oauth/token and /oauth/revoke share. They are outside /api, so middleware/cross-site.ts
 * doesn't cover them: they refuse anything a browser sent, and any certificate that isn't the
 * registered service `client_id` names (RFC 8705 tls_client_auth).
 */
import {
  createError,
  defineEventHandler,
  getRequestHeader,
  readBody,
  setResponseHeader,
  setResponseStatus,
  type H3Event,
} from "h3";
import type { MtlsContext } from "../middleware/mtls.ts";
import { findService, issuer, type Service } from "./oauth.ts";

/** An RFC 6749 error, answered as `{ error, error_description }`. */
export class OauthError extends Error {
  readonly code: string;
  constructor(code: string, description: string) {
    super(description);
    this.code = code;
  }
}

export function oauthEndpoint(
  handle: (request: {
    event: H3Event;
    service: Service;
    fingerprint: string;
    form: Record<string, string>;
  }) => Promise<unknown>,
) {
  return defineEventHandler(async (event) => {
    issuer(); // 404 when OAuth is off
    if (
      getRequestHeader(event, "origin") !== undefined ||
      getRequestHeader(event, "sec-fetch-site") !== undefined
    ) {
      throw createError({ statusCode: 403, statusMessage: "not for browsers" });
    }
    setResponseHeader(event, "Cache-Control", "no-store");
    try {
      const body = await readBody(event);
      const form =
        body && typeof body === "object"
          ? (body as Record<string, string>)
          : {};
      const mtls = event.context.mtls as MtlsContext | undefined;
      const service =
        mtls?.ownerType === "service"
          ? await findService(mtls.serviceId)
          : undefined;
      if (
        !mtls ||
        !service ||
        service.status !== "active" ||
        form.client_id !== service.id
      ) {
        throw new OauthError(
          "invalid_client",
          "the certificate doesn't belong to an active service with this client_id",
        );
      }
      return await handle({
        event,
        service,
        fingerprint: mtls.fingerprint,
        form,
      });
    } catch (e) {
      if (!(e instanceof OauthError)) throw e;
      setResponseStatus(event, e.code === "invalid_client" ? 401 : 400);
      return { error: e.code, error_description: e.message };
    }
  });
}
