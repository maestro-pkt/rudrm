/**
 * @module routes/.well-known/oauth-authorization-server.get
 * Server metadata (RFC 8414). Public: addresses and supported methods only.
 */
import { defineEventHandler } from "h3";
import { SCOPE_NAMES } from "../../../shared/oauth";
import { issuer } from "../../utils/oauth";

export default defineEventHandler(() => {
  const iss = issuer();
  return {
    issuer: iss,
    authorization_endpoint: `${iss}/oauth/authorize`,
    token_endpoint: `${iss}/oauth/token`,
    revocation_endpoint: `${iss}/oauth/revoke`,
    scopes_supported: SCOPE_NAMES,
    response_types_supported: ["code"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["tls_client_auth"],
    revocation_endpoint_auth_methods_supported: ["tls_client_auth"],
    tls_client_certificate_bound_access_tokens: true,
    authorization_response_iss_parameter_supported: true,
  };
});
