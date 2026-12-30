# Product Marketing Context

**Document version:** v4
**Last updated:** 2026-12-23

> Auto-drafted from the repository (README.md, CLAUDE.md, site/security/threat-model.md, site/verify/test-plan.md,
> docs/presentation). Lines marked **TO CONFIRM** are proposals or gaps only the maintainer can fill;
> nothing there is a quote from a real user.

## Product Overview
**One-liner:** RUDRM (*roo dee-ar-em*) is open-source, post-quantum rights management for text and images: readers can read, ask for more time, share a part, clip, or ask to print — within the rules the creator set — and the creator sees each ask and decides. Revocation exists when it's needed, but it isn't the point.
**What it does:** A creator writes or uploads text, images or mixed documents, addresses them to named people, and sets per-person rules (which devices, how long, whether they may share a part, clip it into Word or PowerPoint, or ask to print). Readers view in an ordinary Chrome or Edge, or, on managed Windows machines, in a capture-protected viewer, and can ask for more time, share a part within their own access, or request a print. Every key crosses the wire under post-quantum cryptography, licenses are bound to the reader's certificate, and — when the creator has to — revocation blanks screens that are already open.
**Product category:** Document / information rights management (DRM, IRM, "secure document sharing"). Searchers use: "document DRM", "information rights management", "secure document viewer", "self-hosted DRM", "post-quantum encryption for documents".
**Product type:** Self-hosted open-source software: a Nuxt/Node server, a Rust Windows agent, a browser extension and Office add-ins.
**Business model:** Free and open source under Apache-2.0. No paid tier, no paid support, no hosted version, now or planned.

## Target Audience
**Target organizations:** Security-conscious teams that share sensitive text and images with named people and want to host the system themselves: research groups, legal and compliance teams, journalists' and NGOs' document desks, small regulated firms, security engineers evaluating post-quantum migration — and, since 2026-12-23, script licensors and theatres licensing a work for a run, where the script must be returned and cast, crew and stage managers come and go during the run (generic wording only; no licensor is named in public copy, and no endorsement is implied). **TO CONFIRM** which audience to lead with.
**Who adopts it (open source, so no buyer):**
- Security / platform engineers who would deploy and run it.
- Cryptography and DRM developers who would read, audit and contribute.
- Content owners (the "creator" in the product) who need the control but don't run servers.
**Primary use case:** Share a sensitive document with specific people, keep awareness and flexible control after it leaves your hands, and give readers legitimate ways to do their work within the rules you set.
**Jobs to be done:**
- "Let me show this to Bob without giving it to Bob — and let Bob still get his work done."
- "Let Bob ask for more time, pass a part on, or print — and let me decide each one."
- "Make what I send now still safe when quantum computers can break today's key exchange." (Harvest-now, decrypt-later.)
**Use cases:**
- A licensed script for a theatre run: addressed to the theatre for the run's dates, then to cast, crew and stage managers for theirs; joining mid-run is an add, leaving is an immediate end, and closing the run closes the script for everyone — nothing to return or lose.
- A board pack or legal draft readable for a week, by named people, on managed laptops only.
- A snippet of a report shared onward by a recipient, never wider than their own access.
- Quoting protected text into Word or PowerPoint without the plaintext ending up in the saved file.
- Auditing who opened what, with a tamper-evident log.

## Personas
| Persona | Cares about | Challenge | Value we promise |
|---------|-------------|-----------|------------------|
| Security engineer (deployer) | Owning the keys, auditability, no vendor cloud | Commercial IRM is a black box tied to a vendor's cloud and identity system | Every line is readable; your PKI, your HSM, your server; a threat model that lists what's still open |
| Crypto / DRM contributor | Real PQ implementations, interesting problems | Little open-source DRM exists to work on, and most "PQ" demos aren't wired end to end | ML-KEM and ML-DSA in Node, Rust and the browser, interoperating in a working system, with tests |
| Content owner (creator) | Awareness and flexible control, not just an off switch | Once a file is sent it's gone; every DRM can turn content off, none can keep the conversation going | Per-person rules, every reader ask routed to you to decide, revoke when you have to |
| Reader (recipient) | Getting their work done | DRM that's hostile or blocks normal use | Opens in the browser they have, nothing installed for Tier D; ask for more time, share a part, clip, or ask to print — inside the rules, instead of hitting a dead end |

