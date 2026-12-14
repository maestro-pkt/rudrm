TODO:

The OpenSearch logins:

┌──────────────────────────────────────────────────────────┬────────┬─────────────────┐
│ Where │ User │ Password │
├──────────────────────────────────────────────────────────┼────────┼─────────────────┤
│ OpenSearch Dashboards, http://127.0.0.1:5601 │ admin │ Rudrm-Dev-2026 │
├──────────────────────────────────────────────────────────┼────────┼─────────────────┤
│ Vector's shipping account (internal, not for logging in) │ vector │ Rudrm-Ship-2026 │
└──────────────────────────────────────────────────────────┴────────┴─────────────────┘

Both are the compose defaults; set OPENSEARCH_ADMIN_PASSWORD to change the admin one.

- make git.thegoobs.com auto-build and run tests
- when someone creates new content and shares it with me, why do I not see it in the /inbox? It seems like I have to first enter the uuid in "Open Content"

PS S:\DRM> .\pki\user-pki.ps1 add goober@pq-drm.test
issued goober@pq-drm.test
serial 1013
sha-256 DBAC8AC653EBF344D40E223AEFA1733835F8583131B77CCE8916BE11A87DD408
expires Mar 13 22:06:54 2029 GMT
certificate pki/out/classical/users/goober@pq-drm.test.crt (enrol this in the console)
bundle pki/out/classical/users/goober@pq-drm.test.p12 (give this to the person)
password qIm1VXpm9xsb9dGYsZkk
Send the password separately from the .p12. Nothing has been imported anywhere.

HSM
TPM

None of the SAST tools (semgrep, gitleaks, cargo-audit and the rest) are installed. So instead of a scan, I read all of server/server/\*\* by hand, plus the compose file, the extension and the agent's pipe and viewer code.

Findings:

- High: the database and object store are open to the network. Postgres (drm/drm) and RustFS (drm-rustfs-secret) listen on every network interface, not just this machine; I confirmed this on the running stack. Anyone who can reach the host can write to the database. Together with any enrolled cert, that means reading any item's plaintext by giving themselves recipient rows. They can also make anyone an admin, swap a device's public key to fake attestation, and rewrite the audit chain. The fix is a few lines: bind those ports to 127.0.0.1 and move the credentials into the encrypted .env.
- Medium: Word's COM interface exposes clip plaintext. A locked content control stops editing, not reading. Your own test, tests/manual/word-phase7.ps1:58, reads the clip's text through Word.Application with PowerShell. Any recipient allowed to clip can dump an unwatermarked copy that survives revocation. The threat model doesn't list this. The best fix is to render clips as pictures instead of text.
- Low:
  - The agent's pipe accepts any program named WINWORD.EXE, wherever it lives.
  - The CSP adds a hash for every inline script on a page, including any an attacker manages to inject.
  - The audit hash chain has no key, so someone with database access can rewrite it, and deleting the newest rows goes unnoticed.
  - When a share is re-checked, only its tier is compared, not its segment range.
  - share.post.ts doesn't validate the shape of the share range before checking rights.
- Dependencies: npm audit flags drizzle-orm (High), tar (High) and quill (Low), plus image-size (High) in the presentation build. None can be reached at runtime here: drizzle's advisory needs dynamic SQL identifiers and this code has none, tar is build-time only, and the image-size issue is in the slide-deck tool.

2. deploy/README.md

It covers three setups:

1. Development: install, first start, browser setup, day-to-day commands.
2. Production with a hardware HSM, TPM and enterprise PKI: step-by-step runbook and operating tasks.
3. Production with simulated or local equivalents: SoftHSM2, file-based device keys locked down with ACLs and BitLocker (or a TPM simulator for development only), and a properly run local PKI. It includes a sample compose override for this, which I haven't tested.

It says plainly that setups 2 and 3 need code that isn't built yet, and a table at the end lists each piece:

