/**
 * @module api/oauth/request.get
 * GET /api/oauth/request - what the consent page (app/pages/oauth/authorize.vue) needs to ask the
 * person: the service's name as registered, where the reply goes and the scopes asked for. A fault
 * the service should hear of comes back as `{ redirect }`.
 */
import { defineEventHandler, getQuery } from "h3";
import { DEFAULT_GRANT_DAYS, MAX_GRANT_DAYS } from "../../../shared/oauth";
import { requireUser } from "../../utils/auth";
import { authorizationRequest } from "../../utils/oauth";

export default defineEventHandler(async (event) => {
  requireUser(event);
  const request = await authorizationRequest(getQuery(event));
  if (request.redirect !== undefined) return { redirect: request.redirect };
  const { name, description, contact } = request.service;
  return {
    service: { name, description, contact },
    redirectHost: new URL(request.redirectUri).host,
    scopes: request.scopes,
    defaultDays: DEFAULT_GRANT_DAYS,
    maxDays: MAX_GRANT_DAYS,
  };
});