## Problems & Pain Points
**Core problem:** Once you send a document, you lose control of it: it gets forwarded, copied, screenshotted and kept forever, and today's encryption of it may be broken later.
**Why alternatives fall short:**
- Commercial IRM ties you to one vendor's cloud and identity system, and you can't inspect how it protects anything.
- "Secure sharing" links stop forwarding of the link, not copying of the content.
- Plain encryption (PGP, encrypted ZIP) protects the file in transit, not after the recipient opens it.
- **Superseded 2026-12-18.** The 2026-12-12 line "no document-DRM vendor documents post-quantum key exchange" no longer holds. On 2026-12-18 we found public post-quantum statements, mostly roadmaps, from Seclore (names ML-KEM, ML-DSA, SLH-DSA; no dates), Fasoo (news report, phased rollout from early 2027), Virtru (blog 2026-12-10: ML-KEM, hybrid keys, hybrid TLS 1.3; part live, part "Q1 2027") and Tresorit (blog 2025-11-26: "gradually integrating" hybrid PQ). None observed for Locklizard, Vitrium, FileOpen, Digify, Adobe; Microsoft targets 2029 and names no Purview/RMS product. Ratings and some facts are search snippets (see `docs/competitor-profiles/_summary.md`). Safe wording: "RUDRM ships ML-KEM-768 lease key delivery and ML-DSA-65 licenses today" (checked 2026-12-18). Never "the only" or "the first", and no claim about others' roadmaps. Re-check each vendor's current page before launch.
**What it costs them:** Leaked drafts, lost deals, regulatory exposure, and records encrypted today that can be decrypted later.
**Emotional tension:** "Did I just lose control of this?" and distrust of DRM that over-promises.

## Competitive Landscape
**Direct (commercial IRM / document DRM):** Microsoft Purview Information Protection, Seclore, Fasoo, Locklizard, FileOpen, Digify, Vitrium. They fall short for this audience because they are closed, vendor-hosted or vendor-keyed, and can't be audited end to end. **TO CONFIRM** each one's current post-quantum and self-hosting story before naming them in public copy.
**Secondary (secure sharing / data-room):** Virtru, Tresorit Send, virtual data rooms. They protect the link or the transfer, with less control after opening.
**Indirect:** Plain encryption (PGP, S/MIME, encrypted archives), watermarked PDFs, "please don't forward" emails, or not sharing at all.

## Differentiation
**Key differentiators:**
- Open source, self-hosted, no vendor cloud and no Microsoft Purview: all protection is RUDRM's own.
- Post-quantum on every link: hybrid X25519MLKEM768 TLS only, ML-KEM-768 lease-key delivery, ML-DSA-65-signed licenses.
- Two honest tiers: **Tier D** (any Chrome or Edge, deterrence) and **Tier E** (managed Windows, capture blocked, device attestation), chosen per item and per person.
- Leases, not files: keys last minutes, live only in memory, and every renewal re-checks the rules. Revocation is pushed to open pages (43 ms to 1.5 s in Chrome tests).
- Addressing and sharing are separate, and a share can never be wider than its source.
- A published threat model with the open weaknesses listed.
**How we do it differently:** The server never hands out a decrypted file. It leases short-lived keys, wrapped under ML-KEM, to a certificate-bound license, for segments of the content — and every lease renewal re-checks the rules, so endings, extensions, and approvals take effect without handing over a copy.
**Why that's better:** Readers get legitimate ways to do their work inside the rules, creators stay aware of every ask and decide each one, and revocation — when you need it — still blanks what's open. Plus: you can inspect every protection, and stay ahead of quantum attacks on key exchange.
**Why people choose us:** **TO CONFIRM** after first external users.

