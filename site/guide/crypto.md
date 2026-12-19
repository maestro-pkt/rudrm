# Authentication and cryptography

Browsers cannot present an ML-DSA client certificate, so authentication is layered. The TLS key
exchange is the hybrid `X25519MLKEM768` group. Browser client certificates stay classical ECDSA P-384.
Post-quantum assurance at the application layer comes from ML-KEM-wrapped lease keys and
ML-DSA-signed licenses bound to the caller's certificate.

| Purpose | Algorithm |
|---|---|
| TLS key exchange (all links) | `X25519MLKEM768` hybrid |
| Browser client certificates | ECDSA P-384 |
| Agent and device certificates | ML-DSA-65 |
| Content encryption | AES-256-GCM per segment |
| Lease key delivery | ML-KEM-768 encapsulation, HKDF-SHA-384, AES-GCM wrap |
| Licenses, clip grants, share tokens | ML-DSA-65 signatures (compact JWS form) |

The server reads client certificates, checks each serial against the issuing CRL, and looks the
fingerprint up in the database. See the mTLS enforcement notes in `CLAUDE.md` for why
`rejectUnauthorized` is off at the TLS layer and which paths are public.
