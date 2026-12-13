// The certificate whose key signs licenses, clip grants and attestation
// tokens, so a client can check a token's signature without being handed the
// certificate out of band. It's public material (it chains to the PQ
// intermediate), but like every /api route it still needs a client cert.
// Where the private key lives (file or KMS) isn't reported.
import { defineEventHandler } from "h3";
import { licenseSigningCertPem } from "../../utils/license-signer";

export default defineEventHandler(() => ({ certPem: licenseSigningCertPem() }));