## Objections
| Objection | Response |
|-----------|----------|
| "DRM never works; someone can photograph the screen." | True, and RUDRM says so on its first page. It raises the cost and attributes leaks (per-viewer watermarks), blocks OS capture on Tier E, and lets you revoke. It doesn't claim more. |
| "Post-quantum is premature." | Key exchange recorded today can be decrypted later ("harvest now, decrypt later"). The hybrid group keeps classical security too, and browsers already ship it. |
| "Running our own PKI and server is a lot." | A guided installer (`setup.ps1`) exists, and the documentation site covers dev and the production setups. No hosted demo exists — don't promise one. |
| "Is it production-ready?" | Not yet: open threat-model findings remain — read the current list in `site/security/threat-model.md` (don't restate a count or an enumeration in marketing copy; both rot). They're listed publicly. |

**Anti-persona:** Anyone who needs audio or video DRM, Mac or web Office, Firefox, or a guarantee that content can never leak. Also teams that want a fully managed SaaS today.

## Switching Dynamics
**Push:** Vendor lock-in and opacity of commercial IRM; post-quantum migration deadlines; leaks from "secure" links.
**Pull:** Open code, own keys, PQ by default, revocation that reaches open screens.
**Habit:** Existing Microsoft 365 / Purview labels, emailing PDFs, data rooms already paid for.
**Anxiety:** Running a PKI and an agent fleet; a young project's longevity; whether the crypto has been reviewed. No external review is planned yet (maintainer undecided), so never imply one has happened.

## Customer Language
**How they describe the problem:** **TO CONFIRM** - no user interviews yet. Collect verbatim phrases from issues, discussions and first deployers.
**How they describe us:** **TO CONFIRM.**
**Words to use:** reasonable use, lease, revoke, your keys, post-quantum, deters, blocks capture (Tier E only), audit chain, addressed to, share a part.
**Words to avoid:** "unbreakable", "leak-proof", "military-grade", "prevents screenshots" (not true on Tier D), "zero trust" (vague), "quantum-proof" (overclaims; say "post-quantum").
**Glossary:**
| Term | Meaning |
|------|---------|
| Tier D (Deterrence) | Any Chrome/Edge, nothing installed: watermarks, scrambled font, copy blocking; can't stop OS screenshots |
| Tier E (Enforced) | Managed Windows with rudrm-agent: capture-excluded viewer and device attestation |
| Addressing | The creator's own grant to named recipients, with per-person tiers and key lifetime |
| Sharing | A recipient extending access onward, never wider than their own |
| License | ML-DSA-signed promise, bound to the reader's certificate |
| Lease | Minutes-long key delivery under ML-KEM; renewal re-checks everything |
| Clip | Protected text placed into Word or PowerPoint, re-leased while shown |
| Extension request | A reader whose access timed out asks the creator for more time |

## Brand Values
*Drawn from what the project already enforces or refused. Confirmed by the maintainer 2026-12-12.*

**1. We say what we can't stop.** You'll always know what a protection does and doesn't do.
*Costs us:* Weaker headlines. We can't say "prevents screenshots" or "leak-proof", and Tier D is described as deterrence only.

**2. Your keys, your server.** You run it; nothing phones home and no outside rights service sits in the path.
*Costs us:* Harder setup (your own PKI, server, and later HSM) than a SaaS sign-up, and no Microsoft Purview integration.

**3. Keys don't sit still.** Keys live minutes, in memory, and every renewal asks again.
*Costs us:* More server load and more moving parts; offline viewing is limited.

**4. Never wider than the source.** No share, extension or clip grants more than the person giving it had.
*Costs us:* Features that would be convenient (re-sharing extended access, clipping past the window) are refused.

**Where each one is enforced:**
1. `site/security/threat-model.md` "Honest limits" and open findings; README Tier D wording.
2. CLAUDE.md "No Microsoft Purview"; self-run PKI (`pki/`); `deploy/README.md`.
3. `server/server/utils/lease-core.ts` (the only lease path), `app/workers/decrypt-worker.ts` (keys in a Worker); CLAUDE.md "Keys live in memory only".
4. `server/server/utils/access.ts`, `utils/revoke.ts` (cascading revocation), `utils/extensions.ts` (view-only, per-path extensions, T-22).

## Brand Voice
| Attribute | Means | Doesn't mean | Example line |
|-----------|-------|--------------|--------------|
| Plain | Short sentences, concrete verbs, numbers | Dumbed down | "Leases last minutes. The viewer renews at 80%; every renewal re-checks everything." (deck) |
| Candid | Limits stated next to strengths | Self-deprecating | "Tier D … cannot block an OS screenshot." (README) |
| Precise | Name the algorithm, the file, the test | Jargon for show | "Hybrid ML-KEM TLS only, ML-KEM lease delivery, ML-DSA licenses." (deck) |
| Calm | Security without fear | Alarmist | "Protection raises the cost and attributes; it can't forbid." (deck) |

**Tone by context:**
- Support: direct, step by step, with the exact command.
- Launch: what it does, what it doesn't, how to try it in ten minutes.
- Errors: what happened and what to do ("This item is closed. Ask the sender if you need it again.").
- Sales: n/a (open source); for evaluations, lead with the threat model.
- Social: build-in-public: what was tested, what broke, what's still open.
**Terms we own:** reasonable use, lease, roo dee-ar-em.
**Never use (and why):** "unbreakable" / "leak-proof" (false), "quantum-proof" (overclaim), "military-grade" (meaningless), "redrum" (the name's origin; not the brand).

## Proof Points
**Metrics (from the repo; test/finding counts intentionally not restated here — they rot
within weeks. Verify current numbers in the repo before quoting any):**
- Vitest API integration suite (`tests/api/`, named by test-plan row), plus browser scripts in real Chrome and Edge, and scripted checks in real Word and PowerPoint.
- Rust test suite (`cargo test`), including a real capture-exclusion round-trip against a window the test creates and owns.
- Three ML-KEM implementations interoperating: Node/OpenSSL, Rust (`ml-kem`), and the browser (`@noble/post-quantum`).
- Threat model: findings with fixed/open status in `site/security/threat-model.md`, listed publicly.
- Revocation reaches an open page in 43 ms to 1.5 s (Chrome tests, 2026-12).
**Customers:** None yet. **TO CONFIRM** first adopters.
**Testimonials:** None yet.
**Value themes:**
| Theme | Proof |
|-------|-------|
| Post-quantum end to end | X25519MLKEM768-only TLS; ML-KEM leases; ML-DSA licenses; interop across three implementations |
| Control after sending | SSE revocation push; leases re-checked on every renewal |
| Honesty | Public threat model with open findings; "Honest limits" section |
| Works where people are | Tier D in any Chrome/Edge; clips in Word and PowerPoint |

## Goals
**Primary goal (open source):** None set (maintainer's choice). Don't plan against numeric targets; report what happens.
**Conversion action:** Clone and run the dev stack (`docker compose up`), then star or open an issue/discussion.
**Current metrics:** Repository goes public in January 2027, under Apache-2.0 (LICENSE added 2026-12-12).

## Learnings
*Decisions and tested lessons. Newest first. Keep it to about 20 active entries.*
| Date | Learning | Evidence | Applies to | Status |
|------|----------|----------|------------|--------|
| 2026-12-30 | Name is RUDRM, said "roo dee-ar-em": RU as "roo", then the letters D-R-M. Show the pronunciation wherever the name first appears | Maintainer decision: dislikes "drum"; DRM is already said as letters | Copy, README, deck, social | active |
| 2026-12-12 | Apache-2.0; free only, never paid support or hosting; public in January 2027; no numeric goal; hosted demo and one-command install planned; external security review undecided | Maintainer decisions | All marketing skills; launch timing | active |
| 2026-12-12 | Positioned as an open-source project (adoption and contributors), not a commercial product | Maintainer decision | All marketing skills | active |
| 2026-12-12 | Name is RUDRM, said "roo-drum": Reasonable Use Digital Rights Management. Show the pronunciation wherever the name first appears | Maintainer decision; "rude-rum" misreading risk | Copy, README, deck, social | superseded 2026-12-30 |

## Changelog
*Newest first. One line per revision: what changed and why.*
- v4 (2026-12-23) — Theatre/script-licensing use case added (generic wording, no licensor named): landing card in `landing.json`, guide vignette, deck slide 2 line + notes.
- v3 (2026-12-12) — Competitor check of the post-quantum claim done; claim reworded and dated.
- v2 (2026-12-12) — Maintainer answers: Apache-2.0, free only, public January 2027, no goal, values confirmed, hosted demo and one-command install planned, external review undecided.
- v1 (2026-12-12) — Initial context, auto-drafted from the repository after the rename to RUDRM; open-source positioning.
