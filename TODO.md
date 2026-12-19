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

---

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

---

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

---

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

---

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

## done: is nuxt the reverse proxy to all other services or is a bigger reverse proxy needed? nuxt or nginx? if nginx, then the cert username needs to be passed to nuxt.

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

Left out on purpose: TPM key attestation and PCR quotes, a device enrolment page in the console, Authenticode-signing the agent, and protecting the WebView2 renderer processes.

- **TPM key attestation and PCR quote** (`NCryptCreateClaim`, AIK, EK certificate chain to the TPM vendor). Phase A proves the key is non-exportable on _some_ TPM only by trusting enrolment. This needs its own plan.
- **Authenticode-signing rudrm-agent and the MSI.** The add-in checks the install path instead.
- **Protecting WebView2's renderer processes**, where plaintext lives, and anything against admin or kernel readers.

- **A device enrolment page in the admin console.** Enrolment is by script plus `POST /api/admin/devices`.

---

done: use new logo and apply that style to the ui. allow switching between a light mode/dark mode

---

All 13 tasks in the hardening plan are done, along with the review's fixes, on branch agent-hardening (20 commits, nothing pushed or merged). 53 Rust tests and 168 API tests pass (8 skipped; 2 of the 168 are another session's uncommitted theme tests), and the Tier E viewer script passes in Edge.

One thing for you to decide: Tier E doesn't stop the person viewing. By analysis (I didn't try it), they can add their own root certificate and proxy, without admin rights, alter the page inside the protected viewer and read Tier E text. I documented this (T-20) but didn't change the code. Running the viewer without the proxy, or checking the server certificate against the machine's CA bundle, would address it, but could break networks that require a proxy.

Review fixes

- The device service now restarts after a crash (checked on the test VM). It also no longer treats a failed connection as fatal; I couldn't reproduce that failure, so its test guards it but never failed first.
- The pipe server now starts without the device service and uses it once it's there.
- A viewer opened from the extension now shows startup errors in a message box.
- Docs no longer say every Tier E lease needs a fresh token. It needs the device's signature.

Rulings I made (cost if wrong in brackets; "none" means I saw no cost)

Setup and tasks 1–6

