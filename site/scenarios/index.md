# Scenarios: what happens behind the scenes

Each scenario starts with the action a person takes, then follows it through the server and the other RUDRM components, and ends with what the person sees back. The diagrams are generated with [Archify](https://github.com/tt-a1i/archify) color conventions: teal is key material, amber is a credential or license, rose is a refusal or revocation, and quiet gray is ordinary control flow. Scenarios 1 to 15 each have three views:

- **Architecture**: which parts exist and who is allowed to talk to whom.
- **Sequence**: the actual calls, in order, including what the server checks on the way.
- **Activity** (workflow): the decisions: gates, branches, and the end states.

Click any diagram or picture to open it larger: scroll to zoom, drag to pan, Esc (or ✕) to close.

The fine-grained step-by-step for every route is still in [Message flows](/guide/message-flows); these pages tell the same story as walks a reader can follow end to end.

## The map

| #   | Scenario                                                      | The question it answers                                                  |
| --- | ------------------------------------------------------------- | ------------------------------------------------------------------------ |
| 1   | [Installed on a PC with no TPM](/scenarios/no-tpm)            | Why does Tier E never open here, and what still works?                   |
| 2   | [Installed on a PC with a TPM, approved](/scenarios/with-tpm) | How does a machine become trusted, and how does content then flow?       |
| 3   | [Tier E viewing](/scenarios/tier-e)                           | Why is a browser tab never Tier E, even with the extension?              |
| 4   | [Clip a snippet to Word or PowerPoint](/scenarios/clip)       | How does plaintext reach Office without ever leaving a protected region? |
| 5   | [Request a print](/scenarios/print)                           | Who decides, and why can an approval be spent only once?                 |
| 6   | [Revocation while Bob is reading](/scenarios/revoke)          | How is a document taken back mid-view, push now, lease gate next?        |
| 7   | [Sharing a snippet with Carol](/scenarios/share)              | Why can a share never be broader than its source?                        |
| 8   | [Extension request](/scenarios/extend)                        | Whose window moves when Alice approves more time?                        |
| 9   | [Policy edit cascade](/scenarios/cascade)                     | What dies when Alice un-addresses Bob or drops a tier?                   |
| 10  | [A person is removed](/scenarios/person)                      | Why is the next request refused at the mTLS handshake?                   |
| 11  | [A device is retired or re-imaged](/scenarios/device)         | How does the old device row die, and why does attestation stop?          |
| 12  | [Monitoring and the audit chain](/scenarios/monitor)          | What is counted, how is it shipped, and how is tampering caught?         |
| 13  | [Cross-site and abuse refusals](/scenarios/csrf)              | Why does an ambient certificate need JSON-only, same-origin gates?       |
| 14  | [Key-backend switch](/scenarios/kms)                          | How do DEKs move backends without stranding content?                     |
| 15  | [Offline and degraded paths](/scenarios/offline)              | What recovers locally, what defers, and what ends the view?              |
| 16  | [Annotate an item](/scenarios/annotate)                       | Who can see Bob's notes, and what happens to them when his access ends?  |

## Two facts that unlock them all

1. **A person and a machine are proved separately.** The person by a classical client certificate (browsers cannot present ML-DSA certificates). The machine by its own ML-DSA-87 key plus a TPM-held ECDSA P-256 key, signing in the request body because the agent's TLS stack cannot present an ML-DSA certificate either. A device belongs to no one: any enrolled person may use any enrolled device, and the content must still be addressed to them.

2. **The server never hands out a readable file.** Content is stored as encrypted segments. Reading means: a **license** (what this person may do, signed and bound to their certificate), then a **lease** (the segment keys, for a few minutes, wrapped to a one-time ML-KEM key). Every lease re-checks everything from today's database state, renewals included. So an edit, an expiry, or a revocation bites at the next lease, and a pushed revocation bites immediately.

## Conventions used in the diagrams

- Legend colors (message-flows.html): control-plane call, credential signing, key-wrap / encrypted payload, rejection / revocation, internal step.
- &quot;Viewer&quot; means the Vue page at `/viewer/:id`. In a browser tab it is the Tier D viewer; inside `rudrm-agent`'s own window it is the Tier E protected viewer (threat model T-20).
- Times are the server's real limits: enrollment nonce 60 s, attestation token 5 min, clip grant 10 min, Tier D lease at most 5 min, approval picked up within 5 min.

Next: [no TPM](/scenarios/no-tpm).
