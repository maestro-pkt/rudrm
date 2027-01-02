# More scenarios

The five core scenarios cover enrollment, creation, both viewing tiers, Office clips, and print. These ten walk the rest of RUDRM end to end, revocation, sharing, extensions, cascades, people and devices, monitoring, abuse refusals, key backends, and degraded paths. Same three views per scenario: architecture, sequence, activity. Click any diagram to zoom.

| #   | Scenario                                              | The machinery it reveals                                    |
| --- | ----------------------------------------------------- | ----------------------------------------------------------- |
| 6   | [Revocation while Bob is reading](/scenarios/revoke)  | Commit-then-push over SSE, lease-gate backstop, item delete |
| 7   | [Sharing a snippet with Carol](/scenarios/share)      | The one access decider; caps at creation and at lease       |
| 8   | [Extension request](/scenarios/extend)                | Per-person, per-path windows; view-only extensions          |
| 9   | [Policy edit cascade](/scenarios/cascade)             | Fixed-point share revocation; reconcile after commit        |
| 10  | [A person is removed](/scenarios/person)              | DB cert revocation (mTLS refusal) + CA CRL as second half   |
| 11  | [A device is retired or re-imaged](/scenarios/device) | Active-only attestation; re-enrollment retire; boot quotes  |
| 12  | [Monitoring and the audit chain](/scenarios/monitor)  | Anonymous metrics, acked shipping, hash-chain verify        |
| 13  | [Cross-site and abuse refusals](/scenarios/csrf)      | Ambient-cert CSRF gates, rate buckets, body caps            |
| 14  | [Key-backend switch](/scenarios/kms)                  | Format-prefixed unwrap, rewrap, verified KMS signatures     |
| 15  | [Offline and degraded paths](/scenarios/offline)      | Cache re-render, deferred signing, revert vs end-view       |

Back to the [scenario map](/scenarios/).