1. Worked on a branch in place, not a worktree, because Docker mounts S:\DRM\server (none).
2. attest flags became optional, and only attest builds a signer in the native host (none).
3. With the device service, server and CA come only from machine settings (managed users can't override them per run).
4. The service refuses pipe-server --allow-any-client (manual testing with it needs a key file).
5. The service's pipe name is a parameter, and users get read/write without creating instances (none).
6. The pipe server may sign clip-pending, which the plan left out (none).
7. The service runs even when not enrolled (a running but useless service until enrolment).
8. The helpers open the service pipe with minimal rights and don't let it impersonate them (none).
9. VM checks moved after task 6, when a TPM key existed (service bugs found later).
10. The clip-route check is its own test (none).
11. The C runtime is linked statically, or the agent won't start on clean Windows (bigger exe; runtime fixes need a rebuild).
12. enroll refuses to overwrite a key (an admin deletes two files to re-enrol).
13. An enrolled machine never falls back to a key file (a broken enrolment stops Tier E).
14. Device certificates are revoked only in the server database, not the CRL (a CRL-only revocation is ignored).
15. The key folder is checked by owner, not permissions (permissions an admin loosened are trusted).

Tasks 7–13

16. Tasks 10–12 ran before task 9 while another session was editing the viewer page (none).
17. The browser viewer test waited for task 9 (a permissions fault would have surfaced late).
18. The Microsoft signature check skips revocation lookup (a revoked signing certificate is accepted).
19. Word was pointed at the Debug add-in for one test run, then restored (none).
20. WebView2's own processes aren't restricted (your own programs can read rendered text).
21. The agent's process restrictions stay as planned (taskkill and Stop-Process are refused unless elevated).
22. The add-ins' test override exists only in Debug builds (a Release add-in needs an installed agent).
23. Task 9 went ahead after the other session ended; only my changes to the viewer page are committed (its work has to merge around mine).
24. The key holder gained a cached() method (none).
25. I also updated the README, test plan and slide figures (none).

After the review

26. The proxy and certificate gap is documented, not fixed (see above).
27. Corrected false statements in the threat model (none).
28. No TPM key attestation or quote, as out of scope (enrolment rests on an admin's word).
29. No enrolment screen (admins use commands).
30. The agent and installer aren't code-signed (users can't verify the installer).
31. Admin or kernel access, code injected into Word and similar stay documented limits (as documented).
32. The device's post-quantum key is held unsealed in service memory (a SYSTEM compromise gets it).
33. An older fragility in the Office pipe's accept loop is unchanged (your own programs can stop it).
34. Left the theme and TODO changes alone (none).
35. Left a PowerPoint save prompt that stalls one test script (scripted runs need a manual "No").
36. Two tests sometimes timed out at 30 s and I couldn't reproduce it in three full runs (the slowness is unexplained).

Deferred minors

- The Office client check verifies the file on disk, not the running program.
- The service parses caller command lines differently from the agent.
- The viewer still requests an unused token before each Tier E lease, and its comment is stale.
- A locked-out enroll wrongly suggests elevating.
- Cleanup after a half-finished key creation is untested.
- A running helper keeps the old device ID after re-enrolment.
- A busy service is reported as "not running", and a hung one ties up a thread per request.
- The viewer doesn't check which license a pending key unwrap belongs to.
- The database doesn't require TPM keys to be unique.
- PowerPoint's "Save changes?" prompt stalls ppt-phase7.

Your machine: the test VM is powered off again. It still has the new installer and its enrolment, and the snapshot before-agent-hardening restores it. The dev database keeps the migration, that device and test data.

---

To start the agent for alice (PowerShell, with the server running; its container was up when I checked):

cd S:\DRM\agent
cargo run -- pipe-server --config target\release\rudrm-agent-config.json --user alice@rudrm.test --tray

It should print listening on \\.\pipe\rudrm-agent.<you> and then acting for alice@rudrm.test. Stop it with Ctrl+C or Quit on the tray icon. --user locks it to alice, so the tray menu can't switch users.

That starts the background server that Word and PowerPoint talk to. For them to accept an agent run from the source tree, you need a Debug build of the add-in and this registry value, which isn't set on this machine:

New-ItemProperty HKCU:\Software\RUDRM -Force -Name TestAgentPath -Value S:\DRM\agent\target\debug\rudrm-agent.exe

If you meant the protected viewer window instead:

cargo run -- viewer --content <content-id> --user alice@rudrm.test --config target\release\rudrm-agent-config.json

To build and test, from S:\DRM\agent:

cargo build
cargo test

The comments

- Start with src/main.rs. The top of the file is a short guide to reading Rust in C++, Python and JavaScript terms, plus a map of what each file does.
- In the other files, comments explain the Rust syntax and Windows API patterns where they appear, and what each part is for.
- Out-of-date comments: I corrected several, such as ones saying the device service didn't exist yet. One of them is also the program's --help description, so that text changes too.
- Code: a check of the diff showed only comment lines changed, apart from one blank line that I then put back. Nothing is committed.

cargo build had finished with 2 warnings before you asked me not to build. I stopped cargo test partway, so it has no result, and I haven't run the agent.

---

DONE: since we are using mTLS, why isn't that enough for Tier E? Why do we need a device key too?

mTLS tells the server who is asking. Tier E also needs to know what is asking, because Tier E is a promise about the software that will show the content: its window is excluded from capture, it has no DevTools, and it keeps the keys itself.

The client certificate on the connection is the person's. Alice's cert looks the same to the server whether it comes from:

- the protected viewer on a managed machine,
- ordinary Edge on that same machine,
- a script on Alice's home PC, after copying the key or enrolling the cert there.

Alice may well be the one you're defending against, since a DRM recipient is authorized to read but not to copy. Without a second credential, she could request Tier E with her own valid cert from any client, decrypt the content herself and ignore every protection.

The device key supplies the missing half:

- It belongs to the machine. The ML-DSA seed is sealed in the TPM, and a second TPM key signs alongside it, so copying files to another PC doesn't bring the identity along.
- The user can't use it directly. The RudrmDevice service runs as SYSTEM and signs only for the installed agent, and only for the purposes that role is allowed.
- It controls where the content keys go. Every Tier E lease needs a device signature over that lease's ML-KEM public key. Only the agent holds the matching private key, so a browser can't substitute its own key and receive the content keys.

Couldn't the TLS client cert be the device's instead? A connection carries one client cert, so you would lose the person's identity, which access, sharing, revocation and audit all depend on. Also, rustls can't present an ML-DSA client cert. So the person authenticates with mTLS, and the device signs at the application layer.

What the device key doesn't prove:

- There is no TPM quote or EK chain, so it doesn't show that the machine booted clean or is unmodified. You are trusting the admin who enrolled it.
- The signed-in user can still tamper with the page inside the protected viewer using their own root cert and proxy (T-20). Tier E raises the cost a lot, but it doesn't make the content safe from a determined recipient.
- In dev, the key is a PEM file (DeviceKey), so there it proves only that someone has the file.

---

DONE with sample.env how to switch to using the KMS and Openbao?

---

## names

RUDRM
Reasonable Use Digital Rights Management (RUDRM)
Reasonable Use Rights Management (RURM)
Fair Use Digital Rights Management (FUDRM)
Fair Use Rights Management (FURM)

## infrastructure

- postgres encryption? Can the KMS manage it?
- does rustfs have encryption? Can the KMS manage it?
- reinsert grafana and prometheus metrics for more robust metrics collection/visualization

## App

- ~~bob is trying to send alice a large "sun paper" and it hasn't arrive. How do i debug that?~~
- how to delete content from my list?
- ~~rename "passed on to you" to "Shared with you"~~
- ~~add a refresh to the shared with me listboxes~~
- ~~the implementation of the share on is not what we need. The share on (partial/full) was supposed to be implemented in the viewer. The user is allowed highlight text and then request to share the highlighted snippet with one or more users. Also from the viewer, the user should be able to request to share the entire content with one or more users. Both of these options should only be present if the features are enabled on the content~~

- ~~/content and other pages are pulling back everything that I have created. The list should be paginated for speed. Switch these types of lists to use pagination~~
- why is there a lag after approving a machine before the viewer can be used to open protected content?
- Here is the info from a protected document from /inbox: solar system
  from Alice (creator, admin) (alice@rudrm.test), on Managed device (Tier E) or Any browser (Tier D). However, when I click open this message is displayed in the browser: "This item opens in the protected viewer
  It's allowed only on a managed device, in the RUDRM protected viewer, where screenshots and recording are blocked. It isn't shown in the browser.

Opened in the RUDRM protected viewer. Look for its window." That message isn't true because the document supports Tier D and Tier E. The message should be more up front and say something about this device supporting Tier E which is more secure and allows more functionality. However click here to view the document with Tier D.

## viewer

- ~~copy snippet isn't present in the viewer~~
- ~~just like the share/copy to word/powerpoint is able to be toggled by the creator, add a new option to request to print~~
- ~~in the viewer add a request print privilege - opens a justification dialog where the requestor types their text. The justification is passed back to the creator to either approve/reject. Once the creator decides the requestor must receive a notification~~

- ~~request print privilege without watermark - opens a justification dialog where the requestor types their text. The justification is passed back to the creator to either approve/reject. if the creator clicks approve, this should open a modal dialog that asks the approver if they are sure. Once the creator decides the requestor must receive a notification~~

- wrap the viewing area in the browser with some kind of border
- in viewer, a citation function (tier D and E) always available by snippet or entire document

- ~~in the viewer, replace the toolbar's menu with copy to word, copy to powerpoint, copy snippet, request print, etc.~~
- ~~in the content creation window, an additional expandable set of tag:value metadata should exist below the content and above the next:rules button. this metadata should go along with the content. In the viewer the metadata should be hidden behind an accordian expander above the content and below the toolbar.~~
- formatting, images and rich content should be able to be shared to word and pptx
- when protected mode isn't available, either do not show the button or if it isn't possible to detect, then when clicking open in protected viewer and in the console the message "Failed to launch 'rudrm:' because the scheme does not have a registered handler." is found, the error should be propigated back to the UI and either displays as a dialog error box or something similar.
- The toolbar in the viewer is getting too many top level buttons. Let's create some top level menu called:
  Copy to...
  Share with...
  Print...

Under copy to... there should be two options:
Word
Powerpoint

Under Share with... there is two options:
selected text
entire document

Under Print... there are two options:
Protected Document
Without watermark

## agent

- use RUDRM logo for agent in the taskbar
- The dialog message that is displayed when the device hasn't been approved is not clear. It says "The protected viewer couldn't open. device service: this device isn't enrolled; not enrolled yet; the service is asking the server to enroll this machine (or set DeviceKey)"

## documentation

- generate an example on how to configure and run against a separate PKI infrastructure that supports both classical and pq (@example.com instead of rudrm.test)
- generate an example on how to configure and run with someone's enterprise classicial PKI (use stepca) and still run our PQ pki. For this example, run the enterprise pki in a separate docker compose to force the integration points to be demonstrated.

## Office addins

- BUG: successfully copied "test" from Alice into word; but powerpoint is saying "unknown - rudrm-agent isn't answering" "the process serving the RUDRM pipe is not rudrm-agent"
- how does office-addin work for word/ppt online?
- Copying into Word or PowerPoint takes the text only, as plain paragraphs: images and formatting stay behind.
- Offline grace - Reserved for offline Office use; not enforced yet.
- in the agent, there should be a third window that shows the lease information of whatever clip is highlighted in authorized and protected listboxes. this allows the user to know how long they can use the content
- unknown - rudrm-agent isn't answering (from powerpoint) also says rudrm-agent is not running (no pipe rudrm-agent.peste), start rudrm-agent pipe-server

## Misc

- create a sample "authoring" app that creates protected content remotely
- what does an admin need to do for the device to create a device key and be trusted for Tier E?
- LOAD TESTING of different size notezs

- Limit with the install approach: The main limit: a local administrator, which includes anyone installing it themselves, could use their machine certificate to enrol a software key and copy it to another PC. Only TPM attestation would stop that, and it's left for later. Hardware Root Of Trust and Device Identity: TPM 2.0 supports a few options for proving a TPM identity to a third party. There are tradeoffs of privacy and security here. There are ways to prove to a remote system that a key is held by a TPM, without identifying a TPM device ID—this is known as anonymous attestation. You can also do the opposite—attesting a unique device ID—which is useful for, say, an enterprise VPN that requires signing in from a company-controlled device.

- Why does it sometimes use enrol instead of enroll?

## installer

- ~~today the installer accepts command line parameters to override some settings. the installer should also offer the option to the user to enter those same parameters in the installation process. Also the extension (haladcckmbghcakifkgfmkkldpfpjbei) has been accepted by the Edge store, so we will now be able to test the full installation process~~

- in a previous conversation about creating the installer, claude said the following two topics were not covered by the existing installer. By covering the two topics, how does that improve RUDRM?
  - **TPM key attestation and PCR quote** (`NCryptCreateClaim`, AIK, EK certificate chain to the TPM vendor). Phase A proves the key is non-exportable on _some_ TPM only by trusting enrolment. This needs its own plan.
  - **Authenticode-signing rudrm-agent and the MSI.** The add-in checks the install path instead.

---

### Extension enrollment info

Microsoft assigned the extension ID haladcckmbghcakifkgfmkkldpfpjbei. I built a customer installer that uses it as the Edge extension ID: deploy/msi/out/rudrm-1.0.0.msi. I haven't installed it, and I haven't committed anything since the last commit. It passed check-msi.ps1.

What the 1.0.0 installer does:

- Native host: com.rudrm.agent.json allows only chrome-extension://haladcckmbghcakifkgfmkkldpfpjbei/.
- Policy: with Tier E and browser-policy writing on, it writes the Edge server policy under that ID and adds it to ExtensionInstallForcelist.
- Dev extension: it doesn't include the unpacked extension or the dev ID. Your dev copy, with jhkem…, won't work with this installer.
- Chrome: there's no Chrome ID yet, so it writes no Chrome extension policy.

The force-install only works once the listing is published. Until then Edge can't fetch the extension from the store URL. The installer's -EdgeExtensionId option writes that entry, so installs made before publication will pick the extension up automatically once the listing goes live. Policy refreshes about every 90 minutes, or you can use Reload policies on edge://policy.

To test the store copy before it's public: you can't load it unpacked. The ID's public key is for the store build, and a force-install entry also blocks loading an unpacked copy. Use the dev installer (0.9.7) for testing until publication.

Run the 1.0.0 installer with SERVER=https://drm.local:8443. The server policy value has to match the page's origin exactly, port included.

Extension status
RUDRM Tier E Helper Version 0.1.0
Live

Update

Unpublish
RUDRM Tier E Helper Extension logo
Category Productivity
Visibility Hidden
Languages English (United States)
Extension identity
You can share the direct link and Store ID to help customers find your app in the Store:

URL
https://microsoftedge.microsoft.com/addons/detail/haladcckmbghcakifkgfmkkldpfpjbei
Store ID
0RDCKBQGJWH7
CRX ID
haladcckmbghcakifkgfmkkldpfpjbei
Public key
MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAzBaTF+HrKorZsktbldSU JUbFQNbuFcfYlNcODwJtB4q5MY9bCMUh0OeIUSSb0FTa263IEeDjuBwD5JsBJNrA iVZ9PYty8x3EbslF3tKlRF68TgGK6vObGzv6NtS/EE2DMm28BXP7pF8WWZyV6hlU lrLjsVfnYvIEr5+LESWLeUiSxDkG2XcVRz6BSjID4f+xH31b2bL+rfizoW99sFs2 /qe7abV10Fjgn3OXNSZyjniwCfU1S7/Qakx7EkkdP+JlNqYh0he77vSxXvYQMzxa 1UilmqpITe+e0gq5eeNUwIUyAIpDS6UWR0h4gOyQo8drbERjswrshC6a1dyEmLDC OQIDAQAB
Product ID
73eda842-69a4-4657-9cd9-2a2a06841add
