# Authentication and cryptography

Browsers cannot present an ML-DSA client certificate, so authentication is layered. The TLS key
exchange is the hybrid `X25519MLKEM768` group. Browser client certificates stay classical ECDSA P-384.
Post-quantum assurance at the application layer comes from ML-KEM-wrapped lease keys and
ML-DSA-signed licenses bound to the caller's certificate. [CNSA 2.0](#cnsa-2-0) says which parts meet NSA's
recommendations.

| Purpose                                       | Algorithm                                                                                           |
| --------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| TLS key exchange (all links)                  | `X25519MLKEM768` hybrid                                                                             |
| Browser client certificates                   | ECDSA P-384                                                                                         |
| Device keys (the agent's own, no certificate) | ML-DSA-87, plus an ECDSA P-256 key in the TPM                                                       |
| Content encryption                            | AES-256-GCM per segment                                                                             |
| Lease key delivery                            | ML-KEM-1024 encapsulation, HKDF-SHA-384, AES-GCM wrap                                               |
| Licenses, clip grants                         | ML-DSA-87 signatures (compact JWS form). Shares are database rows, not tokens                       |
| Hidden marks                                  | HMAC-SHA-256 of the person's id under a random 256-bit key for each item, itself wrapped by the KMS |

## CNSA 2.0

The encryption RUDRM adds itself uses the algorithms NSA recommends in
[CNSA 2.0](https://media.defense.gov/2022/Sep/07/2003071836/-1/-1/0/CSI_CNSA_2.0_FAQ_.PDF): ML-KEM-1024, ML-DSA-87 and AES-256, with
HKDF-SHA-384 for key derivation.

Browsers don't yet offer those strengths everywhere, so RUDRM works around the key exchange limit by
wrapping twice. The browser's TLS connection uses `X25519MLKEM768`, below CNSA 2.0. Inside it, the
keys for the content are wrapped again with ML-KEM-1024, to a key made for that one lease. Recording
the traffic and later breaking the TLS layer still leaves the content encrypted under AES-256, with
its key under ML-KEM-1024.

This is not a claim of certification or of full compliance. RUDRM has not been evaluated by NSA or
NIAP, and these parts are outside CNSA 2.0:

- **Sign-in and server identity** use ECDSA P-384 certificates. A second layer of encryption does
  not change how a browser proves who it is or who it is talking to.
- **Uploads and drafts** from a creator, and metadata such as titles, are protected by TLS only.
- **SHA-256** is used for certificate fingerprints, the audit chain, hidden marks and OAuth tokens.
  CNSA 2.0 calls for SHA-384 or SHA-512.
- **TPM keys** are ECDSA P-256 and RSA-2048, because that is what the hardware offers.

## What each layer proves

- **TLS** hides the traffic and, with the client certificate, tells the server which person is
  connecting. Only the hybrid key exchange is accepted, so recorded traffic can't be decrypted later
  by a quantum computer.
- **A license** says this person may view this content at this tier. It is signed with ML-DSA-87 and
  names the certificate it was issued to (`cnf["x5t#S256"]`), so stealing the token is not enough.
- **A lease** delivers the content keys for a short time. The server wraps them with ML-KEM-1024 to a
  key the viewer made for that lease, so only that viewer can unwrap them.
- **A device signature** (Tier E) shows the request comes from an enrolled PC. The agent signs with a
  key that never leaves the device service.

## How the server checks a request

The server reads client certificates, checks each serial against the issuing CRL, and looks the
fingerprint up in the database. `rejectUnauthorized` is deliberately off at the TLS layer
(`server/server.mjs` comment has the full reasoning): with it on, Node drops the connection
before app code runs, so a missing/invalid certificate could never get a proper `401`. The
middleware (`server/server/middleware/mtls.ts`) does the real enforcement instead, with a
narrow set of public paths (landing page, session probe, compiled client assets).