- the key store using PKCS#11 (for an HSM or SoftHSM);
- license signing done inside the HSM;
- trusted certificate issuers read from configuration instead of hard-coded test names;
- revocation lists fetched from the CA, or live OCSP;
- TPM-bound device keys and a Windows service for the agent;
- a prebuilt server image (today's compose file builds at start-up and exposes the database).

3. Monitoring performance

- Server timing: OpenTelemetry for Node, sent to a self-hosted Prometheus + Grafana (or Tempo/Jaeger). Add spans around the steps most likely to be slow:
  - license signing (ML-DSA);
  - lease issuance (unwrapping each content key, plus ML-KEM encapsulation);
  - image watermarking (sharp);
  - generating the per-session font (opentype.js + WOFF2), probably the most expensive step.
- The Node process: everything runs in one process, so event-loop delay is the most important health number (perf_hooks.monitorEventLoopDelay). Use clinic doctor / clinic flame or node --cpu-prof to find hot spots. Image and font work run on the main thread.
- Postgres: pg_stat_statements plus postgres_exporter. Also watch the lock that serializes audit-log writes (pg_locks); it's a likely bottleneck under load.
- Containers: docker stats or cAdvisor. Measure object-store latency from the server side.
- Load testing: a Node script built on tests/lib/drm.mjs (license → lease → segment → font) is the surest option, since the server only accepts the hybrid post-quantum key exchange and curl on Windows can't do it. autocannon or k6 should also work, but check that they negotiate the hybrid post-quantum key exchange (X25519MLKEM768) first.
- Agent and Office: the tracing crate for timings inside drm-agent; Windows Performance Recorder/Analyzer or PerfView for the add-ins. Also check Office's own add-in load times, because Office disables add-ins it decides are slow to start.
- Browser viewer: performance.mark around decryption and rendering, collected through the Playwright scripts. DevTools is turned off by policy on Tier E machines.
- Privacy: keep keys, plaintext, emails and certificate fingerprints out of traces and metrics, and keep the monitoring stack self-hosted.

If you want, I can add a /metrics endpoint that requires a client certificate, plus timing around those hot spots.

I've done the remaining work: I confirmed and fixed a cross-site request forgery hole, added monitoring with four Grafana dashboards, and stopped publishing ports the host doesn't need. The docs, flow diagrams and presentation are updated to match. Nothing is committed, and the drm-agent pipe server is still stopped from earlier.

Cross-site request forgery: confirmed and fixed (threat model T-21, High)

- The hole: the browser presents the client certificate automatically, the way it sends a cookie. In real Edge, a plain HTML form on another website made bob's signed-in browser share a whole Tier E item with carol. The server returned 200.
- The fix: server/middleware/cross-site.ts now checks every /api request that changes something:
  - a request marked as coming from another site, or carrying another site's Origin, gets 403;
  - a body that isn't JSON gets 415.
- After the fix: the same attack gets 403 and no share is created. drm-agent and the scripts are unaffected, because they already send JSON and no browser headers.

Monitoring

- Metrics: the server exposes Prometheus metrics on its own port, 9464, which isn't published to the host. They cover:
  - requests by route and status;
  - timings for each expensive step (ML-DSA, ML-KEM, key wrapping, watermarking, font generation, object store, audit-log writes and lock waits);
  - audited events by type;
  - certificate refusals, rate limiting and cross-site refusals;
  - live viewer connections and the Node runtime.
- Privacy: no metric label carries a person or a piece of content, and test P9-52 checks this.
- Running it: docker compose --profile pki --profile monitoring up -d, then Grafana at http://127.0.0.1:3300 (admin / pq-drm-dev).
- Dashboards: Overview, Crypto & pipeline, Security signals and Postgres. All four load with live data, and every panel query returns results. The status-class graph had a broken query; I fixed it in build-dashboards.py.
- Alerts: 9 rules, which Prometheus's own checker accepts. Only the cross-site alert is firing, from the attack test.
- One quirk: on this Windows bind mount Grafana didn't pick up regenerated dashboards by itself. deploy/README.md now gives the reload command.

Ports

Only 3000, 8443 and Grafana (127.0.0.1:3300) are published now. Postgres, RustFS, the OCSP responders, the metrics port and Prometheus are reachable only inside Docker. -f docker-compose.debug.yml publishes them on 127.0.0.1 when you need them for a manual check. The security audit's High finding about exposed Postgres and RustFS is now partly fixed; the fixed passwords are still open.

Tests

- API suite: 143 passed, 3 skipped. That includes the new cross-site tests (3 of 3) and the extension-request tests (9 of 9).
- Browser scripts in Edge all pass: the creator console, extension requests, the CSRF attack, and the viewer.

Docs kept in sync

- deploy/README.md: a new Monitoring section, port notes, and an updated production example.
- Threat model: now 21 findings, 16 fixed.
- Test plan: new rows P9-50 to P9-53.
- CLAUDE.md, pki/README.md and SECURITY_FINDINGS.md: updated for the port and monitoring changes.
- Flow diagrams: the request diagram has the cross-site step, and the system map shows Prometheus and Grafana. I also fixed some labels in diagram 14 that overlapped.
- Presentation (rebuilt, 25 slides): I exported the changed slides to images and checked them.
  - The identity slide lists the new "a change comes from this site, as JSON" check.
  - The deployment slide has a Monitoring tile.
  - The testing slide now reads 143 API tests, 6 browser scripts, 18 Rust tests and 16 of 21 findings fixed.
  - The sharing and weaknesses notes mention extension requests and the forgery fix.

tirreno: pros and cons

Pros

- It works out of the box: per-person risk scores, a review queue, and blocking rules.
- It's fully self-hosted, so the data stays in-house.
- Its stack is simple (PHP and Postgres), with an event API you send events to.
- The AGPL licence is fine for running it as a separate service.

Cons

- It's built for fraud and account takeover in web apps. Our events (leases, clips, shares, attestations) would have to be squeezed into its event types.
- Scores are recalculated by a cron job every 10 minutes, so it isn't real-time.
- It adds a second stack (PHP and Apache) to run and keep patched.
- Its external lookups would have to stay switched off.
- It comes from a small vendor, under AGPL plus a contributor agreement.
- It wouldn't know what "taking content out" looks like for DRM unless we write the rules ourselves.

Mainstream free alternatives you can self-host

- Grafana Loki plus Grafana alert rules: the smallest step, since Grafana is now running. Send the container logs and the audit log there and alert on queries.
- Wazuh (GPL): a full SIEM with rules, agents and compliance reports. Heavier to run.
- OpenSearch (Apache 2.0): has Security Analytics (Sigma rules) and Anomaly Detection.
- Elastic (has an AGPL option), Graylog Open (SSPL), and Security Onion (a whole network-security distribution).

Recommendation: send the audit events to Loki or OpenSearch and write alert rules for the patterns we care about first, such as many leases in a short time, clips at unusual hours, or share chains. Consider tirreno later only if you want a per-person risk score with a review screen. Either way, the hash-chained audit log stays the record of truth.

REDRUM

trying to think of a name for this project. I like the sound of the word redrum; but i dont want to name a project after murder spelled backwards.

Here are some words that that describe this project:

reasonable
use
rights
management
users

The name of the project should probably be an acronym.

LOAD TESTING of different size notezs

done: is nuxt the reverse proxy to all other services or is a bigger reverse proxy needed? nuxt or nginx? if nginx, then the cert username needs to be passed to nuxt.

is admin mode required to install the word/pptx add-ins?

No, not for one person on their own machine. The add-ins can be registered per user, without admin rights. But the MSI we ship installs for every user, and that needs admin.

┌────────────────────────┬────────┬───────────────────────────────────────────────────────────────────────────────┐
│ How │ Admin? │ Notes │
├────────────────────────┼────────┼───────────────────────────────────────────────────────────────────────────────┤
│ Per user (the dev │ No │ Registration under HKCU\Software\Microsoft\Office\{Word,PowerPoint}\Addins\… │
│ setup) │ │ (office-addin/README.md). Applies to that user only. │
├────────────────────────┼────────┼───────────────────────────────────────────────────────────────────────────────┤
│ │ │ Scope="perMachine". Installs into Program Files and registers the add-ins in │
│ The MSI │ Yes │ HKLM for every user, along with drm-agent, its start at sign-in, the │
│ (deploy/msi/Rudrm.wxs) │ │ Chrome/Edge native-messaging host and HKLM\SOFTWARE\RUDRM\Agent, all of which │
│ │ │ need admin. │
└────────────────────────┴────────┴───────────────────────────────────────────────────────────────────────────────┘

Things that matter either way:

- Prerequisites: the VSTO runtime and .NET Framework 4.8 come with Microsoft 365 desktop and Windows 11, so normally nothing extra needs installing.
- The trust prompt:
  - A per-user add-in signed with our self-signed certificate makes Office ask the user whether to trust it on first load. Answering doesn't need admin, but a managed machine may block the prompt by policy.
  - To skip the prompt, the signing certificate must be trusted by Windows. Putting it in the machine-wide trusted stores needs admin, or it can be pushed by Group Policy.
  - Microsoft documents that an add-in installed per machine into Program Files and registered in HKLM loads without the prompt. That's from Microsoft's documentation, not something we've tested here.
- Managed fleets: the intended route is software deployment (Intune, SCCM or Group Policy) installing the MSI as SYSTEM. Users then never need admin.

For Tier E as a whole, admin (or a deployment tool) is effectively required anyway. The agent's machine-wide settings and the native-messaging host for all users live in HKLM, and device enrolment sits at the machine level. A per-user install fits dev or a single Word/PowerPoint user, not a managed endpoint.

Caveat: the MSI has been built and validated but never installed on a test machine. The HKLM registration and the no-prompt behaviour are untested here. Running it on the Windows test VM (tests/vm/windows-vm.ps1 -Msi …) would settle both.

Back to the proxy profile now.

there is an extension directory in the repo, how is it used and how does the extension get installed?

Would Eviden KMS (https://docs.cosmian.com/key_management_system/) be a good placeholder for an enterprise KMS? Would it also be a good drop-in for our PKI? Would using SoftHSM also indicate that some of the compoents in our project should be replaced with enterprise grade components? Would it make the transition to enterprise components easier from an API/interface perspective?

Also in the installation instructions, do we explain how to use/configure different PKI, KMS and HSM components?

docker compose --profile pki --profile proxy up -d

Routes:

- https://localhost/ goes to the app.
- https://grafana.localhost/ and https://logs.localhost/ go to the admin tools. For these, nginx does the TLS itself, using a certificate a one-shot job issues from the dev CA, so browsers here don't warn.

The server change: behind a passthrough proxy every connection appears to come from the proxy. That would have made all callers without a certificate (device attestation) share one rate limit. So nginx now tells the server who the real client is, using the standard PROXY protocol, on a second, unpublished server port (8445).

- That port only accepts connections from the proxy container. Anything else is cut off before TLS, even with a well-formed header.
- The header only affects which address those rate limits count. It can't change who someone is; that still comes from the certificate.
- The normal port, 8443, is unchanged and still works alongside the proxy.

Running KMS_PROVIDER=kmip docker compose --profile pki --… · 11s
⎿ $ KMS_PROVIDER=kmip docker compose --profile pki --profile kms up -d nuxt-mtls 2>&1 | tail -3; for i in $(seq 1 60); do docker compose logs --since 3m nuxt-mtls 2>&1 | grep -q "RUDRM listening" && break; sleep 5; done; docker compose logs --since 3m nuxt-mtls 2>&1 | grep -i -E "error|listening|warn… (11s · 3 lines)

Since Eviden KMS uses BSL 1.1 and only allows 2 vCPUs, would Openstack Barbican, Infiscal KMS or https://github.com/jeltjongsma/KMS be a better example of integrating with a KMS?

Tier E needs more than the MSI. It also needs an enrolled device key, -- why is a device key required? What does the device key do?

certificate request instead.

- Left out on purpose: TPM key attestation and PCR quotes, a device enrolment page in the console, Authenticode-signing the agent, and protecting the WebView2 renderer processes.

Does the plan cover what you want? And how should it be carried out?

- Subagent-driven: a fresh agent implements each task and another reviews it before the next one starts. I recommend this one. The tasks depend heavily on each other's interfaces across Rust, TypeScript and C#, and a mistake in the service or the signed request strings would quietly weaken the security work.
- Native: I implement every task in this session, with one review of the whole branch at the end.

- **TPM key attestation and PCR quote** (`NCryptCreateClaim`, AIK, EK certificate chain to the TPM vendor). Phase A proves the key is non-exportable on _some_ TPM only by trusting enrolment. This needs its own plan.
- **A device enrolment page in the admin console.** Enrolment is by script plus `POST /api/admin/devices`.
- **Authenticode-signing rudrm-agent and the MSI.** The add-in checks the install path instead.
- **Protecting WebView2's renderer processes**, where plaintext lives, and anything against admin or kernel readers.

LOAD TESTING of different size notezs
postgres encryption? Can the KMS manage it?
does rustfs have encryption? Can the KMS manage it?
request print privilege
request print privilege without watermark
use new logo and apply that style to the ui. allow switching between a light mode/dark mode
