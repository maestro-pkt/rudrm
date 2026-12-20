# Authentication and cryptography

Browsers cannot present an ML-DSA client certificate, so authentication is layered. The TLS key
exchange is the hybrid `X25519MLKEM768` group. Browser client certificates stay classical ECDSA P-384.
Post-quantum assurance at the application layer comes from ML-KEM-wrapped lease keys and
ML-DSA-signed licenses bound to the caller's certificate.

| Purpose | Algorithm |
|---|---|
| TLS key exchange (all links) | `X25519MLKEM768` hybrid |
| Browser client certificates | ECDSA P-384 |
| Device keys (the agent's own, no certificate) | ML-DSA-65, plus an ECDSA P-256 key in the TPM |
| Content encryption | AES-256-GCM per segment |
| Lease key delivery | ML-KEM-768 encapsulation, HKDF-SHA-384, AES-GCM wrap |
| Licenses, clip grants, share tokens | ML-DSA-65 signatures (compact JWS form) |

## What each layer proves

- **TLS** hides the traffic and, with the client certificate, tells the server which person is
  connecting. Only the hybrid key exchange is accepted, so recorded traffic can't be decrypted later
  by a quantum computer.
- **A license** says this person may view this content at this tier. It is signed with ML-DSA-65 and
  names the certificate it was issued to (`cnf["x5t#S256"]`), so stealing the token is not enough.
- **A lease** delivers the content keys for a short time. The server wraps them with ML-KEM-768 to a
  key the viewer made for that lease, so only that viewer can unwrap them.
- **A device signature** (Tier E) shows the request comes from an enrolled PC. The agent signs with a
  key that never leaves the device service.

## How the server checks a request

The server reads client certificates, checks each serial against the issuing CRL, and looks the
fingerprint up in the database. See the mTLS enforcement notes in `CLAUDE.md` for why
`rejectUnauthorized` is off at the TLS layer and which paths are public.
