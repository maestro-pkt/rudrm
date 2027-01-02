# Message flows

Sequence diagrams of every flow, in the order a piece of content lives: who can sign in, how content is made, how a person gets keys to view it, and what happens when access ends.

| Read first                                                                | To understand                                |
| ------------------------------------------------------------------------- | -------------------------------------------- |
| Who talks to whom, mTLS authentication                                    | The parts and how a person is identified     |
| Content creation and addressing, Documents                                | How content is encrypted and given to people |
| License issuance, Lease issuance, Segment fetch                           | How a viewer gets keys and renders content   |
| Revoke, renewal and the end of a view; Policy edit and cascade revocation | How access is taken back                     |
| Sharing, Extension requests, Print requests                               | What recipients can ask for or pass on       |
| Device attestation, Enrolling a machine, Office clip grants               | Tier E and Office                            |
| Adding and removing a person, Audit log                                   | Administration and records                   |

[Open the diagrams in their own page](/message-flows.html){target="_blank"}

<iframe src="/message-flows.html" title="RUDRM message flows" style="width:100%;height:80vh;border:1px solid var(--vp-c-divider);border-radius:6px"></iframe>
