// The certificate whose key signs licenses, clip grants and attestation
// tokens, so a client can check a token's signature without being handed the
// certificate out of band. It's public material (it chains to the PQ
// intermediate), but like every /api route it still needs a client cert.
// Where the private key lives (file or KMS) isn't reported.
import { defineEventHandler } from "h3";
import { licenseSigningCertPem } from "../../utils/license-signer";

/**
 * @module api/license/signer.get
 * GET /api/license/signer - the public certificate PEM whose key signs
 * licenses/clip grants/attestation tokens (utils/license-signer.ts), so
 * clients can verify tokens. Still needs a client cert (every /api route);
 * where the private key lives (file/KMS) is not reported.
 *
 * Called by: the API tests (tests/lib/drm.mjs, tests/api/p9-kms.test.ts); no page or agent call at
 * present.
 * @returns `{ certPem }`.
 */
export default defineEventHandler(() => ({ certPem: licenseSigningCertPem() }));
